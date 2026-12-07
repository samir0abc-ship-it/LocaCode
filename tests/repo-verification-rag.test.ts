import { describe, expect, it } from 'vitest';
import { analyzeRepo, chunksForFile, extractConventions, extractSymbols, impactAnalysis, incrementalUpdate, isIgnoredPath, type RepoFile } from '../src/core/repo/index';
import { detectStack, impactedTestGate } from '../src/core/verification/stack';
import { GateRunner, boundedRepair, type CommandExecutor } from '../src/core/verification/gates';
import { HybridIndex, embedHash, packRetrieval } from '../src/core/rag/hybrid';
import { FixedTokenCounter } from '../src/core/context/tokens';

const files: RepoFile[] = [
  {
    path: 'src/server.ts',
    content: [
      'import { handler } from "./handler";',
      'export function createServer() {',
      '  return handler();',
      '}',
      'export interface ServerOptions { port: number }',
    ].join('\n'),
  },
  {
    path: 'src/handler.ts',
    content: 'export function handler() {\n  return "ok";\n}\n',
  },
  {
    path: 'tests/server.test.ts',
    content: 'import { createServer } from "../src/server";\ntest("health", () => createServer());\n',
  },
  {
    path: 'package.json',
    content: JSON.stringify({ scripts: { lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'vitest run', build: 'vite build' } }),
  },
  { path: 'node_modules/pkg/index.js', content: 'module.exports = 1;' },
  { path: 'tsconfig.json', content: '{"compilerOptions":{"strict":true}}' },
  { path: 'eslint.config.js', content: 'export default [];' },
];

describe('repo intelligence', () => {
  it('ignores vendor/build directories and extracts symbols/imports', () => {
    expect(isIgnoredPath('node_modules/pkg/index.js')).toBe(true);
    expect(isIgnoredPath('src/server.ts')).toBe(false);
    const symbols = extractSymbols(files[0]!);
    expect(symbols.map((symbol) => symbol.name)).toEqual(expect.arrayContaining(['createServer', 'ServerOptions']));
    const index = analyzeRepo(files);
    expect(index.files.has('node_modules/pkg/index.js')).toBe(false);
    expect(index.reverseImports.get('src/handler.ts')).toContain('src/server.ts');
    expect(index.tests).toEqual(['tests/server.test.ts']);
    expect(index.fingerprint).toHaveLength(16);
  });

  it('computes blast radius including dependents and impacted tests', () => {
    const index = analyzeRepo(files);
    const blast = impactAnalysis(index, ['src/handler.ts']);
    expect(blast.files).toEqual(expect.arrayContaining(['src/handler.ts', 'src/server.ts']));
    expect(blast.tests).toContain('tests/server.test.ts');
    expect(blast.estimate).toBe('small');
    expect(blast.reasons.join(' ')).toMatch(/dependent/);
  });

  it('reindexes only changed files and detects removal', () => {
    const first = analyzeRepo(files);
    const unchanged = incrementalUpdate(first, files);
    expect(unchanged.index).toBe(first);
    const changed = incrementalUpdate(first, [...files.filter((file) => file.path !== 'src/handler.ts'), { path: 'src/server.ts', content: 'export const x = 1;' }]);
    expect(changed.changed).toContain('src/server.ts');
    expect(changed.removed).toContain('src/handler.ts');
  });

  it('chunks large files with paths and line ranges', () => {
    const big: RepoFile = {
      path: 'src/big.ts',
      content: Array.from({ length: 150 }, (_, index) => `export const value${index} = ${index};`).join('\n'),
    };
    const chunks = chunksForFile(big, 40);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.path).toBe('src/big.ts');
    expect(chunks[0]?.startLine).toBe(1);
  });

  it('extracts conventions from configs and code style', () => {
    const conventions = extractConventions(files);
    expect(conventions.join(' ')).toMatch(/Package scripts/);
    expect(conventions.join(' ')).toMatch(/strict mode/);
    expect(conventions.join(' ')).toMatch(/ESLint/);
  });
});

describe('verification stack detection', () => {
  it('detects Node/TypeScript gates from scripts', () => {
    const stack = detectStack(files);
    expect(stack.name).toBe('node');
    expect(stack.gates.map((gate) => gate.kind)).toEqual(['lint', 'typecheck', 'test', 'build']);
  });

  it('detects Python, Rust, Go and Flutter', () => {
    expect(detectStack([{ path: 'pyproject.toml', content: '' }]).name).toBe('python');
    expect(detectStack([{ path: 'Cargo.toml', content: '' }]).name).toBe('rust');
    expect(detectStack([{ path: 'go.mod', content: 'module x' }]).name).toBe('go');
    expect(detectStack([{ path: 'pubspec.yaml', content: '' }]).name).toBe('flutter');
  });

  it('builds impacted test commands per stack', () => {
    const stack = detectStack(files);
    expect(impactedTestGate(stack, ['tests/a.test.ts'])?.command).toContain('vitest run');
    expect(impactedTestGate(stack, [])).toBeUndefined();
  });
});

