import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SEED_CATALOG, downloadCommandFor } from '../src/core/model/catalog';
import { GENERATED_CATALOG } from '../src/core/model/catalog.generated';
import { discoverGgufFiles } from '../electron/main/services/localScan';
import { ResumableDownloader } from '../electron/main/services/downloader';
import { MemoryCatalogRepository, ModelConsole } from '../src/core/model/console';
import { makeHardware } from './helpers';

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'locacode-local-scan-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('extended open-weight catalog', () => {
  it('lists 70+ small and big open-weight models with download commands', () => {
    const hf = SEED_CATALOG.filter((entry) => entry.source.type === 'huggingface');
    const big = hf.filter((entry) => entry.tier === 'big');
    const small = hf.filter((entry) => entry.tier === 'small');
    expect(hf.length).toBeGreaterThanOrEqual(70);
    expect(big.length).toBeGreaterThanOrEqual(10);
    expect(small.length).toBeGreaterThanOrEqual(30);
    for (const entry of hf) {
      expect(entry.source.repo, entry.id).toMatch(/^[\w.-]+\/[\w.-]+$/);
      expect(entry.source.file, entry.id).toMatch(/\.gguf$/i);
      expect(downloadCommandFor(entry)).toBe(`/model pull ${entry.source.repo}:${entry.source.file}`);
    }
    expect(new Set(hf.map((entry) => entry.id)).size).toBe(hf.length);
  });

  it('includes the latest Nov/Dec 2026 open-weight releases', () => {
    const idText = GENERATED_CATALOG.map((entry) => `${entry.id} ${entry.displayName}`).join('\n').toLowerCase();
    for (const needle of ['loyal 6gb', 'muse glimmer 1.5', 'dory 2.0', 'loop4', 'sensenova loop', 'lfm3-1.7b-looped', 'inkling-2-mini']) {
      expect(idText, needle).toContain(needle);
    }
    const loyal = GENERATED_CATALOG.find((entry) => entry.source.repo === 'LoyalAI/loyal-6gb');
    expect(loyal?.source.file).toBe('loyal-6gb.gguf');
    expect(loyal?.sizeBytes).toBeGreaterThan(6_000_000_000);
  });

  it('has verified size and checksum evidence for generated entries', () => {
    for (const entry of GENERATED_CATALOG) {
      expect(entry.sizeBytes, entry.id).toBeGreaterThan(0);
      expect(entry.sha256, entry.id).toMatch(/^[a-f0-9]{64}$/i);
      expect(entry.license, entry.id).toBeTruthy();
    }
  });
});

describe('local model discovery', () => {
  it('finds existing GGUF files in known folders and skips partials and small files', async () => {
    const root = await tempDir();
    const nested = path.join(root, 'sub', 'nested');
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, 'big-model.gguf'), Buffer.alloc(2048));
    await fs.writeFile(path.join(root, 'tiny.gguf'), Buffer.alloc(10));
    await fs.writeFile(path.join(root, 'partial.gguf.part'), Buffer.alloc(4096));
    await fs.writeFile(path.join(root, 'mmproj-model.gguf'), Buffer.alloc(4096));

    const result = await discoverGgufFiles([root], { minSizeBytes: 1024 });
    expect(result.files).toHaveLength(1);
    expect(result.files[0]!.endsWith('big-model.gguf')).toBe(true);
    expect(result.scannedDirs).toEqual([root]);
  });

  it('connects an existing local model without downloading or copying it', async () => {
    const root = await tempDir();
    const models = path.join(root, 'models');
    await fs.mkdir(models, { recursive: true });
    const file = path.join(root, 'Qwen3-4B-Instruct-Q4_K_M.gguf');
    await fs.writeFile(file, Buffer.alloc(4096));

    const catalog = new MemoryCatalogRepository();
    const consoleMachine = new ModelConsole({
      hardware: makeHardware(),
      resolver: {
        search: async () => [],
        resolve: async () => {
          throw new Error('connect must not resolve remote artifacts');
        },
      },
      downloader: new ResumableDownloader({ modelsDir: models }),
      catalog,
    });

    const result = await consoleMachine.connectLocal(file);
    const entry = result.data as { id: string; installed: boolean; localPath?: string; tier: string; sizeBytes: number };
    expect(result.ok).toBe(true);
    expect(entry.installed).toBe(true);
    expect(entry.localPath).toBe(path.resolve(file));
    expect(entry.tier).toBe('small');
    expect(entry.sizeBytes).toBe(4096);

    // Connecting the same path again reuses the existing entry.
    const again = await consoleMachine.connectLocal(file);
    expect((again.data as { id: string }).id).toBe(entry.id);
    expect(catalog.list().filter((item) => item.installed)).toHaveLength(1);
  });
});
