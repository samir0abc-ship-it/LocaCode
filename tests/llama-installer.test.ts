import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  fetchLlamaRelease,
  installLlamaServer,
  llamaAssetPattern,
  selectLlamaRelease,
} from '../electron/main/services/llamaInstaller';
import { LocaError } from '../src/core/errors';

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'locacode-llama-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const releases = [
  {
    tag_name: 'v1.1.1',
    assets: [{ name: 'nightly-tag.txt', browser_download_url: 'https://example/nightly', size: 12 }],
  },
  {
    tag_name: 'b13059',
    assets: [
      { name: 'cudart-llama-bin-win-cuda-13.5-x64.zip', browser_download_url: 'https://example/cudart', size: 100 },
      { name: 'llama-b13059-bin-win-cpu-x64.zip', browser_download_url: 'https://example/win', size: 200 },
      { name: 'llama-b13059-bin-macos-arm64.tar.gz', browser_download_url: 'https://example/mac', size: 300 },
    ],
  },
];

describe('llama asset selection', () => {
  it('picks the Windows CPU x64 build and skips the metadata-only release', () => {
    const picked = selectLlamaRelease(releases, 'win32', 'x64');
    expect(picked.tag).toBe('b13059');
    expect(picked.asset.name).toBe('llama-b13059-bin-win-cpu-x64.zip');
    expect(picked.asset.url).toBe('https://example/win');
  });

  it('picks the macOS arm64 build', () => {
    const picked = selectLlamaRelease(releases, 'darwin', 'arm64');
    expect(picked.asset.name).toBe('llama-b13059-bin-macos-arm64.tar.gz');
  });

  it('rejects unsupported platforms and architectures instead of guessing', () => {
    expect(() => llamaAssetPattern('aix', 'x64')).toThrow(LocaError);
    expect(() => llamaAssetPattern('win32', 'mips')).toThrow(LocaError);
    expect(() => selectLlamaRelease(releases, 'linux', 'x64')).toThrow(/No llama.cpp release/);
  });

  it('maps GitHub API errors to actionable messages', async () => {
    const forbidden = (async () => new Response('rate limited', { status: 403 })) as unknown as typeof fetch;
    await expect(fetchLlamaRelease(forbidden, 'win32', 'x64')).rejects.toThrow(/rate limit/i);
    const offline = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(fetchLlamaRelease(offline, 'win32', 'x64')).rejects.toThrow(/Cannot reach GitHub/);
  });
});

describe('managed llama-server install', () => {
  it('downloads, extracts, records a sha256 and returns the real binary path', async () => {
    const runtime = await tempDir();
    const archive = new TextEncoder().encode('fake zip bytes');
    const expectedSha = crypto.createHash('sha256').update(Buffer.from(archive)).digest('hex');
    const calls: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('api.github.com')) {
        return new Response(JSON.stringify(releases), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(archive, { status: 200, headers: { 'content-length': String(archive.length) } });
    }) as unknown as typeof fetch;

    const result = await installLlamaServer({
      runtimeDir: runtime,
      platform: 'win32',
      arch: 'x64',
      fetchImpl: fakeFetch,
      extractImpl: async (_file, target) => {
        await fs.mkdir(path.join(target, 'build', 'bin'), { recursive: true });
        await fs.writeFile(path.join(target, 'build', 'bin', 'llama-server.exe'), 'binary');
      },
    });

    expect(calls[0]).toContain('api.github.com');
    expect(result.version).toBe('b13059');
    expect(result.asset).toBe('llama-b13059-bin-win-cpu-x64.zip');
    expect(result.sha256).toBe(expectedSha);
    expect(result.binaryPath).toContain(path.join('llama-b13059', 'build', 'bin', 'llama-server.exe'));
    await expect(fs.access(result.binaryPath)).resolves.toBeUndefined();
    await expect(fs.access(path.join(runtime, '.install'))).rejects.toBeTruthy();
  });

  it('fails cleanly when the archive has no llama-server', async () => {
    const runtime = await tempDir();
    const fakeFetch = (async (input: string | URL | Request) => {
      if (String(input).includes('api.github.com')) {
        return new Response(JSON.stringify(releases), { status: 200 });
      }
      return new Response(new TextEncoder().encode('x'), { status: 200, headers: { 'content-length': '1' } });
    }) as unknown as typeof fetch;

    await expect(
      installLlamaServer({
        runtimeDir: runtime,
        platform: 'win32',
        arch: 'x64',
        fetchImpl: fakeFetch,
        extractImpl: async (_file, target) => {
          await fs.mkdir(target, { recursive: true });
          await fs.writeFile(path.join(target, 'README.txt'), 'no binary');
        },
      }),
    ).rejects.toThrow(/does not contain llama-server/);
  });
});
