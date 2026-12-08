import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { EngineRuntimeState, LlamaServerSnapshot } from '../../../src/shared/types';
import { LocaError } from '../../../src/core/errors';

const LOG_LIMIT = 400;
const SNAPSHOT_LOG_LINES = 80;
// Built from a char code so the source file never contains a raw escape byte.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const INSTALL_HINT =
  'llama-server was not found. Install a llama.cpp build, then set the executable path in Settings → Engine, or place llama-server(.exe) in the LocaCode runtime folder.';

export interface LlamaBinaryResolution {
  path?: string;
  source: 'setting' | 'app-data' | 'path' | 'missing';
  searched: string[];
}

function executableNames(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['llama-server.exe', 'llama-server'] : ['llama-server'];
}

async function isFile(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isFile();
  } catch {
    return false;
  }
}

/** Finds a usable llama-server without guessing: configured path, app-data runtime, then PATH. */
export async function resolveLlamaBinary(input: {
  configured?: string;
  runtimeDir: string;
  envPath?: string;
  platform?: NodeJS.Platform;
}): Promise<LlamaBinaryResolution> {
  const searched: string[] = [];
  const configured = input.configured?.trim();
  if (configured) {
    const resolved = path.resolve(configured);
    searched.push(resolved);
    if (await isFile(resolved)) return { path: resolved, source: 'setting', searched };
  }
  const names = executableNames(input.platform ?? process.platform);
  for (const name of names) {
    const candidate = path.join(input.runtimeDir, name);
    searched.push(candidate);
    if (await isFile(candidate)) return { path: candidate, source: 'app-data', searched };
  }
  const envPath = input.envPath ?? process.env.PATH ?? '';
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      searched.push(candidate);
      if (await isFile(candidate)) return { path: candidate, source: 'path', searched };
    }
  }
  return { source: 'missing', searched };
}

export interface LlamaLaunchSpec {
  modelPath: string;
  modelId: string;
  port: number;
  contextSize: number;
  gpuLayers: number | 'auto';
  threads?: number;
  /** Optional multimodal projector, required by llama.cpp for vision models. */
  mmprojPath?: string;
}

/**
 * Builds the llama-server command line. Flags are deliberately limited to the stable CLI that has
 * existed across llama.cpp releases; nothing is guessed or auto-tuned silently.
 */
export function buildLlamaArgs(spec: LlamaLaunchSpec): string[] {
  const contextSize = Math.max(512, Math.trunc(spec.contextSize));
  // llama.cpp treats a layer count above the real layer count as "all layers"; this is how a GPU
  // request is expressed without inspecting the GGUF.
  const layers = spec.gpuLayers === 'auto' ? 999 : Math.max(0, Math.trunc(spec.gpuLayers));
  const args = [
    '--model',
    spec.modelPath,
    '--alias',
    spec.modelId,
    '--host',
    '127.0.0.1',
    '--port',
    String(Math.trunc(spec.port)),
    '--ctx-size',
    String(contextSize),
    '--n-gpu-layers',
    String(layers),
  ];
  if (spec.threads && spec.threads > 0) args.push('--threads', String(Math.trunc(spec.threads)));
  // Vision needs the projector next to the model; without it llama.cpp ignores image inputs.
  if (spec.mmprojPath && spec.mmprojPath.trim()) args.push('--mmproj', spec.mmprojPath.trim());
  return args;
}

export async function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen({ port, host: '127.0.0.1', exclusive: true });
  });
}

/** Never reuses a busy port: a stale LocaCode or another app may still hold it. */
export async function findFreePort(preferred?: number): Promise<number> {
  if (preferred && preferred > 0 && (await isPortFree(preferred))) return preferred;
  for (let port = 18080; port <= 18180; port += 1) {
    if (await isPortFree(port)) return port;
  }
  throw new LocaError('VALIDATION', 'No free local port between 18080 and 18180 for llama-server.');
}

export interface HealthProbe {
  ok: boolean;
  message: string;
}

/**
 * llama-server exposes /health and returns 503 while the model is still loading. Older builds only
 * have the OpenAI routes, so /v1/models is the fallback probe.
 */
