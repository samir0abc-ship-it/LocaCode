import { hashString } from '../util';
import type { BlastRadius } from '../../shared/types';

export interface RepoFile {
  path: string;
  content: string;
  size?: number;
}

export type SymbolKind = 'function' | 'class' | 'interface' | 'type' | 'const' | 'enum' | 'method' | 'module';

export interface ExtractedSymbol {
  name: string;
  kind: SymbolKind;
  path: string;
  line: number;
  exported: boolean;
}

export interface FileIndex {
  path: string;
  hash: string;
  language: string;
  bytes: number;
  symbols: ExtractedSymbol[];
  imports: string[];
  isTest: boolean;
}

export interface RepoIndex {
  files: Map<string, FileIndex>;
  reverseImports: Map<string, string[]>;
  symbolsByName: Map<string, ExtractedSymbol[]>;
  tests: string[];
  fingerprint: string;
  truncated: boolean;
  languages: Record<string, number>;
}

export interface RepoLimits {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'build',
  'out',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  'coverage',
  'release',
  'target',
  'vendor',
  '.locacode',
  '.idea',
  '.vscode',
  'artifacts',
]);

const IGNORED_FILE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|.*\.min\.(?:js|css)|.*\.map|.*\.gguf|.*\.onnx|.*\.bin)$/i;

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  go: 'go',
  rs: 'rust',
  dart: 'dart',
  java: 'java',
  kt: 'kotlin',
  cs: 'csharp',
  cpp: 'cpp',
  c: 'c',
  h: 'c',
  rb: 'ruby',
  php: 'php',
  swift: 'swift',
  md: 'markdown',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
};

export function isIgnoredPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  if (IGNORED_FILE.test(normalized)) return true;
  const segments = normalized.split('/');
  return segments.some((segment) => IGNORED_DIRS.has(segment));
}

export function languageOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return LANGUAGE_BY_EXT[ext] ?? 'other';
}

export function isTestPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  return (
    /\.(test|spec)\.[jt]sx?$/i.test(normalized) ||
    /(^|\/)(tests?|__tests__)\//i.test(normalized) ||
    /_test\.(go|py|rs)$/i.test(normalized) ||
    /Test\.(java|kt|cs)$/i.test(normalized) ||
    /_test\.dart$/i.test(normalized)
  );
}

const IMPORT_PATTERNS: RegExp[] = [
  /^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm,
  /^\s*export\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/gm,
  /require\(\s*['"]([^'"]+)['"]\s*\)/g,
  /^\s*from\s+([\w.]+)\s+import\b/gm,
  /^\s*import\s+([\w.]+)\s*$/gm,
  /^\s*use\s+([\w:]+)/gm,
  /^\s*import\s+"([^"]+)"/gm,
  /^\s*#include\s+[<"]([^>"]+)[>"]/gm,
];

function extractImports(content: string): string[] {
  const imports = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content))) {
      const value = match[1]?.trim();
      if (value) imports.add(value);
    }
  }
  return Array.from(imports);
}

