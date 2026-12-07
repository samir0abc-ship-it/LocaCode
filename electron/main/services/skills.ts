import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { SkillRecord } from '../../../src/shared/types';
import {
  buildSkillsPrompt,
  parseSkillDocument,
  parseSkillSource,
  slugifySkillId,
  splitFrontmatter,
  type ParsedSkill,
} from '../../../src/core/skills/skills';
import { LocaError, toLocaError } from '../../../src/core/errors';
import { nowIso } from '../../../src/core/util';

const MAX_FILES = 120;
const MAX_FILE_BYTES = 1_500_000;
const MAX_TOTAL_BYTES = 8_000_000;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.svn', '.hg', '__pycache__', 'dist', 'build']);
const SKIP_FILES = /(^|\/)(\.DS_Store|Thumbs\.db|\.env(\..*)?|id_rsa|id_ed25519|.*\.(pem|key|p12|pfx))$/i;

interface SkillsIndexFile {
  version: 1;
  skills: SkillRecord[];
}

interface StagedFile {
  relativePath: string;
  content: Buffer;
}

interface GitHubTreeItem {
  path: string;
  type: 'blob' | 'tree';
  size?: number;
}

export interface InstalledSkill {
  skill: SkillRecord;
  warnings: string[];
  updated: boolean;
}

export interface SkillsPrompt {
  prompt: string;
  names: string[];
}

/**
 * Local skill store. Skills are installed under the app-data folder, never inside the user's
 * project, and only enabled skills are injected into chat. The store never executes skill files;
 * SKILL.md is instruction text for the model, and every capability it mentions still goes through
 * the normal approval gates.
 */
export class SkillsStore {
  private index: SkillsIndexFile = { version: 1, skills: [] };
  private ready = false;

