import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  buildLlamaArgs,
  findFreePort,
  LlamaServerSupervisor,
  probeLlamaHealth,
  resolveLlamaBinary,
} from '../electron/main/services/llamaServer';

const dirs: string[] = [];
const servers: http.Server[] = [];
const supervisors: LlamaServerSupervisor[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'locacode-engine-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(supervisors.splice(0).map((supervisor) => supervisor.stop().catch(() => undefined)));
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const FAKE_SERVER = `
const http = require('node:http');
const index = process.argv.indexOf('--port');
const port = Number(process.argv[index + 1]);
const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"status":"ok"}');
    return;
  }
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"data":[]}');
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => process.exit(0));
`;

describe('buildLlamaArgs', () => {
  it('binds loopback and expresses "all layers" for auto offload', () => {
    const args = buildLlamaArgs({
      modelPath: 'C:/models/qwen.gguf',
      modelId: 'qwen-coder',
      port: 18080,
      contextSize: 16384,
      gpuLayers: 'auto',
    });
    expect(args).toEqual([
      '--model',
      'C:/models/qwen.gguf',
      '--alias',
      'qwen-coder',
      '--host',
      '127.0.0.1',
      '--port',
      '18080',
      '--ctx-size',
      '16384',
      '--n-gpu-layers',
      '999',
    ]);
  });

  it('omits threads when unset and clamps an absurdly small context', () => {
    const args = buildLlamaArgs({
      modelPath: '/models/a.gguf',
      modelId: 'a',
      port: 18081,
      contextSize: 10,
      gpuLayers: 12,
    });
    expect(args).not.toContain('--threads');
    expect(args[args.indexOf('--ctx-size') + 1]).toBe('512');
    expect(args[args.indexOf('--n-gpu-layers') + 1]).toBe('12');
  });

  it('includes threads when configured', () => {
    const args = buildLlamaArgs({
      modelPath: 'm.gguf',
      modelId: 'm',
      port: 18082,
      contextSize: 4096,
      gpuLayers: 0,
      threads: 6,
    });
    expect(args[args.indexOf('--threads') + 1]).toBe('6');
  });
});

describe('resolveLlamaBinary', () => {
  it('prefers an explicitly configured executable', async () => {
    const dir = await tempDir();
    const explicit = path.join(dir, 'custom-server.exe');
    await fs.writeFile(explicit, '');
    await fs.writeFile(path.join(dir, 'llama-server.exe'), '');
    const found = await resolveLlamaBinary({
      configured: explicit,
      runtimeDir: dir,
      envPath: '',
      platform: 'win32',
    });
    expect(found.source).toBe('setting');
    expect(found.path).toBe(path.resolve(explicit));
  });

  it('falls back to the app-data runtime folder, then PATH', async () => {
    const runtime = await tempDir();
    const bin = await tempDir();
    await fs.writeFile(path.join(bin, 'llama-server.exe'), '');
    const fromPath = await resolveLlamaBinary({ runtimeDir: runtime, envPath: bin, platform: 'win32' });
    expect(fromPath.source).toBe('path');

    await fs.writeFile(path.join(runtime, 'llama-server.exe'), '');
    const fromRuntime = await resolveLlamaBinary({ runtimeDir: runtime, envPath: bin, platform: 'win32' });
    expect(fromRuntime.source).toBe('app-data');
  });

  it('reports missing with the searched locations instead of guessing', async () => {
    const runtime = await tempDir();
    const found = await resolveLlamaBinary({ runtimeDir: runtime, envPath: '', platform: 'win32' });
    expect(found.source).toBe('missing');
    expect(found.path).toBeUndefined();
    expect(found.searched[0]).toContain('llama-server.exe');
  });
});

describe('findFreePort', () => {
  it('never returns a port that is already bound', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const busy = (server.address() as net.AddressInfo).port;
    const port = await findFreePort(busy);
    expect(port).not.toBe(busy);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});

describe('probeLlamaHealth', () => {
  it('accepts a healthy /health response', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":"ok"}');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    const probe = await probeLlamaHealth(`http://127.0.0.1:${port}`);
    expect(probe.ok).toBe(true);
  });

  it('rejects a loading engine and an unreachable one', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(503);
      res.end('loading');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    expect((await probeLlamaHealth(`http://127.0.0.1:${port}`)).ok).toBe(false);
    expect((await probeLlamaHealth('http://127.0.0.1:1', fetch, 300)).ok).toBe(false);
  });
});

describe('LlamaServerSupervisor', () => {
  it('starts a real process, waits for health, then stops it', async () => {
    const dir = await tempDir();
    const modelPath = path.join(dir, 'model.gguf');
    const script = path.join(dir, 'fake-llama-server.cjs');
    await fs.writeFile(modelPath, 'GGUF');
    await fs.writeFile(script, FAKE_SERVER);

    const supervisor = new LlamaServerSupervisor({
      runtimeDir: dir,
      configuredBinary: () => script,
      // The fixture is a Node script, so run it with the current Node binary.
      spawnImpl: (command, args, options) => spawn(process.execPath, [script, ...args], options),
      pollIntervalMs: 50,
    });
    supervisors.push(supervisor);

    const started = await supervisor.start({
      modelPath,
      modelId: 'test-model',
      contextSize: 2048,
      gpuLayers: 0,
      startTimeoutMs: 15_000,
    });

    expect(started.state).toBe('running');
    expect(started.modelId).toBe('test-model');
    expect(started.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(started.pid).toBeGreaterThan(0);
    expect((await probeLlamaHealth(started.baseUrl!)).ok).toBe(true);

    const stopped = await supervisor.stop();
    expect(stopped.state).toBe('stopped');
    expect(stopped.logs.some((line) => line.includes('healthy after'))).toBe(true);
  }, 40_000);

  it('reports unavailable when no binary can be resolved', async () => {
    const dir = await tempDir();
    const modelPath = path.join(dir, 'model.gguf');
    await fs.writeFile(modelPath, 'GGUF');
    const supervisor = new LlamaServerSupervisor({
      runtimeDir: dir,
      configuredBinary: () => path.join(dir, 'definitely-missing.exe'),
      platform: 'win32',
    });
    supervisors.push(supervisor);
    const snapshot = await supervisor.start({ modelPath, modelId: 'm', contextSize: 2048, gpuLayers: 0 });
    expect(snapshot.state).toBe('unavailable');
    expect(snapshot.message).toContain('llama-server');
    expect(snapshot.binarySource).toBe('missing');
  });

  it('fails cleanly when the model file is gone', async () => {
    const dir = await tempDir();
    const binary = path.join(dir, 'llama-server.exe');
    await fs.writeFile(binary, '');
    const supervisor = new LlamaServerSupervisor({ runtimeDir: dir, configuredBinary: () => binary });
    supervisors.push(supervisor);
    const snapshot = await supervisor.start({
      modelPath: path.join(dir, 'nope.gguf'),
      modelId: 'm',
      contextSize: 2048,
      gpuLayers: 0,
    });
    expect(snapshot.state).toBe('error');
    expect(snapshot.message).toContain('Model file not found');
  });

  it('is a no-op to stop when nothing is running', async () => {
    const supervisor = new LlamaServerSupervisor({ runtimeDir: os.tmpdir() });
    supervisors.push(supervisor);
    expect((await supervisor.stop()).state).toBe('stopped');
  });
});