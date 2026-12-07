import { nowIso, shortId } from '../util';
import type { MemorySink } from '../context/artifacts';
import type { TokenCounter } from '../context/tokens';

export type MemoryKind = 'decision' | 'learning' | 'error' | 'task' | 'note';

export interface MemoryProvenance {
  source: string;
  taskId?: string;
  evidenceIds?: string[];
  quote?: string;
}

export interface MemoryRecord {
  id: string;
  kind: MemoryKind;
  content: string;
  tags: string[];
  provenance: MemoryProvenance;
  createdAt: string;
}

export interface MemorySearchResult {
  record: MemoryRecord;
  score: number;
}

/**
 * Durable memory with provenance. Every record names where it came from; records without a source
 * are rejected. Memory is not raw chat: it is extracted decisions/learnings with timestamps.
 */
export class MemoryStore {
  private records: MemoryRecord[] = [];

  add(input: { kind: MemoryKind; content: string; provenance: MemoryProvenance; tags?: string[] }): MemoryRecord {
    const content = input.content.trim();
    if (!content) throw new Error('Memory content is empty.');
    if (!input.provenance.source.trim()) throw new Error('Memory requires provenance (source).');
    const record: MemoryRecord = {
      id: shortId('mem'),
      kind: input.kind,
      content,
      tags: input.tags ?? [],
      provenance: { ...input.provenance },
      createdAt: nowIso(),
    };
    this.records.push(record);
    return record;
  }

  list(kind?: MemoryKind): MemoryRecord[] {
    return kind ? this.records.filter((record) => record.kind === kind) : [...this.records];
  }

  search(query: string, limit = 10): MemorySearchResult[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.records
      .map((record) => {
        const haystack = `${record.content} ${record.tags.join(' ')} ${record.kind}`.toLowerCase();
        const hits = terms.filter((term) => haystack.includes(term)).length;
        return { record, score: terms.length ? hits / terms.length : 0 };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  renderMarkdown(record: MemoryRecord): string {
    return [
      `# ${record.kind}: ${record.id}`,
      '',
      record.content,
      '',
      '## Provenance',
      '',
      `- source: ${record.provenance.source}`,
      ...(record.provenance.taskId ? [`- task: ${record.provenance.taskId}`] : []),
      ...(record.provenance.evidenceIds?.length ? [`- evidence: ${record.provenance.evidenceIds.join(', ')}`] : []),
      ...(record.provenance.quote ? [`- quote: ${record.provenance.quote}`] : []),
      `- created: ${record.createdAt}`,
      ...(record.tags.length ? [`- tags: ${record.tags.join(', ')}`] : []),
      '',
    ].join('\n');
  }

  async persist(record: MemoryRecord, sink: MemorySink): Promise<string> {
    const path = `memory/${record.kind}/${record.id}.md`;
    await sink.write(path, this.renderMarkdown(record));
    return path;
  }

  /** Used by compaction to write a consolidated memory index with stable order. */
  renderIndex(): string {
    return [
      '# Memory Index',
      '',
      ...this.records.map(
        (record) =>
          `- ${record.createdAt} · ${record.kind} · ${record.content.slice(0, 160)} (source: ${record.provenance.source})`,
      ),
      '',
    ].join('\n');
  }

  toJSON(): MemoryRecord[] {
    return this.list();
  }

  static fromJSON(records: MemoryRecord[]): MemoryStore {
    const store = new MemoryStore();
    store.records = records.filter((record) => record.provenance?.source).map((record) => ({ ...record }));
    return store;
  }
}

export function memoryContextLines(records: MemoryRecord[], counter: TokenCounter, budget: number): { lines: string[]; tokens: number } {
  const lines: string[] = [];
  let tokens = 0;
  for (const record of records) {
    const line = `- [${record.kind}] ${record.content} (source: ${record.provenance.source})`;
    const cost = counter.count(line);
    if (tokens + cost > budget) break;
    lines.push(line);
    tokens += cost;
  }
  return { lines, tokens };
}
