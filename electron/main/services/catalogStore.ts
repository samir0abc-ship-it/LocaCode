import fs from 'node:fs/promises';
import path from 'node:path';
import type { ModelCatalogEntry } from '../../../src/shared/types';
import type { CatalogRepository } from '../../../src/core/model/console';
import { cloneCatalog, SEED_CATALOG } from '../../../src/core/model/catalog';

/**
 * File-backed catalog. Seeds are merged on first run; user-installed entries are preserved.
 * Writes are atomic (temp file + rename) so a crash never leaves a half-written catalog.
 */
export class FileCatalogRepository implements CatalogRepository {
  private entries: ModelCatalogEntry[] = [];
  private loaded = false;

  constructor(private readonly file: string) {}

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as { version?: number; entries?: ModelCatalogEntry[] };
      const stored = Array.isArray(parsed.entries) ? parsed.entries : [];
      // Merge newly shipped seed entries (for example the extended open-weight catalog) while
      // keeping every user-installed, imported and connected entry untouched.
      const known = new Set(stored.map((entry) => entry.id));
      const missing = cloneCatalog(SEED_CATALOG).filter((entry) => !known.has(entry.id));
      this.entries = missing.length ? [...missing, ...stored] : stored;
      if (missing.length || !Array.isArray(parsed.entries)) await this.save();
    } catch {
      this.entries = cloneCatalog(SEED_CATALOG);
      await this.save();
    }
  }

  list(): ModelCatalogEntry[] {
    if (!this.loaded) {
      throw new Error('Catalog not loaded. Call init() before list().');
    }
    return this.entries;
  }

  get(id: string): ModelCatalogEntry | undefined {
    return this.list().find((entry) => entry.id === id);
  }

  upsert(entry: ModelCatalogEntry): void {
    const list = this.list();
    const index = list.findIndex((item) => item.id === entry.id);
    if (index >= 0) list[index] = entry;
    else list.push(entry);
  }

  remove(id: string): void {
    this.entries = this.list().filter((entry) => entry.id !== id);
  }

  async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const payload = JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), entries: this.entries }, null, 2);
    await fs.writeFile(tmp, payload, 'utf8');
    await fs.rename(tmp, this.file);
  }

  async init(): Promise<void> {
    await this.ensureLoaded();
  }
}
