import { LocaError } from '../errors';

/**
 * Workspace path sandbox. Pure string handling so it can be unit-tested and shared with the
 * renderer. The Electron service additionally resolves real paths (symlink checks) before I/O.
 */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export interface SandboxOptions {
  root: string;
  caseSensitive?: boolean;
  allowAbsoluteWithinRoot?: boolean;
}

export interface ResolvedPath {
  absolute: string;
  relative: string;
}

function normalizeRoot(root: string): string {
  const normalized = root.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) throw new LocaError('SANDBOX_VIOLATION', 'Workspace root is empty.');
  if (normalized.includes('\0')) throw new LocaError('SANDBOX_VIOLATION', 'Path contains a NUL byte.');
  return normalized;
}

function isAbsolute(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:\//.test(path) || path.startsWith('//');
}

export class WorkspaceSandbox {
  readonly root: string;
  private readonly caseSensitive: boolean;
  private readonly allowAbsoluteWithinRoot: boolean;

  constructor(options: SandboxOptions) {
    this.root = normalizeRoot(options.root);
    this.caseSensitive = options.caseSensitive ?? false;
    this.allowAbsoluteWithinRoot = options.allowAbsoluteWithinRoot ?? true;
  }

  private canon(path: string): string {
    return this.caseSensitive ? path : path.toLowerCase();
  }

  resolve(input: string): ResolvedPath {
    if (!input || !input.trim()) throw new LocaError('SANDBOX_VIOLATION', 'Path is empty.');
    if (input.includes('\0')) throw new LocaError('SANDBOX_VIOLATION', 'Path contains a NUL byte.');
    const raw = input.trim().replace(/\\/g, '/');
    if (/^[a-zA-Z]:/.test(raw) && !/^[a-zA-Z]:\//.test(raw)) {
      throw new LocaError('SANDBOX_VIOLATION', `Malformed drive path: ${input}`);
    }

    let relativeInput = raw;
    if (isAbsolute(raw)) {
      if (!this.allowAbsoluteWithinRoot) {
        throw new LocaError('SANDBOX_VIOLATION', 'Absolute paths are not allowed. Use a workspace-relative path.');
      }
      const rootCanon = this.canon(this.root);
      const rawCanon = this.canon(raw.replace(/\/{2,}/g, '/'));
      if (rawCanon === rootCanon) {
        relativeInput = '.';
      } else if (rawCanon.startsWith(`${rootCanon}/`)) {
        relativeInput = raw.slice(this.root.length + 1);
      } else {
        throw new LocaError('SANDBOX_VIOLATION', `Path escapes the workspace: ${input}`, {
          details: { root: this.root },
        });
      }
    }

    const segments: string[] = [];
    for (const segment of relativeInput.split('/')) {
      if (!segment || segment === '.') continue;
      if (segment === '..') {
        throw new LocaError('SANDBOX_VIOLATION', 'Path traversal ("..") is not allowed.', {
          details: { input },
        });
      }
      if (segment.includes(':')) {
        throw new LocaError('SANDBOX_VIOLATION', 'Alternate data streams or drive segments are not allowed in relative paths.');
      }
      if (/[<>"|?*]/.test(segment)) {
        throw new LocaError('SANDBOX_VIOLATION', `Invalid path character in "${segment}".`);
      }
      if (WINDOWS_RESERVED.test(segment)) {
        throw new LocaError('SANDBOX_VIOLATION', `Reserved Windows filename "${segment}".`);
      }
      segments.push(segment);
    }
    const relative = segments.join('/');
    return {
      absolute: relative ? `${this.root}/${relative}` : this.root,
      relative: relative || '.',
    };
  }

  contains(absolutePath: string): boolean {
    const candidate = this.canon(absolutePath.replace(/\\/g, '/').replace(/\/+$/, ''));
    const root = this.canon(this.root);
    return candidate === root || candidate.startsWith(`${root}/`);
  }
}