  constructor(
    private readonly dir: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get root(): string {
    return this.dir;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    try {
      const raw = await fs.readFile(this.indexFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<SkillsIndexFile>;
      this.index = {
        version: 1,
        skills: Array.isArray(parsed.skills) ? parsed.skills.filter(isSkillRecord) : [],
      };
    } catch {
      this.index = { version: 1, skills: [] };
    }
    // Drop entries whose folder was removed outside the app.
    const present: SkillRecord[] = [];
    for (const skill of this.index.skills) {
      if (await this.exists(skill.id)) present.push(skill);
    }
    this.index.skills = present;
    this.ready = true;
    await this.save();
  }

  list(): SkillRecord[] {
    return this.index.skills.map((skill) => ({ ...skill, files: skill.files.map((file) => ({ ...file })) }));
  }

  get(id: string): SkillRecord | undefined {
    const skill = this.index.skills.find((item) => item.id === id);
    return skill ? { ...skill, files: skill.files.map((file) => ({ ...file })) } : undefined;
  }

  async read(id: string): Promise<string> {
    const skill = this.require(id);
    for (const file of skill.files) {
      if (path.basename(file.path).toLowerCase() === 'skill.md') {
        return fs.readFile(path.join(this.skillDir(skill.id), file.path), 'utf8');
      }
    }
    throw new LocaError('NOT_FOUND', `Skill "${id}" has no SKILL.md on disk.`);
  }

  async setEnabled(id: string, enabled: boolean): Promise<SkillRecord> {
    const skill = this.require(id);
    skill.enabled = enabled;
    await this.save();
    return { ...skill, files: skill.files.map((file) => ({ ...file })) };
  }

  async remove(id: string): Promise<void> {
    this.require(id);
    await fs.rm(this.skillDir(id), { recursive: true, force: true });
    this.index.skills = this.index.skills.filter((item) => item.id !== id);
    await this.save();
  }

  async promptForEnabled(): Promise<SkillsPrompt> {
    const entries: Array<{ name: string; description: string; source: string; body: string }> = [];
    const names: string[] = [];
    for (const skill of this.index.skills) {
      if (!skill.enabled) continue;
      try {
        const raw = await this.read(skill.id);
        const body = splitFrontmatter(raw).body;
        if (!body) continue;
        entries.push({
          name: skill.name,
          description: skill.description,
          source: skill.source,
          body,
        });
        names.push(skill.name);
      } catch {
        // A missing folder must not poison every chat turn; the skill simply stays inactive.
      }
    }
    return { prompt: buildSkillsPrompt(entries), names };
  }

  /** Installs a folder from disk. The user picked it; the controller asked for write approval. */
  async installFromLocal(folderPath: string): Promise<InstalledSkill> {
    const folder = path.resolve(folderPath);
    const stat = await fs.stat(folder).catch(() => undefined);
    if (!stat?.isDirectory()) throw new LocaError('NOT_FOUND', `Not a folder: ${folder}`);
    const staged = await this.collectLocalFiles(folder);
    const skillFile = staged.find((file) => path.basename(file.relativePath).toLowerCase() === 'skill.md');
    if (!skillFile) throw new LocaError('VALIDATION', `No SKILL.md found in ${folder}.`);

    const parsed = parseSkillDocument(skillFile.content.toString('utf8'), path.basename(folder));
    return this.persist(parsed, staged, `local:${folder}`, 'local', []);
  }

  /** Installs from GitHub, raw.githubusercontent.com, a direct .md URL, or owner/repo shorthand. */
  async installFromUrl(input: string): Promise<InstalledSkill> {
    const source = parseSkillSource(input);
    if (source.kind === 'direct') {
      const text = await this.fetchText(source.url);
      const parsed = parseSkillDocument(text, fileNameOf(source.url) ?? 'skill');
      const staged: StagedFile[] = [{ relativePath: 'SKILL.md', content: Buffer.from(text, 'utf8') }];
      return this.persist(parsed, staged, source.url, 'url', [
        'Only the linked SKILL.md was downloaded. Supporting files in that folder are not included.',
      ]);
    }

    const repo = { owner: source.owner, repo: source.repo };
    const branch = source.ref ?? (await this.defaultBranch(repo.owner, repo.repo));

    if (source.kind === 'raw') {
      const text = await this.fetchText(this.rawUrl(repo.owner, repo.repo, branch, source.filePath));
      const parsed = parseSkillDocument(text, path.posix.basename(path.posix.dirname(source.filePath)) || repo.repo);
      const staged: StagedFile[] = [{ relativePath: 'SKILL.md', content: Buffer.from(text, 'utf8') }];
      return this.persist(parsed, staged, input, 'url', [
        'Only the linked SKILL.md was downloaded. Supporting files in that folder are not included.',
      ]);
    }

    const tree = await this.githubTree(repo.owner, repo.repo, branch);
    const files = tree.tree.filter((item) => item.type === 'blob').map((item) => item.path);

    const subpath = (source.subpath ?? '').replace(/^\/+|\/+$/g, '');
    const prefix = subpath ? `${subpath}/` : '';
    const rootFile = `${prefix}SKILL.md`;
    let skillPath: string | undefined;
    const warnings: string[] = [];

    if (files.includes(rootFile)) {
      skillPath = rootFile;
    } else if (subpath) {
      throw new LocaError(
        'NOT_FOUND',
        `${subpath} has no SKILL.md in ${repo.owner}/${repo.repo}@${branch}. Open the skill folder on GitHub and copy its /tree/ URL.`,
      );
    } else {
      const candidates = files.filter(
        (file) => file.toLowerCase().endsWith('/skill.md') || file.toLowerCase() === 'skill.md',
      );
      if (candidates.length === 1) {
        skillPath = candidates[0];
      } else if (candidates.length === 0) {
        throw new LocaError(
          'NOT_FOUND',
          `${prefix || 'the repository root'} has no SKILL.md. Paste a /tree/<branch>/<folder> URL for the skill you want.`,
        );
      } else {
        const dirs = candidates.slice(0, 10).map((file) => path.posix.dirname(file));
        throw new LocaError(
          'VALIDATION',
          `This repository contains ${candidates.length} skills. Paste the URL of the one you want (for example /tree/${branch}/${dirs[0]}). Options: ${dirs.join(', ')}${candidates.length > 10 ? ', …' : ''}`,
        );
      }
    }

    const skillDir = path.posix.dirname(skillPath!);
    const base = skillDir === '.' ? '' : `${skillDir}/`;
    const members = files
      .filter((file) => (base ? file.startsWith(base) : !file.includes('/')))
      .sort((a, b) => a.localeCompare(b));
    if (members.length > MAX_FILES) {
      throw new LocaError('VALIDATION', `Skill folder has ${members.length} files; the limit is ${MAX_FILES}.`);
    }

    const staged: StagedFile[] = [];
    let total = 0;
    for (const member of members) {
      const relativePath = base ? member.slice(base.length) : member;
      if (!relativePath || SKIP_FILES.test(relativePath) || safeSegments(relativePath) === null) continue;
      const content = await this.fetchBuffer(this.rawUrl(repo.owner, repo.repo, branch, member));
      if (content.length > MAX_FILE_BYTES) {
        warnings.push(`${relativePath} was skipped (${content.length} bytes > ${MAX_FILE_BYTES}).`);
        continue;
      }
      total += content.length;
      if (total > MAX_TOTAL_BYTES) {
        throw new LocaError('VALIDATION', `Skill exceeds the ${MAX_TOTAL_BYTES} byte limit.`);
      }
      staged.push({ relativePath, content });
    }
    if (staged.length === 0) throw new LocaError('VALIDATION', 'Skill folder contains no readable files.');
    if (tree.truncated) warnings.push('GitHub truncated the file listing; verify that the skill is complete.');

    const skillFile = staged.find((file) => file.relativePath.toLowerCase() === 'skill.md') ?? staged[0]!;
    const parsed = parseSkillDocument(
      skillFile.content.toString('utf8'),
      path.posix.basename(skillDir) || repo.repo,
    );
    return this.persist(parsed, staged, input, 'github', warnings);
  }

  private async persist(
    parsed: ParsedSkill,
    staged: StagedFile[],
    source: string,
    sourceType: SkillRecord['sourceType'],
    extraWarnings: string[],
  ): Promise<InstalledSkill> {
    if (staged.length === 0) throw new LocaError('VALIDATION', 'Skill folder is empty.');
    const id = slugifySkillId(parsed.name);
    const existing = this.index.skills.find((skill) => skill.id === id);
    const stagingDir = path.join(this.dir, `.staging-${crypto.randomBytes(6).toString('hex')}`);
    const target = this.skillDir(id);

    try {
      for (const file of staged) {
        const segments = safeSegments(file.relativePath);
        if (!segments) throw new LocaError('SANDBOX_VIOLATION', `Unsafe path in skill: ${file.relativePath}`);
        const destination = path.join(stagingDir, ...segments);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, file.content);
      }

      await fs.rm(target, { recursive: true, force: true });
      await fs.mkdir(this.dir, { recursive: true });
      await fs.rename(stagingDir, target);
    } catch (error) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      throw toLocaError(error);
    }

    const files = staged.map((file) => ({
      path: file.relativePath.replace(/\\/g, '/'),
      bytes: file.content.length,
    }));
    const skill: SkillRecord = {
      id,
      name: parsed.name,
      description: parsed.description,
      ...(parsed.version ? { version: parsed.version } : {}),
      ...(parsed.license ? { license: parsed.license } : {}),
      source,
      sourceType,
      enabled: existing?.enabled ?? true,
      installedAt: nowIso(),
      files,
      bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    };

    this.index.skills = [...this.index.skills.filter((item) => item.id !== id), skill];
    await this.save();
    return { skill: { ...skill }, warnings: [...parsed.warnings, ...extraWarnings], updated: Boolean(existing) };
  }

