import { LocaError } from '../errors';
import { hashString, nowIso } from '../util';
import type { ArtifactSink } from '../context/artifacts';
import type { Citation } from '../../shared/types';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchProvider {
  name: string;
  search(query: string, limit: number): Promise<SearchResult[]>;
}

export interface PageFetcher {
  fetchText(url: string): Promise<{ status: number; contentType: string; text: string }>;
}

export interface ResearchArtifact {
  query: string;
  url: string;
  title: string;
  retrievedAt: string;
  quote: string;
  hash: string;
  artifactId?: string;
}

export interface ResearchAnswer {
  query: string;
  findings: Array<{ claim: string; citation: Citation }>;
  citations: Citation[];
  warning: string;
}

const OFFICIAL_HINTS = [
  /\.gov(\/|$)/i,
  /\.gov\.[a-z]{2}(\/|$)/i,
  /\.europa\.eu(\/|$)/i,
  /\.un\.org(\/|$)/i,
  /^https?:\/\/docs\./i,
  /^https?:\/\/developer\./i,
  /^https?:\/\/www\.w3\.org\//i,
  /^https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:blob|tree|releases)\//i,
];

const LOW_QUALITY = [/pinterest\./i, /quora\./i, /medium\.com/i, /reddit\.com/i, /facebook\./i];

function safeUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new LocaError('VALIDATION', `Invalid URL: ${url}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new LocaError('VALIDATION', 'Only http(s) URLs can be fetched.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host)
  ) {
    throw new LocaError('PERMISSION_DENIED', 'Refusing to fetch a local/private address (SSRF guard).');
  }
  return parsed;
}

export function extractTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match?.[1]?.replace(/\s+/g, ' ').trim() || 'Untitled';
}

export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function rankResults(results: SearchResult[]): SearchResult[] {
  const seen = new Set<string>();
  return results
    .filter((result) => {
      try {
        safeUrl(result.url);
      } catch {
        return false;
      }
      const key = result.url.replace(/\/$/, '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((result) => {
      let score = 0;
      if (OFFICIAL_HINTS.some((pattern) => pattern.test(result.url))) score += 10;
      if (LOW_QUALITY.some((pattern) => pattern.test(result.url))) score -= 5;
      if (/\b(v?\d+\.\d+|latest|stable)\b/i.test(`${result.title} ${result.snippet}`)) score += 2;
      if (/official|documentation|reference|api/i.test(result.title)) score += 2;
      return { result, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((item) => item.result);
}

export class ResearchService {
  private readonly cache = new Map<string, { at: number; results: SearchResult[] }>();

  constructor(
    private readonly provider: SearchProvider,
    private readonly fetcher: PageFetcher,
    private readonly artifacts?: ArtifactSink,
    private readonly clock: () => string = nowIso,
    private readonly cacheTtlMs = 24 * 60 * 60 * 1000,
  ) {}

  async search(query: string, limit = 8): Promise<SearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) throw new LocaError('VALIDATION', 'Research query is empty.');
    const key = `${this.provider.name}:${trimmed}:${limit}`;
    const cached = this.cache.get(key);
    const now = Date.now();
    if (cached && now - cached.at < this.cacheTtlMs) return cached.results;
    const results = rankResults(await this.provider.search(trimmed, limit));
    this.cache.set(key, { at: now, results });
    return results;
  }

  async read(url: string): Promise<ResearchArtifact & { citation: Citation; text: string }> {
    const parsed = safeUrl(url);
    const response = await this.fetcher.fetchText(parsed.toString());
    if (response.status >= 400) {
      throw new LocaError('NETWORK', `Fetch failed with HTTP ${response.status}: ${parsed.toString()}`);
    }
    const title = extractTitle(response.text);
    const text = stripHtml(response.text).slice(0, 120_000);
    const retrievedAt = this.clock();
    const artifactId = this.artifacts
      ? (
          await this.artifacts.put({
            kind: 'research',
            label: `${title} (${parsed.hostname})`,
            content: `URL: ${parsed.toString()}\nRetrieved: ${retrievedAt}\nTitle: ${title}\n\n${text}`,
          })
        ).id
      : undefined;
    const quote = text.slice(0, 500);
    const artifact: ResearchArtifact = {
      query: '',
      url: parsed.toString(),
      title,
      retrievedAt,
      quote,
      hash: hashString(text),
      ...(artifactId ? { artifactId } : {}),
    };
    return {
      ...artifact,
      text,
      citation: {
        url: parsed.toString(),
        title,
        retrievedAt,
        quote,
        hash: artifact.hash,
      },
    };
  }

  /**
   * Builds findings that are each tied to fetched text. If no page can be quoted, it fails instead
   * of fabricating an answer. The caller must show citations alongside every claim.
   */
  async answer(query: string, urls: string[]): Promise<ResearchAnswer> {
    if (urls.length === 0) {
      throw new LocaError('NOT_FOUND', 'Cannot answer without sources. Run a search or provide a URL.');
    }
    const terms = query.toLowerCase().split(/\s+/).filter((term) => term.length > 3);
    const findings: Array<{ claim: string; citation: Citation }> = [];
    const citations: Citation[] = [];
    for (const url of urls.slice(0, 5)) {
      try {
        const page = await this.read(url);
        citations.push(page.citation);
        const sentences = page.text.split(/(?<=[.!?])\s+/);
        const relevant = sentences.filter((sentence) => terms.some((term) => sentence.toLowerCase().includes(term))).slice(0, 2);
        for (const sentence of relevant.length ? relevant : sentences.slice(0, 1)) {
          if (sentence.length > 30) {
            findings.push({ claim: sentence.trim().slice(0, 400), citation: page.citation });
          }
        }
      } catch {
        // A failed source never becomes a citation.
      }
    }
    if (findings.length === 0) {
      throw new LocaError('NOT_FOUND', 'No quotable evidence was found. Refusing to answer without citations.');
    }
    return {
      query,
      findings,
      citations: Array.from(new Map(citations.map((citation) => [citation.url, citation])).values()),
      warning: 'Research summaries are limited to quoted source text. Verify version-specific details against the pinned official docs before acting.',
    };
  }
}

/** Keyless DuckDuckGo HTML search. Optional; SearXNG can be substituted. */
export class DuckDuckGoProvider implements SearchProvider {
  readonly name = 'duckduckgo';
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async search(query: string, limit: number): Promise<SearchResult[]> {
    const response = await this.fetchImpl(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: { 'user-agent': 'LocaCode/0.1 (+local research; no telemetry)' },
    });
    if (!response.ok) {
      throw new LocaError('NETWORK', `Search failed with HTTP ${response.status}. Try SearXNG or check connectivity.`);
    }
    const html = await response.text();
    const results: SearchResult[] = [];
    const regex = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) && results.length < limit) {
      const rawUrl = match[1]!.replace(/&amp;/g, '&');
      const url = rawUrl.startsWith('//duckduckgo.com/l/?uddg=')
        ? decodeURIComponent(rawUrl.split('uddg=')[1]?.split('&')[0] ?? rawUrl)
        : rawUrl;
      results.push({
        url,
        title: stripHtml(match[2]!),
        snippet: stripHtml(match[3]!),
      });
    }
    return results;
  }
}
