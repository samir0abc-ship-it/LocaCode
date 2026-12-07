import { Worker } from 'node:worker_threads';
import path from 'node:path';
import fs from 'node:fs/promises';
import { LocaError } from '../../../src/core/errors';

/**
 * Plugin worker sandbox. A tool plugin runs in an isolated worker with a hard timeout and a memory
 * cap, receives only the input it was given, and never receives secrets. This is a fault-isolation
 * boundary, not a security boundary against a hostile native binary: plugin code still runs with
 * the app's OS permissions, so remote/unsigned plugins stay unloadable and every plugin grant is
 * explicit. See docs/decisions/0006-plugin-worker-sandbox.md.
 */

export interface SandboxOptions {
  entry: string;
  cwd: string;
  timeoutMs?: number;
  memoryLimitMb?: number;
}

export interface SandboxResult {
  ok: boolean;
  output: string;
  error?: string;
  durationMs: number;
  timedOut: boolean;
  memoryLimitMb: number;
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  try {
    const mod = require(workerData.entry);
    const fn = typeof mod === 'function' ? mod : (mod && (mod.default || mod.run || mod.handler));
    if (typeof fn !== 'function') {
      parentPort.postMessage({ ok: false, error: 'Plugin entry must export a function (default, run or handler).' });
      return;
    }
    const result = await fn(workerData.input);
    let output;
    if (typeof result === 'string') output = result;
    else if (result === undefined) output = '';
    else output = JSON.stringify(result);
    parentPort.postMessage({ ok: true, output: String(output).slice(0, 200000) });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String((error && error.message) || error).slice(0, 4000) });
  }
})();
`;

function assertInside(root: string, target: string): void {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new LocaError('SANDBOX_VIOLATION', `Plugin entry escapes its folder: ${target}`);
  }
}

export async function runPluginWorker(options: SandboxOptions, input: unknown): Promise<SandboxResult> {
  const timeoutMs = Math.max(100, options.timeoutMs ?? 5000);
  const memoryLimitMb = Math.max(32, options.memoryLimitMb ?? 128);
  const entry = path.resolve(options.entry);
  assertInside(options.cwd, entry);
  const stat = await fs.stat(entry).catch(() => undefined);
  if (!stat?.isFile()) throw new LocaError('NOT_FOUND', `Plugin entry not found: ${entry}`);

  const started = Date.now();
  return new Promise<SandboxResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { entry, input },
      resourceLimits: { maxOldGenerationSizeMb: memoryLimitMb, maxYoungGenerationSizeMb: Math.min(32, memoryLimitMb) },
      stdout: true,
      stderr: true,
    });

    const finish = (result: Omit<SandboxResult, 'durationMs' | 'memoryLimitMb'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve({ ...result, durationMs: Date.now() - started, memoryLimitMb });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      finish({ ok: false, output: '', error: `Plugin exceeded ${timeoutMs}ms and was stopped.`, timedOut: true });
    }, timeoutMs);

    worker.on('message', (message: { ok: boolean; output?: string; error?: string }) => {
      finish({
        ok: Boolean(message?.ok),
        output: message?.output ?? '',
        ...(message?.error ? { error: message.error } : {}),
        timedOut: false,
      });
    });
    worker.on('error', (error) => {
      finish({ ok: false, output: '', error: error.message, timedOut });
    });
    worker.on('exit', (code) => {
      if (!settled) {
        finish({
          ok: false,
          output: '',
          error: code === 0 ? 'Plugin worker exited without a result.' : `Plugin worker exited with code ${code}.`,
          timedOut,
        });
      }
    });
  });
}

export const SANDBOX_LIMITS = { defaultTimeoutMs: 5000, defaultMemoryLimitMb: 128 } as const;
