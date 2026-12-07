import { LocaError } from '../errors';

export interface CountryRuleSet {
  code: string;
  title: string;
  lastVerified: string;
  sources: string[];
  summary: string;
  constraints: string[];
  recommendedApproach: string[];
  risk: string;
  notLegalAdvice: boolean;
  path: string;
}

export interface CountryValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

function frontmatter(content: string): { data: Record<string, string>; body: string } {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') return { data: {}, body: content };
  const data: Record<string, string> = {};
  let index = 1;
  for (; index < lines.length; index++) {
    const line = lines[index]!;
    if (line.trim() === '---') {
      index++;
      break;
    }
    const match = /^([\w.-]+):\s*(.*)$/.exec(line);
    if (match) data[match[1]!] = match[2]!.trim().replace(/^["']|["']$/g, '');
  }
  return { data, body: lines.slice(index).join('\n') };
}

function sections(body: string): Map<string, string> {
  const map = new Map<string, string>();
  let current = 'intro';
  const buffer: string[] = [];
  const flush = () => {
    if (buffer.length) map.set(current, buffer.join('\n').trim());
    buffer.length = 0;
  };
  for (const line of body.split('\n')) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flush();
      current = heading[1]!.toLowerCase();
    } else {
      buffer.push(line);
    }
  }
  flush();
  return map;
}

function list(value?: string): string[] {
  if (!value) return [];
  return value
    .split('\n')
    .map((line) => line.replace(/^\s*[-*]\s*/, '').trim())
    .filter(Boolean);
}

export function validateCountryRule(content: string, _path = 'knowledge/country/xx/file.md'): CountryValidation {
  const { data } = frontmatter(content);
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!data.last_verified) errors.push('Missing last_verified (ISO date) in frontmatter.');
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(data.last_verified) || Number.isNaN(Date.parse(data.last_verified))) {
    errors.push('last_verified must be an ISO date (YYYY-MM-DD).');
  } else if (Date.parse(data.last_verified) > Date.now()) {
    errors.push('last_verified is in the future.');
  }
  const sources = [data.source, data.source_2, data.source_3, data.source_4].filter(Boolean) as string[];
  if (sources.length === 0) errors.push('Missing source URL(s) in frontmatter.');
  for (const source of sources) {
    if (!/^https?:\/\//i.test(source)) errors.push(`Source is not an http(s) URL: ${source}`);
  }
  if (!data.country) warnings.push('No country code declared.');
  if (!/not legal advice/i.test(content)) warnings.push('File should state that it is not legal advice.');
  return { ok: errors.length === 0, errors, warnings };
}

export function parseCountryRule(content: string, path: string): CountryRuleSet {
  const { data, body } = frontmatter(content);
  const parts = sections(body);
  const sources = [data.source, data.source_2, data.source_3, data.source_4].filter(Boolean) as string[];
  const title = data.title || path.split('/').pop()?.replace(/\.md$/, '') || 'Country rules';
  const code = (data.country || path.split('/').slice(-2, -1)[0] || 'xx').toLowerCase();
  return {
    code,
    title,
    lastVerified: data.last_verified ?? '',
    sources,
    summary: parts.get('summary') ?? parts.get('intro') ?? '',
    constraints: list(parts.get('constraints')),
    recommendedApproach: list(parts.get('recommended approach')),
    risk: parts.get('risk') ?? '',
    notLegalAdvice: /not legal advice/i.test(content),
    path,
  };
}

export function loadCountryRules(files: Record<string, string>): {
  rules: CountryRuleSet[];
  invalid: Array<{ path: string; errors: string[] }>;
} {
  const rules: CountryRuleSet[] = [];
  const invalid: Array<{ path: string; errors: string[] }> = [];
  for (const [path, content] of Object.entries(files)) {
    if (!/^knowledge\/country\/[^/]+\/[^/]+\.md$/.test(path.replace(/\\/g, '/'))) continue;
    if (path.endsWith('_template.md')) continue;
    const validation = validateCountryRule(content, path);
    if (!validation.ok) {
      invalid.push({ path, errors: validation.errors });
      continue;
    }
    rules.push(parseCountryRule(content, path));
  }
  return { rules, invalid };
}

export function getCountryRule(files: Record<string, string>, code: string): CountryRuleSet {
  const normalized = code.toLowerCase();
  const matching = Object.entries(files).filter(([path]) => path.replace(/\\/g, '/').includes(`/country/${normalized}/`));
  if (matching.length === 0) {
    throw new LocaError('NOT_FOUND', `No country rule file for "${normalized}". Add one with last_verified and source.`);
  }
  const [path, content] = matching[0]!;
  const validation = validateCountryRule(content, path);
  if (!validation.ok) {
    throw new LocaError('VALIDATION', `Country rule file is not citable: ${validation.errors.join(' ')}`);
  }
  return parseCountryRule(content, path);
}
