#!/usr/bin/env node
/**
 * Local development launcher. Builds the Electron main process, starts Vite, then launches the
 * desktop shell. Nothing here needs a GPU; `--mock` forces the deterministic engine path.
 *
 *   npm run dev -- --mock
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

const require = createRequire(import.meta.url);
const root = process.cwd();
const mock = process.argv.includes('--mock') || process.env.LOCACODE_MOCK === '1';
const port = Number(process.env.LOCACODE_PORT ?? 5273);
const node = process.execPath;
const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });
}

async function waitForServer(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* not ready */
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error(`Vite did not become ready at ${url}`);
}

async function main() {
  console.log('[locacode] building Electron main process...');
  await run(node, [tscBin, '-p', 'tsconfig.main.json']);

  console.log(`[locacode] starting Vite on port ${port}...`);
  const vite = spawn(node, [viteBin, '--port', String(port), '--strictPort'], {
    cwd: root,
    stdio: 'inherit',
  });

  const url = `http://localhost:${port}`;
  await waitForServer(url);

  console.log(`[locacode] launching Electron${mock ? ' (mock mode)' : ''}...`);
  const electronPath = require('electron');
  const electron = spawn(electronPath, ['.', ...(mock ? ['--mock'] : [])], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      LOCACODE_RENDERER_URL: url,
      ...(mock ? { LOCACODE_MOCK: '1' } : {}),
    },
  });

  const shutdown = () => {
    vite.kill();
    electron.kill();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  electron.on('exit', (code) => {
    vite.kill();
    process.exit(code ?? 0);
  });
  vite.on('exit', (code) => {
    if (code && code !== 0) {
      electron.kill();
      process.exit(code);
    }
  });
}

main().catch((error) => {
  console.error('[locacode] dev launcher failed:', error);
  process.exit(1);
});
