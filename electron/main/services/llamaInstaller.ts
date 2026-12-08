import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import extractZip from 'extract-zip';
import * as tar from 'tar';
import { LocaError } from '../../../src/core/errors';

/**
 * Managed llama-server installer.
 *
 * The release list comes from the official llama.cpp GitHub API, so the asset name, size and URL
 * are real metadata — never a guessed URL. The CPU build is chosen by default because it runs on
 * every machine; CUDA/Vulkan builds stay a manual choice.
 */

const RELEASES_API = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=15';
const DOWNLOAD_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_BINARY_DEPTH = 6;

export interface LlamaReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface LlamaReleaseInfo {
  tag: string;
  asset: LlamaReleaseAsset;
}

export interface LlamaDownloadProgress {
  received: number;
  total: number;
  percent: number;
}

export interface LlamaInstallResult {
  version: string;
  asset: string;
  binaryPath: string;
  bytes: number;
  sha256: string;
  totalSeconds: number;
}

export interface LlamaInstallOptions {
  runtimeDir: string;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture | string;
  fetchImpl?: typeof fetch;
  onProgress?: (progress: LlamaDownloadProgress) => void;
  /** Test seam: replaces archive extraction. */
  extractImpl?: (archive: string, targetDir: string) => Promise<void>;
  now?: () => number;
}

function normalizeArch(arch: string): 'x64' | 'arm64' {
  if (arch === 'x64' || arch === 'amd64') return 'x64';
  if (arch === 'arm64' || arch === 'aarch64') return 'arm64';
  throw new LocaError('VALIDATION', `No managed llama.cpp build for architecture ${arch}.`);
}

export function llamaAssetPattern(platform: NodeJS.Platform, arch: string): RegExp {
  const cpu = normalizeArch(arch);
  if (platform === 'win32') return new RegExp(`^llama-.*-bin-win-cpu-${cpu}\\.zip$`);
  if (platform === 'darwin') return new RegExp(`^llama-.*-bin-macos-${cpu}\\.tar\\.gz$`);
  if (platform === 'linux') return new RegExp(`^llama-.*-bin-ubuntu-${cpu}\\.tar\\.gz$`);
  throw new LocaError('VALIDATION', `No managed llama.cpp build for platform ${platform}.`);
}

/**
 * Picks the first release that actually ships a matching binary. The repository's "latest" release
 * can be a metadata-only tag, so filtering by asset is required.
 */
export function selectLlamaRelease(
  releases: Array<{ tag_name?: string; assets?: Array<{ name?: string; browser_download_url?: string; size?: number }> }>,
  platform: NodeJS.Platform,
  arch: string,
): LlamaReleaseInfo {
  const pattern = llamaAssetPattern(platform, arch);
  for (const release of releases) {
    if (!release.tag_name) continue;
    for (const asset of release.assets ?? []) {
      if (!asset.name || !asset.browser_download_url) continue;
      if (!pattern.test(asset.name)) continue;
      if (!asset.size || asset.size <= 0) continue;
      return {
        tag: release.tag_name,
        asset: { name: asset.name, url: asset.browser_download_url, size: asset.size },
      };
    }
  }
  throw new LocaError(
    'NOT_FOUND',
    `No llama.cpp release currently ships a ${platform}/${arch} CPU build. Configure a llama-server path manually in Settings.`,
  );
}

export async function fetchLlamaRelease(
  fetchImpl: typeof fetch = fetch,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): Promise<LlamaReleaseInfo> {
  let response: Response;
  try {
    response = await fetchImpl(RELEASES_API, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'LocaCode-managed-installer',
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new LocaError('NETWORK', `Cannot reach GitHub releases: ${(error as Error).message}`);
  }
  if (response.status === 403 || response.status === 429) {
    throw new LocaError('RATE_LIMITED', 'GitHub API rate limit reached. Try again later or set the llama-server path manually.');
  }
  if (!response.ok) {
    throw new LocaError('NETWORK', `GitHub releases returned HTTP ${response.status}.`);
  }
  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) throw new LocaError('NETWORK', 'Unexpected GitHub releases response.');
  return selectLlamaRelease(payload as Parameters<typeof selectLlamaRelease>[0], platform, arch);
}

