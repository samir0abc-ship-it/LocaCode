import { hashString, nowIso } from '../util';
import type { ContextSection, Citation } from '../../shared/types';
import type { TokenCounter } from '../context/tokens';
import type { RepoFile } from '../repo/index';
import { chunksForFile } from '../repo/index';

export interface RetrievalDoc {
  id: string;
  path: string;
  startLine: number;
  endLine: number;
  symbol?: string;
  content: string;
  kind: 'code' | 'doc' | 'memory' | 'research';
  updatedAt: string;
  hash: string;
  vector: number[];
}

export interface RetrievalResult {
  doc: RetrievalDoc;
  score: number;
  vectorScore: number;
  keywordScore: number;
  reasons: string[];
  citation: Citation & { path: string; startLine: number; endLine: number };
}

export interface RetrievalOptions {
  limit?: number;
  includeMemory?: boolean;
  boostPaths?: string[];
  symbols?: string[];
}

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'is', 'it', 'for', 'on', 'with', 'this', 'that', 'be', 'as', 'by', 'from', 'at', 'are']);

export function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const words = lower.match(/[a-z0-9_]+/g) ?? [];
  const filtered = words.filter((word) => word.length > 1 && !STOPWORDS.has(word));
  // Include code-ish symbol fragments and CJK bigrams for multilingual repos.
  const symbols = lower.match(/[a-z_$][\w$]{2,}/g) ?? [];
  const cjk = lower.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  return [...filtered, ...symbols, ...cjk.flatMap((run) => run.split(''))].slice(0, 4000);
}

