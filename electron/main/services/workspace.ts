import fs from 'node:fs/promises';
import path from 'node:path';
import type { RepoFile, RepoLimits } from '../../../src/core/repo/index';
import { isIgnoredPath } from '../../../src/core/repo/index';
import { WorkspaceSandbox } from '../../../src/core/permissions/sandbox';
import { LocaError } from '../../../src/core/errors';

const TEXT_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'dart', 'java', 'kt', 'kts', 'cs',
  'cpp', 'cc', 'c', 'h', 'hpp', 'rb', 'php', 'swift', 'm', 'mm', 'scala', 'sh', 'bash', 'ps1',
  'sql', 'md', 'mdx', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'html', 'htm',
  'css', 'scss', 'sass', 'less', 'vue', 'svelte', 'astro', 'gradle', 'xml', 'csv', 'txt', 'lock',
  'gitignore', 'dockerignore', 'editorconfig', 'prettierrc', 'eslintrc', 'babelrc', 'npmrc',
]);

const SECRET_FILE = /(^|[\\/])(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore)|id_rsa|id_ed25519|secrets?\.(json|ya?ml|txt))$/i;

export interface WorkspaceEntry {
  path: string;
  type: 'file' | 'dir';
  bytes?: number;
}

function isTextCandidate(filePath: string): boolean {
  if (SECRET_FILE.test(filePath.replace(/\\/g, '/'))) return false;
  const base = path.basename(filePath);
  if (base.startsWith('.')) {
    return TEXT_EXTENSIONS.has(base.replace(/^\./, '').toLowerCase());
  }
  const ext = base.split('.').pop()?.toLowerCase() ?? '';
  return TEXT_EXTENSIONS.has(ext);
}

/**
 * Reads the user's project with hard caps and ignore rules. Writes are atomic but never approved
 * here; the caller must go through the permission manager. Symlinks are not followed for writes and
 * are skipped while scanning, which prevents escaping the workspace through a link.
 */
export class WorkspaceService {
  readonly root: string;
  private readonly sandbox: WorkspaceSandbox;

  constructor(root: string) {
    this.root = path.resolve(root);
    this.sandbox = new WorkspaceSandbox({ root: this.root.replace(/\\/g, '/') });
  }

  resolve(relative: string): string {
    const resolved = this.sandbox.resolve(relative);
    return path.resolve(resolved.absolute);
  }

  async exists(relative: string): Promise<boolean> {
    try {
      await fs.access(this.resolve(relative));
      return true;
    } catch {
      return false;
    }
  }

  async tree(maxEntries = 5000): Promise<WorkspaceEntry[]> {
    const entries: WorkspaceEntry[] = [];
    const walk = async (relative: string, depth: number): Promise<void> => {
      if (depth > 12 || entries.length >= maxEntries) return;
      const dir = relative ? this.resolve(relative) : this.root;
      let items;
      try {
        items = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      items.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      for (const item of items) {
        if (entries.length >= maxEntries) return;
        const childRelative = relative ? `${relative}/${item.name}` : item.name;
        if (isIgnoredPath(childRelative) || item.isSymbolicLink()) continue;
        if (item.isDirectory()) {
          entries.push({ path: childRelative, type: 'dir' });
          await walk(childRelative, depth + 1);
        } else if (item.isFile() && isTextCandidate(childRelative)) {
          const stat = await fs.stat(path.join(dir, item.name)).catch(() => undefined);
          entries.push({ path: childRelative, type: 'file', ...(stat ? { bytes: stat.size } : {}) });
        }
      }
    };
    await walk('', 0);
    return entries;
  }

  async readFiles(limits: RepoLimits = {}): Promise<{ files: RepoFile[]; truncated: boolean }> {
    const maxFiles = limits.maxFiles ?? 20_000;
    const maxFileBytes = limits.maxFileBytes ?? 400_000;
    const maxTotalBytes = limits.maxTotalBytes ?? 32_000_000;
    const files: RepoFile[] = [];
    let total = 0;
    let truncated = false;

    const walk = async (relative: string, depth: number): Promise<void> => {
      if (depth > 12 || files.length >= maxFiles) {
        truncated = true;
        return;
      }
      const dir = relative ? this.resolve(relative) : this.root;
      let items;
      try {
        items = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const item of items) {
        if (files.length >= maxFiles || total >= maxTotalBytes) {
          truncated = true;
          return;
        }
        const childRelative = relative ? `${relative}/${item.name}` : item.name;
        if (isIgnoredPath(childRelative) || item.isSymbolicLink()) continue;
        if (item.isDirectory()) {
          await walk(childRelative, depth + 1);
          continue;
        }
        if (!item.isFile() || !isTextCandidate(childRelative)) continue;
        const absolute = path.join(dir, item.name);
        const stat = await fs.lstat(absolute).catch(() => undefined);
        if (!stat || !stat.isFile()) continue;
        if (stat.size > maxFileBytes) {
          truncated = true;
          continue;
        }
        const buffer = await fs.readFile(absolute).catch(() => undefined);
        if (!buffer || buffer.includes(0)) continue;
        if (total + buffer.length > maxTotalBytes) {
          truncated = true;
          return;
        }
        total += buffer.length;
        files.push({ path: childRelative, content: buffer.toString('utf8'), size: buffer.length });
      }
    };
    await walk('', 0);
    return { files, truncated };
  }

  async readText(relative: string, maxBytes = 2_000_000): Promise<string> {
    const absolute = this.resolve(relative);
    const real = await fs.realpath(absolute).catch(() => undefined);
    if (!real || !this.sandbox.contains(real.replace(/\\/g, '/'))) {
      throw new LocaError('SANDBOX_VIOLATION', `Refusing to read outside the workspace: ${relative}`);
    }
    const stat = await fs.stat(real).catch(() => undefined);
    if (!stat?.isFile()) throw new LocaError('NOT_FOUND', `File not found: ${relative}`);
    if (stat.size > maxBytes) throw new LocaError('VALIDATION', `File is too large to load (${stat.size} bytes): ${relative}`);
    const buffer = await fs.readFile(real);
    if (buffer.includes(0)) throw new LocaError('UNSUPPORTED_FORMAT', `Binary file cannot be opened as text: ${relative}`);
    return buffer.toString('utf8');
  }

  async writeText(relative: string, content: string): Promise<{ path: string; bytes: number }> {
    const absolute = this.resolve(relative);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    const tmp = `${absolute}.locacode.tmp`;
    const buffer = Buffer.from(content, 'utf8');
    await fs.writeFile(tmp, buffer);
    await fs.rename(tmp, absolute);
    return { path: relative, bytes: buffer.length };
  }
}
