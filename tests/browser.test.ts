import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { displayUrl, isLocalHostName, normalizeBrowserUrl } from '../src/core/browser/url';
import {
  SCREENSHOT_LIMITS,
  ensureScreenshotIgnore,
  fitScreenshot,
  saveScreenshot,
  screenshotDir,
  screenshotFileName,
} from '../electron/main/services/screenshots';
import { toOpenAiMessages } from '../electron/main/services/engines';

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'locacode-shot-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('browser URL handling', () => {
  it('adds https for public hosts and http for local addresses', () => {
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com/');
    expect(normalizeBrowserUrl('localhost:5173')).toBe('http://localhost:5173/');
    expect(normalizeBrowserUrl('127.0.0.1:8080/dashboard')).toBe('http://127.0.0.1:8080/dashboard');
    expect(normalizeBrowserUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
  });

  it('rejects empty input and non-http schemes instead of guessing', () => {
    expect(normalizeBrowserUrl('   ')).toBeNull();
    expect(normalizeBrowserUrl('file:///C:/Windows/win.ini')).toBeNull();
    expect(normalizeBrowserUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeBrowserUrl('mailto:someone@example.com')).toBeNull();
  });

  it('detects loopback hosts and renders a short label', () => {
    expect(isLocalHostName('localhost')).toBe(true);
    expect(isLocalHostName('[::1]')).toBe(true);
    expect(isLocalHostName('example.com')).toBe(false);
    expect(displayUrl('http://localhost:5173/')).toBe('localhost:5173');
    expect(displayUrl('https://example.com/docs')).toBe('example.com/docs');
  });
});

describe('screenshot files', () => {
  it('names captures with a sortable timestamp and marks full-page shots', () => {
    const date = new Date(2026, 11, 8, 9, 5, 7);
    expect(screenshotFileName(date)).toBe('shot-20261208-090507.png');
    expect(screenshotFileName(date, true)).toBe('shot-20261208-090507-full.png');
  });

  it('fits large pages inside the pixel budget without distorting them', () => {
    const small = fitScreenshot(1280, 720);
    expect(small).toEqual({ width: 1280, height: 720, scale: 1, scaled: false });
    const tall = fitScreenshot(1000, 12_000);
    expect(tall.scaled).toBe(true);
    expect(tall.scale).toBeCloseTo(SCREENSHOT_LIMITS.maxDimension / 12_000, 6);
    expect(Math.round(tall.height * tall.scale)).toBe(SCREENSHOT_LIMITS.maxDimension);
  });

  it('refuses invalid page dimensions', () => {
    expect(() => fitScreenshot(0, 100)).toThrow(/invalid size/);
    expect(() => fitScreenshot(Number.NaN, 100)).toThrow(/invalid size/);
  });

  it('writes under the project .locacode folder and enforces the byte cap', async () => {
    const root = await tempDir();
    const dir = screenshotDir(root, path.join(root, 'artifacts'));
    expect(dir).toBe(path.join(root, '.locacode', 'screenshots'));
    expect(screenshotDir(undefined, path.join(root, 'artifacts'))).toBe(path.join(root, 'artifacts', 'screenshots'));

    const png = Buffer.from('png-bytes');
    const saved = await saveScreenshot(dir, 'shot-test.png', png);
    await expect(fs.readFile(saved)).resolves.toEqual(png);

    const huge = Buffer.alloc(SCREENSHOT_LIMITS.maxBytes + 1);
    await expect(saveScreenshot(dir, 'huge.png', huge)).rejects.toThrow(/too large/);
  });

  it('makes the project capture folder ignore itself and never overwrites an existing gitignore', async () => {
    const root = await tempDir();
    const dir = screenshotDir(root, path.join(root, 'artifacts'));
    await ensureScreenshotIgnore(dir);
    const ignore = path.join(root, '.locacode', '.gitignore');
    expect(await fs.readFile(ignore, 'utf8')).toContain('*');

    await fs.writeFile(ignore, 'custom\n', 'utf8');
    await ensureScreenshotIgnore(dir);
    expect(await fs.readFile(ignore, 'utf8')).toBe('custom\n');
  });
});

describe('vision message payload', () => {
  it('keeps plain text messages unchanged', () => {
    const [message] = toOpenAiMessages([{ role: 'user', content: 'hello' }]);
    expect(message).toEqual({ role: 'user', content: 'hello' });
  });

  it('sends images as OpenAI image_url content parts for user messages', () => {
    const [message] = toOpenAiMessages([
      { role: 'user', content: 'what is broken here?', images: ['data:image/png;base64,AAAA'] },
    ]);
    expect(message?.role).toBe('user');
    expect(Array.isArray(message?.content)).toBe(true);
    expect(message?.content).toEqual([
      { type: 'text', text: 'what is broken here?' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ]);
  });

  it('never attaches images to assistant or tool messages', () => {
    const [assistant] = toOpenAiMessages([
      { role: 'assistant', content: 'done', images: ['data:image/png;base64,AAAA'] },
    ]);
    expect(assistant).toEqual({ role: 'assistant', content: 'done' });
  });
});
