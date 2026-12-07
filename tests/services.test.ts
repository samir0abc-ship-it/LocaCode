import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { resolveAppPaths, defaultDataRoot } from '../electron/main/services/paths';
import { SettingsStore, DEFAULT_SETTINGS } from '../electron/main/services/settings';
import { FileCatalogRepository } from '../electron/main/services/catalogStore';
import { WorkspaceService } from '../electron/main/services/workspace';
import { TerminalService } from '../electron/main/services/terminal';
import { GitService } from '../electron/main/services/git';
import { ResumableDownloader } from '../electron/main/services/downloader';
import { SEED_CATALOG } from '../src/core/model/catalog';

const tempDirs: string[] = [];

async function tempDir(prefix = 'locacode-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('app paths & settings', () => {
  it('builds a deterministic app-data layout', () => {
    const paths = resolveAppPaths('C:/data/locacode');
    expect(paths.models.endsWith('models')).toBe(true);
    expect(paths.catalogFile.endsWith('catalog.json')).toBe(true);
    expect(defaultDataRoot().length).toBeGreaterThan(2);
  });

  it('round-trips settings and keeps defaults for missing fields', async () => {
    const dir = await tempDir();
    const store = new SettingsStore(path.join(dir, 'settings.json'));
    expect(await store.load()).toEqual(DEFAULT_SETTINGS);
    await store.update({ mode: 'deep', terminalTimeoutMs: 5000 });
    const reloaded = new SettingsStore(path.join(dir, 'settings.json'));
    const value = await reloaded.load();
    expect(value.mode).toBe('deep');
    expect(value.terminalTimeoutMs).toBe(5000);
    expect(value.allowNetworkResearch).toBe(false);
  });

  it('persists the catalog atomically and merges seeds on first load', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'catalog.json');
    const catalog = new FileCatalogRepository(file);
    await catalog.init();
    expect(catalog.list().length).toBe(SEED_CATALOG.length);
    const entry = { ...SEED_CATALOG[0]!, id: 'custom-model', installed: true, localPath: 'C:/models/x.gguf' };
    catalog.upsert(entry);
    await catalog.save();

    const reloaded = new FileCatalogRepository(file);
    await reloaded.init();
    expect(reloaded.get('custom-model')?.installed).toBe(true);
    reloaded.remove('custom-model');
    await reloaded.save();
    expect(reloaded.get('custom-model')).toBeUndefined();
  });
});

