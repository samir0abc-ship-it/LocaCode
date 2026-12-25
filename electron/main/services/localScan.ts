import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

/**
 * Finds .gguf model files that already exist on this device so LocaCode can connect them
 * without downloading again. Scans only well-known model folders, bounded in depth and count;
 * it never reads file contents here (metadata is read later by the model console).
 */
export const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.cache-locacode',
  'temp',
  'tmp',
]);

export interface LocalScanOptions {
  maxDepth?: number;
  maxFiles?: number;
  minSizeBytes?: number;
}

export function defaultModelScanDirs(modelsDir: string, home = os.homedir()): string[] {
  const candidates = [
    modelsDir,
    path.join(home, 'models'),
    path.join(home, '.lmstudio', 'models'),
    path.join(home, '.cache', 'lm-studio', 'models'),
    path.join(home, 'AppData', 'Local', 'LM-Studio'),
    path.join(home, '.cache', 'llama.cpp'),
    path.join(home, 'AppData', 'Local', 'llama.cpp'),
    path.join(home, 'jan', 'models'),
    path.join(home, '.ollama', 'models'),
    path.join(home, 'Documents', 'models'),
    path.join(home, 'Downloads', 'models'),
  ];
  return Array.from(new Set(candidates.map((dir) => path.resolve(dir))));
}

export async function discoverGgufFiles(
  roots: string[],
  options: LocalScanOptions = {},
): Promise<{ files: string[]; scannedDirs: string[] }> {
  const maxDepth = options.maxDepth ?? 4;
  const maxFiles = options.maxFiles ?? 40;
  const minSizeBytes = options.minSizeBytes ?? 64 * 1024 * 1024;
  const found: string[] = [];
  const seenFiles = new Set<string>();
  const scannedDirs: string[] = [];
  let visited = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (found.length >= maxFiles || visited > 4000) return;
    visited++;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= maxFiles) return;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
        if (depth < maxDepth) await walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (!lower.endsWith('.gguf') || lower.endsWith('.part')) continue;
      if (/mmproj|imatrix/i.test(entry.name)) continue;
      const key = full.replace(/\\/g, '/').toLowerCase();
      if (seenFiles.has(key)) continue;
      const stat = await fs.stat(full).catch(() => undefined);
      if (!stat || stat.size < minSizeBytes) continue;
      seenFiles.add(key);
      found.push(full);
    }
  }

  for (const root of roots) {
    const resolved = path.resolve(root);
    const stat = await fs.stat(resolved).catch(() => undefined);
    if (!stat?.isDirectory()) continue;
    scannedDirs.push(resolved);
    await walk(resolved, 1);
    if (found.length >= maxFiles) break;
  }

  return { files: found, scannedDirs };
}
