import fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DownloadProgress, GgufSummary, ModelCatalogEntry } from '../../../src/shared/types';
import type { ModelDownloader, PulledArtifact, ResolvedArtifact } from '../../../src/core/model/console';
import { LocaError } from '../../../src/core/errors';
import { parseGgufMetadata } from '../../../src/core/model/gguf';
import { diskSpaceAt } from './hardwareScan';

const USER_AGENT = 'LocaCode/0.1 (local-first; explicit user downloads only)';
const PROGRESS_INTERVAL_MS = 200;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;

function safeFileName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? 'model.gguf';
  const cleaned = base.replace(/[<>:"|?*]/g, '_').replace(/\p{Cc}/gu, '_').replace(/^\.+/, '');
  if (!cleaned.toLowerCase().endsWith('.gguf')) throw new LocaError('VALIDATION', `Expected a .gguf file name, got "${name}".`);
  return cleaned;
}

async function sha256File(file: string, onProgress?: (bytes: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let read = 0;
    const stream = createReadStream(file);
    stream.on('data', (chunk) => {
      read += chunk.length;
      hash.update(chunk);
      onProgress?.(read);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function readMetadata(file: string): Promise<GgufSummary | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(file, 'r');
    const stat = await handle.stat();
    const length = Math.min(stat.size, MAX_METADATA_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    return parseGgufMetadata(new Uint8Array(buffer), file);
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function mirrorUrl(url: string, mirror?: string): string {
  if (!mirror) return url;
  if (!/^https?:\/\//i.test(mirror)) throw new LocaError('VALIDATION', 'Mirror must be an http(s) base URL.');
  if (url.startsWith('https://huggingface.co/')) {
    return `${mirror.replace(/\/+$/, '')}/${url.slice('https://huggingface.co/'.length)}`;
  }
  return url;
}

export interface DownloaderOptions {
  modelsDir: string;
  onProgress?: (progress: DownloadProgress) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Resumable downloader. The partial file is kept on cancel/error so a later pull resumes with a
 * Range request. A checksum mismatch deletes the partial file and fails closed. No download ever
 * starts without an explicit user action (the console enforces approval).
 */
export class ResumableDownloader implements ModelDownloader {
  private readonly active = new Map<string, AbortController>();

  constructor(private readonly options: DownloaderOptions) {}

  progressId(fileName: string): string {
    return `dl_${fileName}`;
  }

  cancel(id: string): void {
    this.active.get(id)?.abort();
  }

  private emit(progress: DownloadProgress): void {
    this.options.onProgress?.(progress);
  }

  async pull(artifact: ResolvedArtifact, options: { mirror?: string; signal?: AbortSignal } = {}): Promise<PulledArtifact> {
    await fs.mkdir(this.options.modelsDir, { recursive: true });
    const fileName = safeFileName(artifact.fileName);
    const target = path.join(this.options.modelsDir, fileName);
    const part = `${target}.part`;
    const id = this.progressId(fileName);
    const controller = new AbortController();
    this.active.set(id, controller);
    const signal = options.signal ?? controller.signal;
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const existing = await fs.stat(target).catch(() => undefined);
      if (existing) {
        const check = await this.verifyFile(target, artifact.sizeBytes, artifact.sha256);
        if (check.ok) {
          const metadata = await readMetadata(target);
          this.emit({
            id,
            receivedBytes: existing.size,
            totalBytes: existing.size,
            bytesPerSecond: 0,
            state: 'done',
            attempts: 0,
          });
          return {
            localPath: target,
            sizeBytes: existing.size,
            ...(artifact.sha256 ? { sha256: artifact.sha256 } : {}),
            sha256Verified: Boolean(artifact.sha256),
            ...(metadata ? { metadata } : {}),
          };
        }
        await fs.rm(target, { force: true });
      }

      if (artifact.sizeBytes > 0) {
        const free = await diskSpaceAt(this.options.modelsDir);
        if (free > 0 && free * 1e9 < artifact.sizeBytes * 1.1) {
          throw new LocaError(
            'VALIDATION',
            `Not enough disk space: need ~${(artifact.sizeBytes / 1e9).toFixed(1)}GB, ${free.toFixed(1)}GB free.`,
          );
        }
      }

      const url = mirrorUrl(artifact.downloadUrl, options.mirror);
      const attempts = 3;
      let lastError: unknown;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          const pulled = await this.downloadOnce({ id, url, part, target, artifact, signal, attempt });
          return pulled;
        } catch (error) {
          lastError = error;
          if (error instanceof LocaError && error.code === 'CANCELLED') throw error;
          if (attempt < attempts) {
            this.emit({
              id,
              receivedBytes: (await fs.stat(part).catch(() => ({ size: 0 }))).size,
              totalBytes: artifact.sizeBytes,
              bytesPerSecond: 0,
              state: 'downloading',
              attempts: attempt,
              error: (error as Error).message,
            });
            await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
          }
        }
      }
      throw lastError instanceof Error ? lastError : new Error('Download failed.');
    } finally {
      this.active.delete(id);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  private async downloadOnce(input: {
    id: string;
    url: string;
    part: string;
    target: string;
    artifact: ResolvedArtifact;
    signal: AbortSignal;
    attempt: number;
  }): Promise<PulledArtifact> {
    const { id, url, part, target, artifact, signal, attempt } = input;
    const startBytes = (await fs.stat(part).catch(() => ({ size: 0 }))).size;
    this.emit({
      id,
      receivedBytes: startBytes,
      totalBytes: artifact.sizeBytes,
      bytesPerSecond: 0,
      state: startBytes > 0 ? 'downloading' : 'resolving',
      attempts: attempt,
    });

    let response: Response;
    try {
      response = await this.options.fetchImpl?.(url, {
        headers: {
          'user-agent': USER_AGENT,
          ...(startBytes > 0 ? { range: `bytes=${startBytes}-` } : {}),
        },
        signal,
      }) ?? await fetch(url, {
        headers: {
          'user-agent': USER_AGENT,
          ...(startBytes > 0 ? { range: `bytes=${startBytes}-` } : {}),
        },
        signal,
      });
    } catch (error) {
      if (signal.aborted) {
        throw new LocaError('CANCELLED', `Download cancelled; partial file kept for resume.`);
      }
      throw new LocaError('NETWORK', `Download failed: ${(error as Error).message}`, { cause: error });
    }

    if (!response.ok) {
      if (response.status === 416 && artifact.sizeBytes > 0 && startBytes === artifact.sizeBytes) {
        // Already complete; finalize below.
      } else {
        throw new LocaError('NETWORK', `Download failed with HTTP ${response.status}.`);
      }
    }

    const resumed = response.status === 206 && startBytes > 0;
    if (!resumed && startBytes > 0) {
      // Server ignored the Range header; restart cleanly instead of corrupting the file.
      await fs.rm(part, { force: true });
    }

    let totalBytes = artifact.sizeBytes;
    const contentLength = Number(response.headers.get('content-length') ?? 0);
    if (resumed) {
      totalBytes = artifact.sizeBytes || startBytes + contentLength;
    } else if (contentLength > 0) {
      totalBytes = contentLength;
    }

    let received = resumed ? startBytes : 0;
    const startedAt = this.options.now?.() ?? Date.now();
    let lastEmit = 0;
    const report = (force = false) => {
      const now = this.options.now?.() ?? Date.now();
      if (!force && now - lastEmit < PROGRESS_INTERVAL_MS) return;
      lastEmit = now;
      const elapsed = Math.max(1, now - startedAt) / 1000;
      this.emit({
        id,
        receivedBytes: received,
        totalBytes,
        bytesPerSecond: Math.round((received - (resumed ? startBytes : 0)) / elapsed),
        state: 'downloading',
        attempts: attempt,
      });
    };

    if (response.status !== 416 && response.body) {
      const handle = await fs.open(part, resumed ? 'a' : 'w');
      try {
        const reader = response.body.getReader();
        while (true) {
          let chunk;
          try {
            chunk = await reader.read();
          } catch (error) {
            if (signal.aborted) throw new LocaError('CANCELLED', 'Download cancelled; partial file kept for resume.');
            throw new LocaError('NETWORK', `Stream failed: ${(error as Error).message}`, { cause: error });
          }
          if (chunk.done) break;
          const value = chunk.value;
          await handle.write(value);
          received += value.length;
          report();
        }
      } finally {
        await handle.close();
      }
    }
    report(true);

    this.emit({
      id,
      receivedBytes: received,
      totalBytes: totalBytes || received,
      bytesPerSecond: 0,
      state: 'verifying',
      attempts: attempt,
    });

    const check = await this.verifyFile(part, artifact.sizeBytes, artifact.sha256);
    if (!check.ok) {
      await fs.rm(part, { force: true });
      throw new LocaError('CHECKSUM_MISMATCH', `Downloaded file failed verification: ${check.messages.join(' ')}`);
    }
    await fs.rm(target, { force: true });
    await fs.rename(part, target);
    const metadata = await readMetadata(target);
    const stat = await fs.stat(target);
    this.emit({
      id,
      receivedBytes: stat.size,
      totalBytes: stat.size,
      bytesPerSecond: 0,
      state: 'installing',
      attempts: attempt,
    });
    return {
      localPath: target,
      sizeBytes: stat.size,
      ...(artifact.sha256 ? { sha256: artifact.sha256 } : {}),
      sha256Verified: Boolean(artifact.sha256),
      ...(metadata ? { metadata } : {}),
    };
  }

  private async verifyFile(
    file: string,
    expectedSize: number,
    expectedSha?: string,
  ): Promise<{ ok: boolean; messages: string[] }> {
    const messages: string[] = [];
    const stat = await fs.stat(file).catch(() => undefined);
    if (!stat) return { ok: false, messages: [`Missing file: ${file}`] };
    if (expectedSize > 0 && stat.size !== expectedSize) {
      // A resumed partial is allowed to be short; the caller only uses this for completion checks.
      return { ok: false, messages: [`Size mismatch: expected ${expectedSize}, got ${stat.size}`] };
    }
    if (expectedSha) {
      const actual = await sha256File(file);
      if (actual.toLowerCase() !== expectedSha.toLowerCase()) {
        return { ok: false, messages: [`SHA-256 mismatch: expected ${expectedSha}, got ${actual}`] };
      }
      messages.push('SHA-256 verified.');
    } else {
      messages.push('No checksum published by the source; recorded as unverified.');
    }
    messages.push(`Size: ${stat.size} bytes.`);
    return { ok: true, messages };
  }

  /** Reads size and GGUF metadata for an existing local file without hashing multi-GB weights. */
  async probeLocal(localPath: string): Promise<PulledArtifact & { metadata?: GgufSummary }> {
    const resolved = path.resolve(localPath);
    const stat = await fs.stat(resolved).catch(() => undefined);
    if (!stat?.isFile()) throw new LocaError('NOT_FOUND', `File not found: ${resolved}`);
    if (!resolved.toLowerCase().endsWith('.gguf')) {
      throw new LocaError('UNSUPPORTED_FORMAT', 'Only .gguf files can be connected.');
    }
    const metadata = await readMetadata(resolved);
    return {
      localPath: resolved,
      sizeBytes: stat.size,
      sha256Verified: false,
      ...(metadata ? { metadata } : {}),
    };
  }

  async importLocal(localPath: string): Promise<PulledArtifact & { metadata?: GgufSummary }> {
    const resolved = path.resolve(localPath);
    const stat = await fs.stat(resolved).catch(() => undefined);
    if (!stat?.isFile()) throw new LocaError('NOT_FOUND', `File not found: ${resolved}`);
    if (!resolved.toLowerCase().endsWith('.gguf')) throw new LocaError('UNSUPPORTED_FORMAT', 'Only .gguf files can be imported.');
    const sha256 = await sha256File(resolved);
    const metadata = await readMetadata(resolved);
    return {
      localPath: resolved,
      sizeBytes: stat.size,
      sha256,
      sha256Verified: false,
      ...(metadata ? { metadata } : {}),
    };
  }

  async remove(localPath: string): Promise<void> {
    const resolved = path.resolve(localPath);
    const root = path.resolve(this.options.modelsDir);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      throw new LocaError('SANDBOX_VIOLATION', 'Refusing to delete a file outside the LocaCode model store.');
    }
    await fs.rm(resolved, { force: true });
    await fs.rm(`${resolved}.part`, { force: true });
  }

  async verify(entry: ModelCatalogEntry): Promise<{ ok: boolean; messages: string[] }> {
    if (!entry.localPath) return { ok: false, messages: ['Model has no local path.'] };
    return this.verifyFile(entry.localPath, entry.sizeBytes, entry.sha256);
  }
}
