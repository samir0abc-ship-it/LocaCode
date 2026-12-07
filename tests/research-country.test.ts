import { describe, expect, it } from 'vitest';
import { ResearchService, rankResults, type PageFetcher, type SearchProvider } from '../src/core/research/research';
import { loadCountryRules, parseCountryRule, validateCountryRule } from '../src/core/research/country';
import { MemoryArtifactSink } from '../src/core/context/artifacts';

const search: SearchProvider = {
  name: 'fake',
  async search() {
    return [
      { title: 'Random blog', url: 'https://reddit.com/r/x', snippet: 'v1.2 info' },
      { title: 'Official docs', url: 'https://docs.example.com/api', snippet: 'API reference v2.0' },
      { title: 'Duplicate', url: 'https://docs.example.com/api/', snippet: 'dup' },
      { title: 'Spec', url: 'https://example.gov/spec', snippet: 'official' },
    ];
  },
};

const fetcher = (pages: Record<string, string>): PageFetcher => ({
  async fetchText(url) {
    const text = pages[url];
    if (text === undefined) return { status: 404, contentType: 'text/html', text: '' };
    return { status: 200, contentType: 'text/html', text };
  },
});

describe('research with citations', () => {
  it('ranks official docs first, dedupes and drops private URLs', () => {
    const ranked = rankResults([
      { title: 'blog', url: 'https://reddit.com/x', snippet: '' },
      { title: 'docs', url: 'https://docs.example.com/x', snippet: 'version 2.0' },
      { title: 'docs duplicate', url: 'https://docs.example.com/x/', snippet: '' },
      { title: 'local', url: 'http://127.0.0.1/admin', snippet: '' },
      { title: 'gov', url: 'https://example.gov/spec', snippet: 'official' },
    ]);
    expect(ranked[0]?.url).toBe('https://docs.example.com/x');
    expect(ranked.map((item) => item.url)).toContain('https://example.gov/spec');
    expect(ranked.filter((item) => item.url.includes('docs.example.com'))).toHaveLength(1);
    expect(ranked.some((item) => item.url.includes('127.0.0.1'))).toBe(false);
  });

  it('caches search results', async () => {
    let calls = 0;
    const provider: SearchProvider = {
      name: 'count',
      async search() {
        calls++;
        return [{ title: 'doc', url: 'https://example.com/doc', snippet: '' }];
      },
    };
    const service = new ResearchService(provider, fetcher({}), new MemoryArtifactSink());
    await service.search('query');
    await service.search('query');
    expect(calls).toBe(1);
  });

  it('fetches pages, stores an artifact and builds a citation', async () => {
    const artifacts = new MemoryArtifactSink();
    const service = new ResearchService(search, fetcher({ 'https://docs.example.com/api': '<html><title>API Docs</title><body>Token authentication uses the Authorization header. Version 2.0 adds rotation.</body></html>' }), artifacts);
    const page = await service.read('https://docs.example.com/api');
    expect(page.citation.title).toBe('API Docs');
    expect(page.citation.retrievedAt).toBeTruthy();
    expect(page.citation.hash).toHaveLength(16);
    expect(artifacts.artifacts.size).toBe(1);
  });

  it('refuses private addresses (SSRF guard)', async () => {
    const service = new ResearchService(search, fetcher({}));
    await expect(service.read('http://192.168.1.1/admin')).rejects.toThrow(/SSRF|local\/private/);
    await expect(service.read('file:///etc/passwd')).rejects.toThrow(/http/);
  });

  it('answers only with quoted evidence and fails without sources', async () => {
    const service = new ResearchService(
      search,
      fetcher({
        'https://docs.example.com/api': '<title>API</title><p>Bearer token authentication is required for every request.</p><p>Rotate tokens every 30 days.</p>',
      }),
    );
    const answer = await service.answer('bearer token authentication', ['https://docs.example.com/api']);
    expect(answer.findings.length).toBeGreaterThan(0);
    expect(answer.findings[0]?.citation.url).toContain('docs.example.com');
    expect(answer.citations.length).toBeGreaterThan(0);
    await expect(service.answer('anything', [])).rejects.toThrow(/without sources/);
    await expect(service.answer('anything', ['https://missing.example.com'])).rejects.toThrow(/No quotable evidence/);
  });
});

describe('country rules', () => {
  const good = [
    '---',
    'country: ir',
    'last_verified: 2026-12-07',
    'source: https://ofac.treasury.gov/',
    'source_2: https://www.consilium.europa.eu/en/policies/sanctions/iran/',
    '---',
    '# Iran',
    '',
    'Not legal advice. Consult qualified counsel.',
    '',
    '## Summary',
    '',
    'Sanctions and export controls vary by provider and jurisdiction.',
    '',
    '## Constraints',
    '',
    '- Verify provider terms and applicable sanctions before downloading models.',
    '',
    '## Recommended Approach',
    '',
    '- Prefer offline/local assets and documented mirrors where lawful.',
    '',
    '## Risk',
    '',
    'Account or network restrictions may apply.',
    '',
  ].join('\n');

  it('requires last_verified and source', () => {
    const invalid = validateCountryRule('---\ncountry: ir\n---\n# Iran\n');
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.join(' ')).toMatch(/last_verified/);
    expect(invalid.errors.join(' ')).toMatch(/source/);
  });

  it('rejects future verification dates', () => {
    const result = validateCountryRule(good.replace('2026-12-07', '2999-01-01'));
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toMatch(/future/);
  });

  it('parses sections and warns when not-legal-advice is absent', () => {
    const rules = parseCountryRule(good, 'knowledge/country/ir/iran.md');
    expect(rules.code).toBe('ir');
    expect(rules.constraints.length).toBe(1);
    expect(rules.recommendedApproach.length).toBe(1);
    expect(rules.notLegalAdvice).toBe(true);
    const warned = validateCountryRule(good.replace(/not legal advice/gi, 'guidance'));
    expect(warned.warnings.join(' ')).toMatch(/not legal advice/);
  });

  it('loads only valid, citable country files', () => {
    const loaded = loadCountryRules({
      'knowledge/country/ir/iran.md': good,
      'knowledge/country/us/bad.md': '---\ncountry: us\n---\n# US',
      'knowledge/country/_template.md': good,
    });
    expect(loaded.rules).toHaveLength(1);
    expect(loaded.invalid).toHaveLength(1);
  });
});