export async function probeLlamaHealth(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 2500,
): Promise<HealthProbe> {
  try {
    const health = await fetchImpl(`${baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (health.ok) return { ok: true, message: 'Engine healthy.' };
    if (health.status !== 404) return { ok: false, message: `Engine returned HTTP ${health.status}.` };
  } catch {
    /* fall through to the OpenAI route */
  }
  try {
    const models = await fetchImpl(`${baseUrl}/v1/models`, { signal: AbortSignal.timeout(timeoutMs) });
    return models.ok
      ? { ok: true, message: 'Engine healthy (OpenAI-compatible endpoint).' }
      : { ok: false, message: `Engine returned HTTP ${models.status}.` };
  } catch (error) {
    return { ok: false, message: `Engine unreachable: ${(error as Error).message}` };
  }
}

export interface LlamaServerOptions {
  runtimeDir: string;
  logFile?: string;
  /** Read lazily so a path edited in Settings applies to the next start. */
  configuredBinary?: () => string | undefined;
  platform?: NodeJS.Platform;
  spawnImpl?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  pollIntervalMs?: number;
}

export interface StartOptions extends Omit<LlamaLaunchSpec, 'port'> {
  port?: number;
  startTimeoutMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Owns the local engine process. Starting a process is an exec action, so the controller gates
 * `start()` behind an approval; this class itself only ever runs the resolved binary with the
 * fixed argument shape produced by buildLlamaArgs().
 */
export class LlamaServerSupervisor {
  private child?: ChildProcess;
  private state: EngineRuntimeState = 'stopped';
  private message = 'Local engine is not running.';
  private binary?: LlamaBinaryResolution;
  private port?: number;
  private modelIdValue?: string;
  private modelPathValue?: string;
  private startedAt?: string;
  private health?: HealthProbe;
  private readonly logLines: string[] = [];
  private stopping = false;
  private startPromise?: Promise<LlamaServerSnapshot>;
  private resolvedAt = 0;

  private readonly spawnImpl: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly pollIntervalMs: number;

  constructor(private readonly options: LlamaServerOptions) {
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.pollIntervalMs = options.pollIntervalMs ?? 400;
  }

  get baseUrl(): string | undefined {
    return this.port ? `http://127.0.0.1:${this.port}` : undefined;
  }

  get modelId(): string | undefined {
    return this.modelIdValue;
  }

  logs(): string[] {
    return [...this.logLines];
  }

  snapshot(): LlamaServerSnapshot {
    return {
      state: this.state,
      ...(this.binary?.path ? { binaryPath: this.binary.path } : {}),
      binarySource: this.binary?.source ?? 'missing',
      ...(this.modelIdValue ? { modelId: this.modelIdValue } : {}),
      ...(this.modelPathValue ? { modelPath: this.modelPathValue } : {}),
      ...(this.port ? { port: this.port } : {}),
      ...(this.baseUrl ? { baseUrl: this.baseUrl } : {}),
      ...(this.child?.pid ? { pid: this.child.pid } : {}),
      ...(this.startedAt ? { startedAt: this.startedAt } : {}),
      message: this.message,
      logs: this.logLines.slice(-SNAPSHOT_LOG_LINES),
      ...(this.health ? { health: this.health } : {}),
    };
  }

  async resolveBinary(force = false): Promise<LlamaBinaryResolution> {
    // Status polling must not re-stat the whole PATH every few seconds.
    if (!force && this.binary && Date.now() - this.resolvedAt < 10_000) return this.binary;
    const configured = this.options.configuredBinary?.();
    this.binary = await resolveLlamaBinary({
      ...(configured ? { configured } : {}),
      runtimeDir: this.options.runtimeDir,
      ...(this.options.platform ? { platform: this.options.platform } : {}),
    });
    this.resolvedAt = Date.now();
    return this.binary;
  }

  private append(text: string): void {
    const clean = text.replace(ANSI, '');
    for (const raw of clean.split(/\r?\n/)) {
      const line = raw.trimEnd();
      if (!line) continue;
      this.logLines.push(line);
      if (this.options.logFile) {
        void fs
          .appendFile(this.options.logFile, `${line}\n`)
          .catch(() => undefined);
      }
    }
    if (this.logLines.length > LOG_LIMIT) this.logLines.splice(0, this.logLines.length - LOG_LIMIT);
  }

  async start(spec: StartOptions): Promise<LlamaServerSnapshot> {
    if (this.state === 'running') {
      this.message =
        this.modelIdValue === spec.modelId
          ? `Local engine already running on ${this.baseUrl ?? '127.0.0.1'}.`
          : `Local engine already running ${this.modelIdValue ?? 'a model'}; stop it before switching to ${spec.modelId}.`;
      return this.snapshot();
    }
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.doStart(spec).finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private async doStart(spec: StartOptions): Promise<LlamaServerSnapshot> {
    this.health = undefined;
    this.startedAt = undefined;
    const binary = await this.resolveBinary(true);
    if (!binary.path) {
      this.state = 'unavailable';
      this.message = INSTALL_HINT;
      return this.snapshot();
    }
    const modelStat = await fs.stat(spec.modelPath).catch(() => undefined);
    if (!modelStat?.isFile()) {
      this.state = 'error';
      this.message = `Model file not found: ${spec.modelPath}. Pull or import a model first.`;
      return this.snapshot();
    }

    const port = await findFreePort(spec.port);
    const args = buildLlamaArgs({ ...spec, port });
    this.modelIdValue = spec.modelId;
    this.modelPathValue = spec.modelPath;
    this.port = port;
    this.state = 'starting';
    this.stopping = false;
    this.message = `Starting ${path.basename(binary.path)} on 127.0.0.1:${port}…`;
    this.append(`[loca] ${path.basename(binary.path)} ${args.join(' ')}`);

    let child: ChildProcess;
    try {
      child = this.spawnImpl(binary.path, args, {
        cwd: path.dirname(binary.path),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.state = 'error';
      this.message = `Could not start llama-server: ${(error as Error).message}`;
      return this.snapshot();
    }
    this.child = child;

    child.stdout?.on('data', (data: Buffer) => this.append(data.toString('utf8')));
    child.stderr?.on('data', (data: Buffer) => this.append(data.toString('utf8')));
    child.once('error', (error) => {
      this.state = 'error';
      this.message = `llama-server failed: ${error.message}`;
      this.append(`[loca] spawn error: ${error.message}`);
    });
    child.once('exit', (code, signal) => {
      this.append(`[loca] llama-server exited (code=${code ?? 'null'}, signal=${signal ?? 'none'}).`);
      this.child = undefined;
      if (this.stopping) {
        this.state = 'stopped';
        this.message = 'Local engine stopped.';
        return;
      }
      if (this.state === 'starting' || this.state === 'running') {
        this.state = 'error';
        const recent = this.logLines.slice(-3).join(' ');
        this.message = `llama-server exited unexpectedly (code ${code ?? signal ?? 'unknown'}). ${recent}`.trim();
      }
    });

    const timeoutMs = spec.startTimeoutMs ?? 90_000;
    const deadline = this.now().getTime() + timeoutMs;
    while (this.now().getTime() < deadline) {
      if (!this.child) {
        // The exit handler already set the message; keep that more specific error.
        if (this.state === 'starting') {
          this.state = 'error';
          this.message = 'llama-server exited before it became healthy. Check the engine log.';
        }
        return this.snapshot();
      }
      const probe = await probeLlamaHealth(this.baseUrl!, this.fetchImpl, 2000);
      if (probe.ok) {
        this.health = probe;
        this.state = 'running';
        this.startedAt = this.now().toISOString();
        this.message = `Running ${spec.modelId} on ${this.baseUrl}.`;
        this.append(`[loca] healthy after ${Math.round((timeoutMs - (deadline - this.now().getTime())) / 1000)}s.`);
        return this.snapshot();
      }
      await sleep(this.pollIntervalMs);
    }

    this.health = { ok: false, message: `No healthy engine after ${Math.round(timeoutMs / 1000)}s.` };
    await this.stop();
    this.state = 'error';
    this.message = `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${spec.modelId} to load. Check the engine log for the loader error.`;
    this.append(`[loca] ${this.message}`);
    return this.snapshot();
  }

  async stop(): Promise<LlamaServerSnapshot> {
    const child = this.child;
    if (!child) {
      this.state = this.state === 'unavailable' ? 'unavailable' : 'stopped';
      this.message = this.state === 'unavailable' ? INSTALL_HINT : 'Local engine is not running.';
      this.port = undefined;
      return this.snapshot();
    }
    this.stopping = true;
    this.state = 'stopping';
    this.message = 'Stopping the local engine…';

    const pid = child.pid;
    if (pid && (this.options.platform ?? process.platform) === 'win32') {
      // llama-server may spawn worker threads/child processes; kill the tree.
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      killer.once('error', () => undefined);
    } else {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (this.child) child.kill('SIGKILL');
      }, 3000).unref();
    }

    await Promise.race([
      new Promise<void>((resolve) => child.once('exit', () => resolve())),
      sleep(6000),
    ]);

    this.child = undefined;
    this.stopping = false;
    this.port = undefined;
    this.health = undefined;
    this.state = 'stopped';
    this.message = 'Local engine stopped.';
    this.append('[loca] stopped.');
    return this.snapshot();
  }

  /** Called on app quit; never leaves an orphaned server loading a model. */
  async dispose(): Promise<void> {
    await this.stop().catch(() => undefined);
  }
}