  private async collectLocalFiles(folder: string): Promise<StagedFile[]> {
    const staged: StagedFile[] = [];
    let total = 0;

    const walk = async (absolute: string, relative: string, depth: number): Promise<void> => {
      if (depth > 8) return;
      const entries = await fs.readdir(absolute, { withFileTypes: true });
      for (const entry of entries) {
        if (staged.length >= MAX_FILES) return;
        const nextRelative = relative ? `${relative}/${entry.name}` : entry.name;
        if (SKIP_FILES.test(nextRelative)) continue;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue;
          await walk(path.join(absolute, entry.name), nextRelative, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        const filePath = path.join(absolute, entry.name);
        const stat = await fs.stat(filePath);
        if (stat.size > MAX_FILE_BYTES) continue;
        const content = await fs.readFile(filePath);
        if (content.subarray(0, 8192).includes(0)) continue;
        total += content.length;
        if (total > MAX_TOTAL_BYTES) throw new LocaError('VALIDATION', 'Skill folder is too large.');
        staged.push({ relativePath: nextRelative, content });
      }
    };

    await walk(folder, '', 0);
    if (staged.length >= MAX_FILES) {
      throw new LocaError('VALIDATION', `Skill folder has too many files (limit ${MAX_FILES}).`);
    }
    return staged;
  }

  private async defaultBranch(owner: string, repo: string): Promise<string> {
    const data = await this.fetchJson<{ default_branch?: string }>(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    );
    return data.default_branch || 'main';
  }

  private async githubTree(
    owner: string,
    repo: string,
    ref: string,
  ): Promise<{ tree: GitHubTreeItem[]; truncated: boolean }> {
    const data = await this.fetchJson<{ tree?: GitHubTreeItem[]; truncated?: boolean }>(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    );
    return { tree: Array.isArray(data.tree) ? data.tree : [], truncated: Boolean(data.truncated) };
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const response = await this.request(url, 'application/vnd.github+json');
    try {
      return (await response.json()) as T;
    } catch (error) {
      throw new LocaError('NETWORK', `Invalid JSON from ${url}.`, { cause: error });
    }
  }

  private async fetchText(url: string): Promise<string> {
    const response = await this.request(url, 'text/plain');
    return response.text();
  }

  private async fetchBuffer(url: string): Promise<Buffer> {
    const response = await this.request(url, '*/*');
    return Buffer.from(await response.arrayBuffer());
  }

  private async request(url: string, accept: string): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { accept, 'user-agent': 'LocaCode/0.1 skill-installer (+local)' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new LocaError('NETWORK', `Cannot reach ${url}: ${(error as Error).message}`, { cause: error });
    }
    if (response.status === 403 || response.status === 429) {
      throw new LocaError(
        'RATE_LIMITED',
        'GitHub refused the request (rate limit or private repository). Try again later or paste a raw SKILL.md link.',
      );
    }
    if (response.status === 404) {
      throw new LocaError('NOT_FOUND', `Not found: ${url}. Private repositories need a raw public link.`);
    }
    if (!response.ok) {
      throw new LocaError('NETWORK', `Request failed with HTTP ${response.status}: ${url}`);
    }
    return response;
  }

