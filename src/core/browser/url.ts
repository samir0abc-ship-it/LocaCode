/**
 * URL handling for the in-app browser. Pure so it can be tested without Electron.
 * Only http(s) is allowed: `file:`, `javascript:` and app schemes never reach the webview.
 */

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export function isLocalHostName(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, '');
  return value === 'localhost' || value === '127.0.0.1' || value === '0.0.0.0' || value === '::1';
}

/**
 * Turns what a user typed into a navigable URL.
 * `localhost:5173` and `127.0.0.1:8080` default to http; everything else defaults to https.
 * Returns null for empty input and for anything that is not http(s).
 */
export function normalizeBrowserUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  let candidate: string;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(value)) {
    // `localhost:5173` looks like a URL scheme to the parser, so it must be handled first.
    candidate = `http://${value}`;
  } else if (SCHEME.test(value)) {
    candidate = value;
  } else {
    candidate = `https://${value}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  return parsed.toString();
}

/** Short label for the toolbar, e.g. `localhost:5173/dashboard`. */
export function displayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return url;
  }
}
