import fs from 'node:fs/promises';
import path from 'node:path';
import type { ArtifactRef, ArtifactSink, MemorySink } from '../../../src/core/context/artifacts';
import { hashString, nowIso } from '../../../src/core/util';

/**
 * Disk-backed artifact and memory sinks under the app-data folder. Artifacts are content-addressed
 * so a repeated tool output costs one file. Memory sessions are plain Markdown so the user can read,
 * diff and delete them.
 */

interface IndexEntry extends ArtifactRef {
  file: string;
}

export class FileArtifactSink implements ArtifactSink {
  private index = new Map<string, IndexEntry>();

  constructor(private readonly root: string) {}

  async init(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    try {
      const raw = await fs.readFile(path.join(this.root, 'index.json'), 'utf8');
      const parsed = JSON.parse(raw) as { entries?: IndexEntry[] };
      for (const entry of parsed.entries ?? []) {
        if (entry?.contentHash && entry?.file) this.index.set(entry.contentHash, entry);
      }
    } catch {
      // First run: no index yet.
    }
  }

  async put(input: { kind: ArtifactRef['kind']; label: string; content: string }): Promise<ArtifactRef> {
    const contentHash = hashString(input.content);
    const existing = this.index.get(contentHash);
    if (existing) return this.toRef(existing);
    const id = `art_${contentHash}`;
    const file = `${id}.txt`;
    await fs.mkdir(this.root, { recursive: true });
    await fs.writeFile(path.join(this.root, file), input.content, 'utf8');
    const entry: IndexEntry = {
      id,
      kind: input.kind,
      label: input.label.slice(0, 200),
      contentHash,
      bytes: Buffer.byteLength(input.content, 'utf8'),
      createdAt: nowIso(),
      path: file,
      file,
    };
    this.index.set(contentHash, entry);
    await this.saveIndex();
    return this.toRef(entry);
  }

  async get(id: string): Promise<string | undefined> {
    const entry = Array.from(this.index.values()).find((item) => item.id === id);
    if (!entry) return undefined;
    try {
      return await fs.readFile(path.join(this.root, entry.file), 'utf8');
    } catch {
      return undefined;
    }
  }

  list(): ArtifactRef[] {
    return Array.from(this.index.values())
      .map((entry) => this.toRef(entry))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private toRef(entry: IndexEntry): ArtifactRef {
    const { file: _file, ...ref } = entry;
    return ref;
  }

  private async saveIndex(): Promise<void> {
    const tmp = path.join(this.root, 'index.json.tmp');
    const entries = Array.from(this.index.values()).slice(-2000);
    await fs.writeFile(tmp, JSON.stringify({ version: 1, entries }, null, 2), 'utf8');
    await fs.rename(tmp, path.join(this.root, 'index.json'));
  }
}

export class FileMemorySink implements MemorySink {
  constructor(private readonly root: string) {}

  async write(relativePath: string, content: string): Promise<void> {
    const safe = relativePath.replace(/\\/g, '/').split('/').filter((segment) => segment && segment !== '..').join('/');
    const target = path.join(this.root, safe);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  }
}