  private rawUrl(owner: string, repo: string, ref: string, filePath: string): string {
    const encoded = filePath
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${ref}/${encoded}`;
  }

  private skillDir(id: string): string {
    return path.join(this.dir, slugifySkillId(id));
  }

  private async exists(id: string): Promise<boolean> {
    try {
      const stat = await fs.stat(this.skillDir(id));
      return stat.isDirectory();
    } catch {
      return false;
    }
  }

  private require(id: string): SkillRecord {
    const skill = this.index.skills.find((item) => item.id === id);
    if (!skill) throw new LocaError('NOT_FOUND', `Skill "${id}" is not installed.`);
    return skill;
  }

  private get indexFile(): string {
    return path.join(this.dir, 'index.json');
  }

  private async save(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const tmp = `${this.indexFile}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(this.index, null, 2)}\n`, 'utf8');
    await fs.rename(tmp, this.indexFile);
  }

  get initialized(): boolean {
    return this.ready;
  }
}

function isSkillRecord(value: unknown): value is SkillRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<SkillRecord>;
  return (
    typeof record.id === 'string' &&
    typeof record.name === 'string' &&
    typeof record.description === 'string' &&
    typeof record.enabled === 'boolean' &&
    Array.isArray(record.files)
  );
}

function safeSegments(relativePath: string): string[] | null {
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;
  const segments = normalized.split('/').filter((segment) => segment && segment !== '.');
  if (segments.length === 0 || segments.includes('..')) return null;
  return segments;
}

function fileNameOf(url: string): string | undefined {
  try {
    const name = path.posix.basename(new URL(url).pathname);
    return name || undefined;
  } catch {
    return undefined;
  }
}
