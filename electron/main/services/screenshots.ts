import fs from 'node:fs/promises';
import path from 'node:path';
import type { WebContents } from 'electron';
import { LocaError } from '../../../src/core/errors';

/**
 * Screenshot capture for the in-app browser.
 *
 * Screenshots are evidence: they are saved as PNG under the project's `.locacode/screenshots`
 * folder (already gitignored) so the user can attach them to chat or keep them after the turn.
 * Nothing is uploaded anywhere. The data URL is returned for preview only.
 */

export const SCREENSHOT_LIMITS = {
  /** Longest edge. A taller page is scaled down instead of failing. */
  maxDimension: 4096,
  /** Refuse absurd PNGs rather than freezing the renderer. */
  maxBytes: 16 * 1024 * 1024,
};

export interface ScreenshotSize {
  width: number;
  height: number;
  scale: number;
  scaled: boolean;
}

export interface CaptureOutcome {
  png: Buffer;
  width: number;
  height: number;
  fullPage: boolean;
  note?: string;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** Timestamped, collision-free file name. */
export function screenshotFileName(date: Date = new Date(), fullPage = false): string {
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `shot-${stamp}${fullPage ? '-full' : ''}.png`;
}

/** Aspect-preserving downscale so the longest edge never exceeds `maxDimension`. */
export function fitScreenshot(width: number, height: number, maxDimension = SCREENSHOT_LIMITS.maxDimension): ScreenshotSize {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new LocaError('VALIDATION', 'The page reported an invalid size for the screenshot.');
  }
  const longest = Math.max(width, height);
  const scale = longest > maxDimension ? maxDimension / longest : 1;
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    scale,
    scaled: scale < 1,
  };
}

export function screenshotDir(projectRoot: string | undefined, artifactsDir: string): string {
  return projectRoot
    ? path.join(projectRoot, '.locacode', 'screenshots')
    : path.join(artifactsDir, 'screenshots');
}

export async function saveScreenshot(directory: string, name: string, png: Buffer): Promise<string> {
  if (png.length > SCREENSHOT_LIMITS.maxBytes) {
    throw new LocaError('VALIDATION', `Screenshot is ${(png.length / 1024 / 1024).toFixed(1)} MB, which is too large.`);
  }
  await fs.mkdir(directory, { recursive: true });
  const target = path.join(directory, name);
  await fs.writeFile(target, png);
  return target;
}

/**
 * Screenshots are app data, so a project-local capture folder ignores itself. This keeps evidence
 * next to the code without a `git status` surprise or an accidental push of UI screenshots.
 */
export async function ensureScreenshotIgnore(directory: string): Promise<void> {
  const folderRoot = path.dirname(path.resolve(directory));
  const ignoreFile = path.join(folderRoot, '.gitignore');
  try {
    await fs.access(ignoreFile);
    return;
  } catch {
    // No ignore file yet: create one that covers the whole app-data folder.
  }
  await fs.mkdir(folderRoot, { recursive: true });
  await fs.writeFile(ignoreFile, '# LocaCode app data (screenshots, caches)\n*\n', 'utf8');
}

interface LayoutMetrics {
  cssContentSize?: { width?: number; height?: number };
  contentSize?: { width?: number; height?: number };
}

async function captureFullPage(guest: WebContents): Promise<CaptureOutcome> {
  const debug = guest.debugger;
  const attachedHere = !debug.isAttached();
  if (attachedHere) debug.attach('1.3');
  try {
    await debug.sendCommand('Page.enable');
    const metrics = (await debug.sendCommand('Page.getLayoutMetrics')) as LayoutMetrics;
    const raw = metrics.cssContentSize ?? metrics.contentSize ?? {};
    const size = fitScreenshot(Number(raw.width ?? 0), Number(raw.height ?? 0));
    const result = (await debug.sendCommand('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: size.width, height: size.height, scale: size.scale },
    })) as { data?: string };
    if (!result?.data) throw new Error('the page returned an empty image');
    const png = Buffer.from(result.data, 'base64');
    return {
      png,
      width: Math.max(1, Math.round(size.width * size.scale)),
      height: Math.max(1, Math.round(size.height * size.scale)),
      fullPage: true,
      ...(size.scaled ? { note: `Full page scaled to ${SCREENSHOT_LIMITS.maxDimension}px on the longest edge.` } : {}),
    };
  } finally {
    if (attachedHere && debug.isAttached()) debug.detach();
  }
}

async function captureViewport(guest: WebContents): Promise<CaptureOutcome> {
  const image = await guest.capturePage();
  if (image.isEmpty()) {
    throw new LocaError('VALIDATION', 'The browser view returned an empty screenshot. Make sure the Browser panel is visible.');
  }
  const { width, height } = image.getSize();
  return { png: image.toPNG(), width, height, fullPage: false };
}

/**
 * Captures the browser. Full-page capture uses the Chrome DevTools Protocol; if the page blocks it
 * (e.g. another debugger is attached) the call falls back to the visible viewport and says so.
 */
export async function captureWebContents(guest: WebContents, options: { fullPage?: boolean } = {}): Promise<CaptureOutcome> {
  if (guest.isDestroyed()) {
    throw new LocaError('VALIDATION', 'The browser view was closed before the screenshot was taken.');
  }
  if (!options.fullPage) return captureViewport(guest);
  try {
    return await captureFullPage(guest);
  } catch (error) {
    const viewport = await captureViewport(guest);
    return {
      ...viewport,
      note: `Full-page capture was unavailable (${(error as Error).message}); captured the visible viewport instead.`,
    };
  }
}