describe('gate runner and bounded repair', () => {
  function executor(results: Record<string, { code: number; out?: string }>): CommandExecutor {
    return {
      async run(command) {
        const result = results[command] ?? { code: 0 };
        return {
          command,
          exitCode: result.code,
          stdout: result.out ?? 'ok',
          stderr: result.code ? result.out ?? 'failed' : '',
          durationMs: 1,
          timedOut: false,
        };
      },
    };
  }

  it('runs impacted tests first and stops at the first failure', async () => {
    const stack = detectStack(files);
    const seen: string[] = [];
    const runner = new GateRunner(
      {
        async run(command) {
          seen.push(command);
          return { command, exitCode: command.includes('vitest') ? 1 : 0, stdout: '', stderr: 'test failed', durationMs: 1, timedOut: false };
        },
      },
      { cwd: '.' },
    );
    const summary = await runner.run(stack, ['tests/server.test.ts']);
    expect(summary.ok).toBe(false);
    expect(seen[0]).toContain('vitest run');
    expect(seen).toHaveLength(1);
    expect(summary.firstFailure?.errorSignature).toMatch(/test failed/);
  });

  it('passes when all gates pass', async () => {
    const stack = detectStack(files);
    const summary = await new GateRunner(executor({}), { cwd: '.' }).run(stack, []);
    expect(summary.ok).toBe(true);
    expect(summary.results).toHaveLength(4);
  });

  it('repairs within bounds and escalates after exhaustion', async () => {
    let attempt = 0;
    const success = await boundedRepair({
      verify: async () => ({ passed: attempt >= 2, errors: attempt >= 2 ? [] : ['type error'] }),
      repair: async () => {
        attempt++;
        return true;
      },
      maxAttempts: 3,
    });
    expect(success.status).toBe('passed');
    expect(success.attempts).toBe(3);

    let calls = 0;
    const escalated = await boundedRepair({
      verify: async () => ({ passed: false, errors: ['still broken'] }),
      repair: async () => {
        calls++;
        return true;
      },
      maxAttempts: 2,
    });
    expect(escalated.status).toBe('escalated');
    expect(calls).toBe(2);
    expect(escalated.errors).toEqual(['still broken']);
  });
});

describe('hybrid retrieval', () => {
  const codeFiles: RepoFile[] = [
    { path: 'src/auth.ts', content: 'export function authenticate(token: string) {\n  // validates the bearer token\n  return token.length > 0;\n}\n' },
    { path: 'src/billing.ts', content: 'export function chargeCustomer(amount: number) {\n  return amount * 100;\n}\n' },
    { path: 'docs/auth.md', content: '# Authentication\n\nUse the bearer token in the Authorization header.\n' },
  ];

  it('retrieves with citations, paths and line ranges', () => {
    const index = new HybridIndex();
    for (const file of codeFiles) index.upsertFile(file);
    const results = index.query('bearer token authentication', { limit: 3 });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.citation.path).toContain('auth');
    expect(results[0]?.citation.startLine).toBeGreaterThanOrEqual(1);
    expect(results[0]?.citation.endLine).toBeGreaterThanOrEqual(results[0]?.citation.startLine ?? 0);
    expect(results[0]?.reasons.length).toBeGreaterThan(0);
  });

  it('boosts changed paths and symbols', () => {
    const index = new HybridIndex();
    for (const file of codeFiles) index.upsertFile(file);
    const results = index.query('function', { limit: 5, boostPaths: ['billing.ts'], symbols: ['chargeCustomer'] });
    expect(results[0]?.doc.path).toBe('src/billing.ts');
    expect(results[0]?.reasons).toContain('changed path boost');
  });

  it('includes memory only when requested', () => {
    const index = new HybridIndex();
    for (const file of codeFiles) index.upsertFile(file);
    index.addMemory({ id: 'mem1', content: 'Decision: bearer token auth uses middleware', tags: ['auth'] });
    expect(index.query('bearer middleware').some((result) => result.doc.kind === 'memory')).toBe(false);
    expect(index.query('bearer middleware', { includeMemory: true }).some((result) => result.doc.kind === 'memory')).toBe(true);
  });

  it('packs retrieval under a token budget and reports omissions', () => {
    const index = new HybridIndex();
    for (const file of codeFiles) index.upsertFile(file);
    const results = index.query('bearer token', { limit: 10 });
    const packed = packRetrieval(results, new FixedTokenCounter(0.25), 60);
    expect(packed.usedTokens).toBeLessThanOrEqual(60);
    expect(packed.citations.length).toBeGreaterThan(0);
    expect(packed.omitted).toBeGreaterThan(0);
  });

  it('serializes and restores the index', () => {
    const index = new HybridIndex();
    for (const file of codeFiles) index.upsertFile(file);
    const restored = HybridIndex.fromJSON(index.toJSON());
    expect(restored.size).toBe(index.size);
    expect(restored.query('billing')[0]?.doc.path).toBe('src/billing.ts');
  });

  it('produces deterministic embeddings', () => {
    const a = embedHash('same text');
    const b = embedHash('same text');
    expect(a).toEqual(b);
    expect(a).toHaveLength(256);
  });
});