export async function downloadArchive(
  asset: LlamaReleaseAsset,
  destination: string,
  options: { fetchImpl?: typeof fetch; onProgress?: (progress: LlamaDownloadProgress) => void } = {},
): Promise<{ bytes: number; sha256: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(asset.url, {
      headers: { 'user-agent': 'LocaCode-managed-installer' },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new LocaError('NETWORK', `Download failed: ${(error as Error).message}`);
  }
  if (!response.ok || !response.body) {
    throw new LocaError('NETWORK', `Download returned HTTP ${response.status}.`);
  }
  const total = Number(response.headers.get('content-length') ?? asset.size ?? 0);
  const handle = await fs.open(destination, 'w');
  const hash = crypto.createHash('sha256');
  let received = 0;
  try {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      await handle.write(value);
      hash.update(value);
      received += value.length;
      options.onProgress?.({
        received,
        total,
        percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0,
      });
    }
  } finally {
    await handle.close();
  }
  if (total > 0 && received !== total) {
    throw new LocaError('NETWORK', `Download incomplete: received ${received} of ${total} bytes.`);
  }
  return { bytes: received, sha256: hash.digest('hex') };
}

async function findServerBinary(root: string, platform: NodeJS.Platform): Promise<string | undefined> {
  const wanted = platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  async function walk(directory: string, depth: number): Promise<string | undefined> {
    if (depth > MAX_BINARY_DEPTH) return undefined;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isFile() && entry.name.toLowerCase() === wanted.toLowerCase()) return full;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const found = await walk(path.join(directory, entry.name), depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  return walk(root, 0);
}

async function defaultExtract(archive: string, targetDir: string): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  if (archive.toLowerCase().endsWith('.zip')) {
    await extractZip(archive, { dir: targetDir });
    return;
  }
  if (archive.toLowerCase().endsWith('.tar.gz')) {
    await tar.x({ file: archive, cwd: targetDir, strict: true });
    return;
  }
  throw new LocaError('VALIDATION', `Unsupported archive format: ${path.basename(archive)}`);
}

/** Downloads, extracts and registers one llama-server build under the app-data runtime folder. */
export async function installLlamaServer(options: LlamaInstallOptions): Promise<LlamaInstallResult> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const started = (options.now ?? Date.now)();
  const release = await fetchLlamaRelease(options.fetchImpl ?? fetch, platform, arch);

  const runtimeDir = path.resolve(options.runtimeDir);
  const workDir = path.join(runtimeDir, '.install');
  const downloadPath = path.join(workDir, release.asset.name);
  const stagingDir = path.join(workDir, 'extract');
  await fs.mkdir(workDir, { recursive: true });
  await fs.rm(downloadPath, { force: true });
  await fs.rm(stagingDir, { recursive: true, force: true });

  let downloaded: { bytes: number; sha256: string };
  try {
    downloaded = await downloadArchive(release.asset, downloadPath, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    });
    await (options.extractImpl ?? defaultExtract)(downloadPath, stagingDir);

    const found = await findServerBinary(stagingDir, platform);
    if (!found) {
      throw new LocaError('NOT_FOUND', `The downloaded ${release.tag} archive does not contain llama-server.`);
    }
    const relative = path.relative(stagingDir, found);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new LocaError('VALIDATION', 'Archive extraction escaped the staging folder.');
    }

    const targetDir = path.join(runtimeDir, `llama-${release.tag}`);
    await fs.rm(targetDir, { recursive: true, force: true });
    try {
      await fs.rename(stagingDir, targetDir);
    } catch {
      // Different volume or a locked folder: copy explicitly, then drop the staging copy.
      await fs.cp(stagingDir, targetDir, { recursive: true });
      await fs.rm(stagingDir, { recursive: true, force: true });
    }

    const binaryPath = path.join(targetDir, relative);
    await fs.access(binaryPath);
    return {
      version: release.tag,
      asset: release.asset.name,
      binaryPath,
      bytes: downloaded.bytes,
      sha256: downloaded.sha256,
      totalSeconds: Math.max(1, Math.round(((options.now ?? Date.now)() - started) / 1000)),
    };
  } finally {
    await fs.rm(downloadPath, { force: true }).catch(() => undefined);
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