describe('workspace service', () => {
  async function fixture(): Promise<WorkspaceService> {
    const dir = await tempDir();
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src', 'index.ts'), 'export const x = 1;\n');
    await fs.writeFile(path.join(dir, 'README.md'), '# Test\n');
    await fs.writeFile(path.join(dir, '.env'), 'SECRET=1\n');
    await fs.writeFile(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    return new WorkspaceService(dir);
  }

  it('reads text files, skips ignores and secrets', async () => {
    const workspace = await fixture();
    const { files } = await workspace.readFiles();
    const paths = files.map((file) => file.path);
    expect(paths).toContain('src/index.ts');
    expect(paths).toContain('README.md');
    expect(paths).not.toContain('.env');
    expect(paths.some((item) => item.startsWith('node_modules'))).toBe(false);
  });

  it('blocks path traversal and writes atomically', async () => {
    const workspace = await fixture();
    await expect(workspace.readText('../outside.txt')).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
    const result = await workspace.writeText('src/new.ts', 'export const y = 2;\n');
    expect(result.bytes).toBeGreaterThan(0);
    expect(await workspace.readText('src/new.ts')).toContain('y = 2');
  });

  it('reports a tree with types and sizes', async () => {
    const workspace = await fixture();
    const tree = await workspace.tree();
    expect(tree.find((entry) => entry.path === 'src' && entry.type === 'dir')).toBeTruthy();
    expect(tree.find((entry) => entry.path === 'README.md' && entry.type === 'file')?.bytes).toBeGreaterThan(0);
  });
});

describe('terminal service', () => {
  it('captures stdout and exit codes', async () => {
    const dir = await tempDir();
    const result = await new TerminalService().run('node -e "process.stdout.write(\'hello\')"', {
      cwd: dir,
      timeoutMs: 15000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('hello');
    expect(result.timedOut).toBe(false);
  });

  it('stops commands that exceed the timeout', async () => {
    const dir = await tempDir();
    const result = await new TerminalService().run('node -e "setTimeout(() => {}, 5000)"', {
      cwd: dir,
      timeoutMs: 1200,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(0);
  }, 20000);

  it('redacts obvious secrets in output', async () => {
    const dir = await tempDir();
    const result = await new TerminalService().run(
      'node -e "process.stdout.write(\'sk-abcdefghijklmnopqrstuvwx\')"',
      { cwd: dir, timeoutMs: 15000 },
    );
    expect(result.stdout).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(result.stdout).toContain('[REDACTED');
  });
});

describe('git soft gate', () => {
  it('reports availability without claiming a checkpoint', async () => {
    const dir = await tempDir();
    const git = new GitService();
    const availability = await git.detect();
    if (availability.available) {
      expect(availability.version).toMatch(/git version/i);
    } else {
      expect(availability.reason).toBeTruthy();
      await expect(git.checkpoint(dir, 'x')).rejects.toMatchObject({ code: 'GIT_UNAVAILABLE' });
    }
    expect(typeof (await git.isRepo(dir))).toBe('boolean');
  });
});

describe('resumable downloader', () => {
  function serve(content: Buffer, options: { ignoreRange?: boolean } = {}): Promise<{ url: string; close: () => Promise<void> }> {
    return new Promise((resolve) => {
      const server = http.createServer((request, response) => {
        const range = request.headers.range;
        if (range && !options.ignoreRange) {
          const start = Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0);
          const slice = content.subarray(start);
          response.writeHead(206, {
            'content-length': slice.length,
            'content-range': `bytes ${start}-${content.length - 1}/${content.length}`,
            'accept-ranges': 'bytes',
          });
          response.end(slice);
          return;
        }
        response.writeHead(200, { 'content-length': content.length });
        response.end(content);
      });
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        resolve({
          url: `http://127.0.0.1:${port}/model.gguf`,
          close: () => new Promise((done) => server.close(() => done())),
        });
      });
    });
  }

  it('resumes from a partial file and verifies the checksum', async () => {
    const dir = await tempDir();
    const models = path.join(dir, 'models');
    await fs.mkdir(models, { recursive: true });
    const content = crypto.randomBytes(4096);
    const sha256 = crypto.createHash('sha256').update(content).digest('hex');
    const server = await serve(content);
    try {
      await fs.writeFile(path.join(models, 'model.gguf.part'), content.subarray(0, 1000));
      const downloader = new ResumableDownloader({ modelsDir: models });
      const pulled = await downloader.pull({
        source: { type: 'direct', url: server.url },
        fileName: 'model.gguf',
        sizeBytes: content.length,
        sha256,
        downloadUrl: server.url,
      });
      expect(pulled.sha256Verified).toBe(true);
      expect(pulled.sizeBytes).toBe(content.length);
      expect(await fs.readFile(pulled.localPath)).toEqual(content);
    } finally {
      await server.close();
    }
  });

  it('restarts when the server ignores Range', async () => {
    const dir = await tempDir();
    const models = path.join(dir, 'models');
    await fs.mkdir(models, { recursive: true });
    const content = Buffer.from('abcdefghij'.repeat(200));
    const sha256 = crypto.createHash('sha256').update(content).digest('hex');
    const server = await serve(content, { ignoreRange: true });
    try {
      await fs.writeFile(path.join(models, 'model.gguf.part'), content.subarray(0, 500));
      const downloader = new ResumableDownloader({ modelsDir: models });
      const pulled = await downloader.pull({
        source: { type: 'direct', url: server.url },
        fileName: 'model.gguf',
        sizeBytes: content.length,
        sha256,
        downloadUrl: server.url,
      });
      expect(await fs.readFile(pulled.localPath)).toEqual(content);
    } finally {
      await server.close();
    }
  });

  it('fails closed on a checksum mismatch and deletes the partial', async () => {
    const dir = await tempDir();
    const models = path.join(dir, 'models');
    await fs.mkdir(models, { recursive: true });
    const content = Buffer.from('checksum test payload'.repeat(50));
    const server = await serve(content);
    try {
      const downloader = new ResumableDownloader({ modelsDir: models });
      await expect(
        downloader.pull({
          source: { type: 'direct', url: server.url },
          fileName: 'model.gguf',
          sizeBytes: content.length,
          sha256: '0'.repeat(64),
          downloadUrl: server.url,
        }),
      ).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' });
      await expect(fs.stat(path.join(models, 'model.gguf.part'))).rejects.toThrow();
    } finally {
      await server.close();
    }
  });

  it('imports a local GGUF and refuses deletion outside the store', async () => {
    const dir = await tempDir();
    const models = path.join(dir, 'models');
    await fs.mkdir(models, { recursive: true });
    const file = path.join(dir, 'local.gguf');
    await fs.writeFile(file, Buffer.from('GGUF-not-really'));
    const downloader = new ResumableDownloader({ modelsDir: models });
    const imported = await downloader.importLocal(file);
    expect(imported.sha256).toHaveLength(64);
    expect(imported.sizeBytes).toBeGreaterThan(0);
    await expect(downloader.remove(file)).rejects.toMatchObject({ code: 'SANDBOX_VIOLATION' });
  });
});
