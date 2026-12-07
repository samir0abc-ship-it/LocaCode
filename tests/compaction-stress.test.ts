import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ContextManager } from '../src/core/context/compaction';
import { MemoryArtifactSink, MemoryMemorySink } from '../src/core/context/artifacts';
import { FixedTokenCounter } from '../src/core/context/tokens';
import { createProjectState, renderProjectState } from '../src/core/project/projectState';
import { makeTask } from './helpers';

function manager(window = 4096) {
  const artifacts = new MemoryArtifactSink();
  const memory = new MemoryMemorySink();
  const instance = new ContextManager({
    counter: new FixedTokenCounter(0.25),
    artifacts,
    memory,
    config: { contextWindow: window, reservedOutputTokens: 200, toolSchemaTokens: 200, safetyMarginTokens: 200 },
    clock: () => '2026-12-07T00:00:00.000Z',
  });
  return { instance, artifacts, memory };
}

function input(round: number, size: number) {
  return {
    reason: `stress-${round}`,
    messages: Array.from({ length: 12 }, (_, index) => ({
      id: `r${round}-m${index}`,
      role: index % 3 === 0 ? ('tool' as const) : index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `round ${round} message ${index} ${'x'.repeat(size)}`,
      createdAt: '2026-12-07T00:00:00.000Z',
      taskId: 'task_test_1',
    })),
    task: makeTask({ status: 'active' as const }),
    projectState: createProjectState('demo'),
    approvals: [],
    lastErrors: [`Error round ${round}: boom`],
    testResults: [`vitest round ${round}: 1 failed`],
    decisions: ['Keep the public contract stable'],
    assumptions: ['Node 22 is the runtime'],
    openQuestions: ['Should the route be versioned?'],
    nextActions: ['Fix the failing test'],
    routing: 'balanced',
    safety: 'sandbox',
  };
}

describe('compaction stress', () => {
  it('survives repeated compaction rounds without overflow or lost critical state', async () => {
    const { instance } = manager();
    for (let round = 1; round <= 6; round++) {
      const result = await instance.compact(input(round, 900 + round * 300));
      expect(result.record.integrity.passed).toBe(true);
      expect(result.pack.tokenCount).toBeLessThanOrEqual(result.pack.budget);
      expect(result.pack.critical.activeTask).toBe('Add a health endpoint');
      expect(result.pack.sections.some((section) => section.key === 'project-state')).toBe(true);
      expect(instance.pressure().mustCompactBeforeCall).toBe(false);
    }
    const records = instance.getRecords();
    expect(records).toHaveLength(6);
    expect(records.every((record) => record.afterTokens <= record.beforeTokens)).toBe(true);
    const last = instance.getPack()!;
    const resumed = manager().instance.resume(last);
    expect(resumed.ok).toBe(true);
    expect(resumed.messages.length).toBeGreaterThan(0);
  });

  it('keeps a large ProjectState within budget rather than dropping it', async () => {
    const { instance } = manager(3000);
    const doc = createProjectState('demo');
    doc.completed = Array.from({ length: 120 }, (_, index) => ({
      text: `Completed item ${index} with a detailed evidence trail`,
      evidence: `gate ${index} passed`,
      auto: false,
    }));
    const rendered = renderProjectState(doc);
    expect(rendered.length).toBeGreaterThan(3000);
    const result = await instance.compact({ ...input(1, 600), projectState: doc });
    const section = result.pack.sections.find((item) => item.key === 'project-state');
    expect(section).toBeTruthy();
    expect(result.pack.tokenCount).toBeLessThanOrEqual(result.pack.budget);
  });
});

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('no-network / no-telemetry defaults', () => {
  const sourceFiles = [...walk(join(process.cwd(), 'src')), ...walk(join(process.cwd(), 'electron'))];

  it('has no analytics, telemetry or crash-reporting SDKs in the app source', () => {
    const banned = /google-analytics|googletagmanager|posthog|mixpanel|amplitude|segment\.io|sentry|bugsnag|datadog|newrelic|fullstory|hotjar/i;
    const offenders = sourceFiles.filter((file) => banned.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('only performs fetch calls in explicit network modules', () => {
    const withFetch = sourceFiles
      .filter((file) => /\bfetch\s*\(/.test(readFileSync(file, 'utf8')))
      .map((file) => file.replace(process.cwd(), '').replace(/\\/g, '/'));
    const allowed = [/\/src\/core\/research\//, /\/electron\/main\/services\/(huggingFace|downloader|engines)\.ts$/];
    const offenders = withFetch.filter((file) => !allowed.some((pattern) => pattern.test(file)));
    expect(offenders).toEqual([]);
    // The renderer must never call the network directly; everything goes through main.
    expect(withFetch.filter((file) => file.startsWith('/src/') && !file.includes('/src/core/research/'))).toEqual([]);
  });

  it('does not read API keys from settings or bundle secrets', () => {
    const settings = readFileSync(join(process.cwd(), 'electron/main/services/settings.ts'), 'utf8');
    expect(settings).not.toMatch(/apiKey\s*[:=]\s*['"]/);
    const source = sourceFiles.map((file) => readFileSync(file, 'utf8')).join('\n');
    expect(source).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
  });
});