const SYMBOL_PATTERNS: Array<{ pattern: RegExp; kind: SymbolKind; language: string }> = [
  { pattern: /^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: 'function', language: 'ts' },
  { pattern: /^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: 'function', language: 'ts' },
  { pattern: /^\s*export\s+(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class', language: 'ts' },
  { pattern: /^\s*class\s+([A-Za-z_$][\w$]*)/, kind: 'class', language: 'ts' },
  { pattern: /^\s*export\s+interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface', language: 'ts' },
  { pattern: /^\s*interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface', language: 'ts' },
  { pattern: /^\s*export\s+type\s+([A-Za-z_$][\w$]*)/, kind: 'type', language: 'ts' },
  { pattern: /^\s*type\s+([A-Za-z_$][\w$]*)\s*=/, kind: 'type', language: 'ts' },
  { pattern: /^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/, kind: 'const', language: 'ts' },
  { pattern: /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/, kind: 'const', language: 'ts' },
  { pattern: /^\s*export\s+enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum', language: 'ts' },
  { pattern: /^\s*enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum', language: 'ts' },
  { pattern: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, kind: 'function', language: 'python' },
  { pattern: /^\s*class\s+([A-Za-z_]\w*)/, kind: 'class', language: 'python' },
  { pattern: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, kind: 'function', language: 'go' },
  { pattern: /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/, kind: 'type', language: 'go' },
  { pattern: /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, kind: 'function', language: 'rust' },
  { pattern: /^\s*(?:pub\s+)?struct\s+([A-Za-z_]\w*)/, kind: 'class', language: 'rust' },
  { pattern: /^\s*(?:pub\s+)?enum\s+([A-Za-z_]\w*)/, kind: 'enum', language: 'rust' },
  { pattern: /^\s*(?:abstract\s+)?class\s+([A-Za-z_]\w*)/, kind: 'class', language: 'dart' },
  { pattern: /^\s*(?:Future<[^>]+>|void|int|String|bool|double)\s+([A-Za-z_]\w*)\s*\(/, kind: 'function', language: 'dart' },
];

export function extractSymbols(file: RepoFile): ExtractedSymbol[] {
  const language = languageOf(file.path);
  const lines = file.content.split('\n');
  const symbols: ExtractedSymbol[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    for (const rule of SYMBOL_PATTERNS) {
      if (!languageMatches(language, rule.language)) continue;
      const match = rule.pattern.exec(line);
      if (!match?.[1]) continue;
      const name = match[1];
      if (seen.has(`${name}:${rule.kind}`)) continue;
      seen.add(`${name}:${rule.kind}`);
      symbols.push({
        name,
        kind: rule.kind,
        path: file.path,
        line: index + 1,
        exported: /^\s*export\b/.test(line) || /^\s*pub\b/.test(line),
      });
      break;
    }
  }
  return symbols;
}

function languageMatches(language: string, ruleLanguage: string): boolean {
  if (ruleLanguage === 'ts') return ['typescript', 'javascript'].includes(language);
  return language === ruleLanguage;
}

function resolveImportPath(from: string, specifier: string, paths: Set<string>): string | undefined {
  if (!specifier.startsWith('.') && !specifier.startsWith('/')) return undefined;
  const base = from.replace(/\\/g, '/').split('/').slice(0, -1).join('/');
  const segments = `${base}/${specifier}`.split('/');
  const stack: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') stack.pop();
    else stack.push(segment);
  }
  const joined = stack.join('/');
  const candidates = [joined, `${joined}.ts`, `${joined}.tsx`, `${joined}.js`, `${joined}.jsx`, `${joined}/index.ts`, `${joined}/index.tsx`, `${joined}/index.js`];
  return candidates.find((candidate) => paths.has(candidate));
}

export function analyzeRepo(files: RepoFile[], limits: RepoLimits = {}): RepoIndex {
  const maxFiles = limits.maxFiles ?? 20_000;
  const maxFileBytes = limits.maxFileBytes ?? 400_000;
  const maxTotalBytes = limits.maxTotalBytes ?? 64_000_000;
  let totalBytes = 0;
  let truncated = false;

  const index: RepoIndex = {
    files: new Map(),
    reverseImports: new Map(),
    symbolsByName: new Map(),
    tests: [],
    fingerprint: '',
    truncated: false,
    languages: {},
  };
  const paths = new Set(files.filter((file) => !isIgnoredPath(file.path)).map((file) => file.path));

  for (const file of files) {
    if (isIgnoredPath(file.path)) continue;
    if (index.files.size >= maxFiles) {
      truncated = true;
      break;
    }
    const bytes = file.size ?? new TextEncoder().encode(file.content).length;
    if (bytes > maxFileBytes) {
      truncated = true;
      continue;
    }
    totalBytes += bytes;
    if (totalBytes > maxTotalBytes) {
      truncated = true;
      break;
    }
    const language = languageOf(file.path);
    const imports = extractImports(file.content);
    const entry: FileIndex = {
      path: file.path,
      hash: hashString(file.content),
      language,
      bytes,
      symbols: extractSymbols(file),
      imports,
      isTest: isTestPath(file.path),
    };
    index.files.set(file.path, entry);
    index.languages[language] = (index.languages[language] ?? 0) + 1;
    if (entry.isTest) index.tests.push(file.path);
    for (const symbol of entry.symbols) {
      const list = index.symbolsByName.get(symbol.name) ?? [];
      list.push(symbol);
      index.symbolsByName.set(symbol.name, list);
    }
  }

  for (const [path, entry] of index.files) {
    for (const specifier of entry.imports) {
      const resolved = resolveImportPath(path, specifier, paths);
      if (!resolved) continue;
      const dependents = index.reverseImports.get(resolved) ?? [];
      if (!dependents.includes(path)) dependents.push(path);
      index.reverseImports.set(resolved, dependents);
    }
  }
  index.truncated = truncated;
  index.fingerprint = hashString(
    Array.from(index.files.values())
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((file) => `${file.path}:${file.hash}`)
      .join('|'),
  );
  return index;
}

export function incrementalUpdate(previous: RepoIndex | null, files: RepoFile[]): { index: RepoIndex; changed: string[]; removed: string[] } {
  if (!previous) {
    const index = analyzeRepo(files);
    return { index, changed: Array.from(index.files.keys()), removed: [] };
  }
  const nextPaths = new Set(files.map((file) => file.path));
  const changed = files
    .filter((file) => !isIgnoredPath(file.path) && previous.files.get(file.path)?.hash !== hashString(file.content))
    .map((file) => file.path);
  const removed = Array.from(previous.files.keys()).filter((path) => !nextPaths.has(path));
  if (changed.length === 0 && removed.length === 0) return { index: previous, changed, removed };
  return { index: analyzeRepo(files), changed, removed };
}

export function impactAnalysis(index: RepoIndex, changedPaths: string[]): BlastRadius {
  const normalized = changedPaths.map((path) => path.replace(/\\/g, '/'));
  const affected = new Set<string>(normalized);
  const queue = [...normalized];
  let depth = 0;
  while (queue.length && depth < 2) {
    const batch = queue.splice(0, queue.length);
    depth++;
    for (const path of batch) {
      for (const dependent of index.reverseImports.get(path) ?? []) {
        if (!affected.has(dependent)) {
          affected.add(dependent);
          queue.push(dependent);
        }
      }
    }
  }
  const symbols = new Set<string>();
  for (const path of normalized) {
    for (const symbol of index.files.get(path)?.symbols ?? []) symbols.add(symbol.name);
  }
  const tests = new Set<string>();
  for (const test of index.tests) {
    const entry = index.files.get(test);
    if (!entry) continue;
    const direct = entry.imports.some((specifier) => {
      const resolved = resolveImportPath(test, specifier, new Set(index.files.keys()));
      return resolved ? affected.has(resolved) : false;
    });
    const stem = test.split('/').pop()?.replace(/\.(test|spec)\.[jt]sx?$/i, '').replace(/_test\.(go|py|rs)$/i, '');
    const relatedByPath = Array.from(affected).some((path) => {
      const base = path.split('/').pop()?.split('.')[0];
      return base && stem ? base === stem || path.includes(stem) : false;
    });
    if (direct || relatedByPath) tests.add(test);
  }
  const fileCount = affected.size;
  const estimate: BlastRadius['estimate'] = fileCount <= 2 ? 'tiny' : fileCount <= 5 ? 'small' : fileCount <= 15 ? 'medium' : 'large';
  const reasons = [
    `${normalized.length} directly changed file(s)`,
    `${fileCount - normalized.length} dependent file(s) within 2 import hops`,
    `${tests.size} affected test file(s)`,
  ];
  if (index.truncated) reasons.push('Repository index was capped; blast radius may be underestimated.');
  return {
    files: Array.from(affected),
    symbols: Array.from(symbols),
    tests: Array.from(tests),
    estimate,
    reasons,
  };
}

export function chunksForFile(file: RepoFile, maxLines = 60): Array<{ path: string; startLine: number; endLine: number; symbol?: string; content: string }> {
  const lines = file.content.split('\n');
  const symbols = extractSymbols(file);
  const boundaries = new Set<number>([1]);
  for (const symbol of symbols) boundaries.add(symbol.line);
  const sorted = Array.from(boundaries).sort((a, b) => a - b);
  const chunks: Array<{ path: string; startLine: number; endLine: number; symbol?: string; content: string }> = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!;
    const next = sorted[i + 1] ?? lines.length + 1;
    for (let line = start; line < next; line += maxLines) {
      const end = Math.min(next - 1, line + maxLines - 1);
      const symbol = symbols.find((item) => item.line === start)?.name;
      chunks.push({
        path: file.path,
        startLine: line,
        endLine: end,
        ...(symbol ? { symbol } : {}),
        content: lines.slice(line - 1, end).join('\n'),
      });
    }
  }
  return chunks.length ? chunks : [{ path: file.path, startLine: 1, endLine: lines.length, content: file.content }];
}

export function extractConventions(files: RepoFile[]): string[] {
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  const conventions: string[] = [];
  if (byPath.has('package.json')) {
    try {
      const pkg = JSON.parse(byPath.get('package.json')!) as { scripts?: Record<string, string>; packageManager?: string };
      const scripts = Object.keys(pkg.scripts ?? {});
      if (scripts.length) conventions.push(`Package scripts: ${scripts.join(', ')}`);
      if (byPath.has('pnpm-lock.yaml')) conventions.push('Package manager: pnpm');
      else if (byPath.has('yarn.lock')) conventions.push('Package manager: yarn');
      else conventions.push('Package manager: npm');
    } catch {
      conventions.push('package.json could not be parsed; gates may need manual configuration.');
    }
  }
  const tsconfig = byPath.get('tsconfig.json');
  if (tsconfig) {
    conventions.push(/["']strict["']\s*:\s*true/.test(tsconfig) ? 'TypeScript strict mode is enabled.' : 'TypeScript strict mode is not confirmed.');
  }
  if (byPath.has('.eslintrc.json') || byPath.has('.eslintrc.js') || byPath.has('eslint.config.js') || byPath.has('eslint.config.mjs')) {
    conventions.push('ESLint config present.');
  }
  if (byPath.has('.prettierrc') || byPath.has('.prettierrc.json') || byPath.has('prettier.config.js')) {
    conventions.push('Prettier config present.');
  }
  const sample = files.find((file) => /\.(ts|tsx|js|jsx)$/.test(file.path) && !isTestPath(file.path))?.content ?? '';
  if (sample) {
    const semi = (sample.match(/;\s*$/gm) ?? []).length;
    const lines = (sample.match(/\S/gm) ?? []).length;
    if (lines > 20) conventions.push(semi / Math.max(1, sample.split('\n').length) > 0.3 ? 'Semicolons are used.' : 'Semicolons are mostly omitted.');
    const single = (sample.match(/'/g) ?? []).length;
    const double = (sample.match(/"/g) ?? []).length;
    if (single + double > 10) conventions.push(single >= double ? 'Single quotes dominate.' : 'Double quotes dominate.');
  }
  return conventions;
}
