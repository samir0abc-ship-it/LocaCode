#!/usr/bin/env tsx
/**
 * Catalog verifier / generator.
 *
 * This script NEVER invents model URLs, sizes, checksums or licenses. It reads the curated seed
 * catalog, asks the Hugging Face API for the real file tree, and writes a cache of the observed
 * metadata. Use `--check` in CI to fail when upstream metadata drifts from the seed catalog.
 *
 *   npm run catalog:build
 *   npm run catalog:build -- --check
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { SEED_CATALOG } from '../src/core/model/catalog';

interface TreeItem {
  type: 'file' | 'directory';
  path: string;
  size?: number;
  lfs?: { oid?: string; size?: number };
}

interface CacheEntry {
  id: string;
  repo: string;
  requestedFile: string;
  resolvedFile: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  license: string | null;
  checkedAt: string;
  issues: string[];
}

const outFile = path.join(process.cwd(), 'scripts', 'catalog-cache.json');
const strict = process.argv.includes('--check');
const userAgent = 'LocaCode/0.1 catalog-verifier (+local; no telemetry)';

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { 'user-agent': userAgent, accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return (await response.json()) as T;
}

async function verifyEntry(entry: (typeof SEED_CATALOG)[number]): Promise<CacheEntry> {
  const issues: string[] = [];
  const repo = entry.source.repo;
  const requestedFile = entry.source.file ?? '';
  if (!repo) {
    return {
      id: entry.id,
      repo: '',
      requestedFile,
      resolvedFile: null,
      sizeBytes: null,
      sha256: null,
      license: null,
      checkedAt: new Date().toISOString(),
      issues: ['Seed entry has no Hugging Face repo.'],
    };
  }
  if (!requestedFile) issues.push('Seed entry does not pin a file name.');

  const encoded = repo.split('/').map(encodeURIComponent).join('/');
  const revision = entry.source.revision ?? 'main';
  const [info, tree] = await Promise.all([
    getJson<{ cardData?: { license?: string }; tags?: string[] }>(`https://huggingface.co/api/models/${encoded}`),
    getJson<TreeItem[]>(`https://huggingface.co/api/models/${encoded}/tree/${revision}?recursive=true`),
  ]);

  const file = tree.find((item) => item.type === 'file' && item.path === requestedFile);
  if (!file) {
    issues.push(`File not found in ${repo}@${revision}: ${requestedFile}`);
  }
  const sizeBytes = file?.lfs?.size ?? file?.size ?? null;
  const sha256 = file?.lfs?.oid && /^[a-f0-9]{64}$/i.test(file.lfs.oid) ? file.lfs.oid : null;
  const license =
    info.cardData?.license ??
    info.tags?.find((tag) => tag.startsWith('license:'))?.slice('license:'.length) ??
    null;

  if (file && entry.sizeBytes > 0 && sizeBytes !== null && entry.sizeBytes !== sizeBytes) {
    issues.push(`Seed size ${entry.sizeBytes} differs from upstream ${sizeBytes}.`);
  }
  if (file && entry.sizeBytes === 0 && sizeBytes === null) {
    issues.push('Upstream did not report a size; seed size stays resolved at pull time.');
  }
  if (license && entry.license && license !== entry.license) {
    issues.push(`Seed license "${entry.license}" differs from upstream "${license}".`);
  }
  if (!sha256 && file) {
    issues.push('Upstream did not expose an LFS SHA-256; checksum remains unverified until download.');
  }

  return {
    id: entry.id,
    repo,
    requestedFile,
    resolvedFile: file?.path ?? null,
    sizeBytes,
    sha256,
    license,
    checkedAt: new Date().toISOString(),
    issues,
  };
}

async function main() {
  const results: CacheEntry[] = [];
  for (const entry of SEED_CATALOG) {
    if (entry.source.type !== 'huggingface') continue;
    process.stdout.write(`• ${entry.id} … `);
    try {
      const result = await verifyEntry(entry);
      results.push(result);
      console.log(result.issues.length ? `issues (${result.issues.length})` : 'ok');
      for (const issue of result.issues) console.log(`    - ${issue}`);
    } catch (error) {
      console.log('failed');
      results.push({
        id: entry.id,
        repo: entry.source.repo ?? '',
        requestedFile: entry.source.file ?? '',
        resolvedFile: null,
        sizeBytes: null,
        sha256: null,
        license: null,
        checkedAt: new Date().toISOString(),
        issues: [(error as Error).message],
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await fs.writeFile(
    outFile,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), source: 'huggingface-api', entries: results }, null, 2)}\n`,
    'utf8',
  );
  console.log(`\nWrote ${path.relative(process.cwd(), outFile)} with ${results.length} verified entries.`);

  const drift = results.filter((result) => result.issues.some((issue) => !/resolved at pull time|checksum remains unverified/.test(issue)));
  if (strict && drift.length > 0) {
    console.error(`\nCatalog drift detected in ${drift.length} entr${drift.length === 1 ? 'y' : 'ies'} (--check).`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Catalog verification failed:', error);
  process.exit(1);
});