/** Deterministic local embedder used for dev/mock and as a fallback when no embedder model is loaded. */
export function embedHash(text: string, dims = 256): number[] {
  const vector = new Array<number>(dims).fill(0);
  const tokens = tokenize(text);
  for (const token of tokens) {
    const h = hashString(token);
    const index = Number.parseInt(h.slice(0, 8), 16) % dims;
    const sign = Number.parseInt(h.slice(8, 12), 16) % 2 === 0 ? 1 : -1;
    vector[index] = (vector[index] ?? 0) + sign * (1 + Math.log(1 + token.length));
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

interface Posting {
  docId: string;
  tf: number;
}

export class HybridIndex {
  private docs = new Map<string, RetrievalDoc>();
  private postings = new Map<string, Posting[]>();
  private docLengths = new Map<string, number>();
  private readonly dims: number;
  private lastUpdated = nowIso();

  constructor(options: { dims?: number } = {}) {
    this.dims = options.dims ?? 256;
  }

  get size(): number {
    return this.docs.size;
  }

  upsertFile(file: RepoFile, updatedAt = nowIso()): void {
    this.removePath(file.path);
    for (const chunk of chunksForFile(file)) {
      const id = `${file.path}:${chunk.startLine}-${chunk.endLine}`;
      const content = `${chunk.path}${chunk.symbol ? ` · ${chunk.symbol}` : ''}\n${chunk.content}`;
      this.add({
        id,
        path: file.path,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        ...(chunk.symbol ? { symbol: chunk.symbol } : {}),
        content,
        kind: file.path.endsWith('.md') ? 'doc' : 'code',
        updatedAt,
        hash: hashString(content),
        vector: embedHash(content, this.dims),
      });
    }
    this.lastUpdated = updatedAt;
  }

  add(doc: Omit<RetrievalDoc, 'vector'> & { vector?: number[] }): void {
    const complete: RetrievalDoc = {
      ...doc,
      vector: doc.vector ?? embedHash(doc.content, this.dims),
    };
    this.docs.set(doc.id, complete);
    const tokens = tokenize(doc.content);
    this.docLengths.set(doc.id, tokens.length);
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    for (const [token, tf] of counts) {
      const list = this.postings.get(token) ?? [];
      list.push({ docId: doc.id, tf });
      this.postings.set(token, list);
    }
  }

  addMemory(input: { id: string; content: string; path?: string; updatedAt?: string; tags?: string[] }): void {
    const content = input.tags?.length ? `${input.content}\nTags: ${input.tags.join(', ')}` : input.content;
    this.add({
      id: `memory:${input.id}`,
      path: input.path ?? `memory/${input.id}.md`,
      startLine: 1,
      endLine: content.split('\n').length,
      content,
      kind: 'memory',
      updatedAt: input.updatedAt ?? nowIso(),
      hash: hashString(content),
    });
  }

  removePath(path: string): void {
    const ids = Array.from(this.docs.values())
      .filter((doc) => doc.path === path)
      .map((doc) => doc.id);
    for (const id of ids) this.removeDoc(id);
  }

  removeDoc(id: string): void {
    const doc = this.docs.get(id);
    if (!doc) return;
    this.docs.delete(id);
    this.docLengths.delete(id);
    for (const [token, list] of this.postings) {
      const filtered = list.filter((posting) => posting.docId !== id);
      if (filtered.length) this.postings.set(token, filtered);
      else this.postings.delete(token);
    }
  }

  query(text: string, options: RetrievalOptions = {}): RetrievalResult[] {
    const limit = options.limit ?? 10;
    const queryTokens = tokenize(text);
    if (queryTokens.length === 0 || this.docs.size === 0) return [];
    const queryVector = embedHash(text, this.dims);
    const totalDocs = this.docs.size;
    const avgLength = Array.from(this.docLengths.values()).reduce((a, b) => a + b, 0) / Math.max(1, totalDocs);
    const k1 = 1.2;
    const b = 0.75;
    const keywordScores = new Map<string, number>();
    for (const token of new Set(queryTokens)) {
      const list = this.postings.get(token);
      if (!list) continue;
      const df = list.length;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      for (const posting of list) {
        const docLength = this.docLengths.get(posting.docId) ?? 0;
        const denom = posting.tf + k1 * (1 - b + b * (docLength / Math.max(1, avgLength)));
        const score = idf * ((posting.tf * (k1 + 1)) / denom);
        keywordScores.set(posting.docId, (keywordScores.get(posting.docId) ?? 0) + score);
      }
    }

    const maxKeyword = Math.max(0, ...keywordScores.values());
    const results: RetrievalResult[] = [];
    for (const doc of this.docs.values()) {
      if (!options.includeMemory && doc.kind === 'memory') continue;
      if (options.includeMemory === false && doc.kind === 'memory') continue;
      const similarity = cosine(queryVector, doc.vector);
      const keyword = (keywordScores.get(doc.id) ?? 0) / (maxKeyword || 1);
      const reasons: string[] = [];
      if (keyword > 0.2) reasons.push('keyword match');
      if (similarity > 0.2) reasons.push('semantic similarity');
      if (options.boostPaths?.some((path) => doc.path.includes(path))) {
        reasons.push('changed path boost');
      }
      if (options.symbols?.some((symbol) => doc.symbol === symbol || doc.content.includes(symbol))) {
        reasons.push('symbol match');
      }
      const pathBoost = options.boostPaths?.some((path) => doc.path.includes(path)) ? 0.12 : 0;
      const symbolBoost = options.symbols?.some((symbol) => doc.symbol === symbol) ? 0.08 : 0;
      const recency = 0;
      const score = 0.55 * keyword + 0.45 * similarity + pathBoost + symbolBoost + recency;
      if (score <= 0.02) continue;
      results.push({
        doc,
        score: Math.round(score * 1000) / 1000,
        vectorScore: Math.round(similarity * 1000) / 1000,
        keywordScore: Math.round(keyword * 1000) / 1000,
        reasons: reasons.length ? reasons : ['weak match'],
        citation: {
          url: doc.path,
          title: `${doc.path}:${doc.startLine}-${doc.endLine}${doc.symbol ? ` (${doc.symbol})` : ''}`,
          retrievedAt: doc.updatedAt,
          path: doc.path,
          startLine: doc.startLine,
          endLine: doc.endLine,
        },
      });
    }
    return results.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  toJSON(): { docs: RetrievalDoc[]; updatedAt: string } {
    return { docs: Array.from(this.docs.values()), updatedAt: this.lastUpdated };
  }

  static fromJSON(input: { docs: RetrievalDoc[]; updatedAt?: string }, options: { dims?: number } = {}): HybridIndex {
    const index = new HybridIndex(options);
    for (const doc of input.docs) {
      const { vector: _vector, ...rest } = doc;
      index.add({ ...rest, vector: doc.vector });
    }
    return index;
  }

  stats(): { docs: number; terms: number; paths: number } {
    return {
      docs: this.docs.size,
      terms: this.postings.size,
      paths: new Set(Array.from(this.docs.values()).map((doc) => doc.path)).size,
    };
  }
}

/** Packs retrieval results within a token budget and returns citations for the UI. */
export function packRetrieval(
  results: RetrievalResult[],
  counter: TokenCounter,
  budgetTokens: number,
): { section: ContextSection; citations: RetrievalResult['citation'][]; usedTokens: number; omitted: number } {
  const used: string[] = [];
  const citations: RetrievalResult['citation'][] = [];
  let tokens = 0;
  let omitted = 0;
  for (const result of results) {
    const block = `### ${result.citation.title}\n${result.doc.content}`;
    const blockTokens = counter.count(block);
    if (tokens + blockTokens > budgetTokens) {
      omitted++;
      continue;
    }
    used.push(block);
    citations.push(result.citation);
    tokens += blockTokens;
  }
  return {
    section: {
      key: 'retrieval',
      title: 'Retrieved evidence (hybrid)',
      priority: 70,
      content: used.join('\n\n') || 'No retrieval results within budget.',
      citations: citations.map((citation) => citation.url),
    },
    citations,
    usedTokens: tokens,
    omitted,
  };
}
