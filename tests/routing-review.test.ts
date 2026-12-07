import { describe, expect, it } from 'vitest';
import { ModelRouter } from '../src/core/orchestrator/router';
import { ReviewService, assertFreshReviewPrompt, buildFreshReviewPrompt, scanDiff } from '../src/core/orchestrator/review';
import type { ModelCatalogEntry } from '../src/shared/types';
import { makeTask } from './helpers';

function entry(overrides: Partial<ModelCatalogEntry>): ModelCatalogEntry {
  return {
    id: 'm',
    displayName: 'M',
    family: 'test',
    source: { type: 'local', path: '/m.gguf' },
    engine: 'embedded',
    tier: 'small',
    roles: ['coder'],
    quant: 'Q4_K_M',
    parameterCountB: 4,
    contextWindow: 8192,
    minRamGb: 8,
    minVramGb: 0,
    sizeBytes: 2_500_000_000,
    offloadProfile: { gpuLayers: 0, kvCacheType: 'q8_0', moeExpertOffload: false, mmap: true, mlock: false, flashAttention: false, batchSize: 256, threads: 4 },
    installed: true,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

const big = entry({ id: 'big', tier: 'big', roles: ['planner', 'coder', 'reviewer', 'tester'] });
const small = entry({ id: 'small', tier: 'small', roles: ['research', 'compactor', 'router', 'summarizer', 'coder'] });
const embedder = entry({ id: 'embed', tier: 'embedder', roles: ['embeddings'], parameterCountB: 0.03 });
const nano = entry({ id: 'nano', tier: 'nano', roles: ['router', 'summarizer'], parameterCountB: 0.5 });

describe('model router', () => {
  it('routes BIG roles to BIG and research to SMALL', () => {
    const router = new ModelRouter([big, small, embedder]);
    expect(router.route('planner', 'balanced').modelId).toBe('big');
    expect(router.route('coder', 'deep').modelId).toBe('big');
    expect(router.route('reviewer', 'balanced').modelId).toBe('big');
    expect(router.route('research', 'balanced').modelId).toBe('small');
    expect(router.route('compactor', 'balanced').modelId).toBe('small');
  });

  it('routes embeddings only to the CPU embedder', () => {
    const router = new ModelRouter([big, small, embedder]);
    const decision = router.route('embeddings', 'deep');
    expect(decision.modelId).toBe('embed');
    expect(decision.tier).toBe('embedder');
    expect(decision.degraded).toBe(false);
  });

  it('degrades explicitly when BIG is missing and flags deep mode', () => {
    const router = new ModelRouter([small, embedder]);
    const decision = router.route('planner', 'deep');
    expect(decision.modelId).toBe('small');
    expect(decision.degraded).toBe(true);
    expect(decision.warnings.join(' ')).toMatch(/degraded|BIG is unavailable|requires BIG/i);
    expect(decision.freshReviewContext).toBe(true);
  });

  it('degrades a missing role explicitly and never silently', () => {
    const router = new ModelRouter([small]);
    const decision = router.route('reviewer', 'balanced');
    expect(decision.modelId).toBe('small');
    expect(decision.degraded).toBe(true);
    expect(decision.warnings.join(' ')).toMatch(/degraded/i);
    const empty = new ModelRouter([]).route('reviewer', 'balanced');
    expect(empty.modelId).toBeUndefined();
    expect(empty.warnings.join(' ')).toMatch(/No installed model/);
  });

  it('prefers SMALL in fast mode for light work while keeping review fresh', () => {
    const router = new ModelRouter([big, small]);
    expect(router.route('coder', 'fast').modelId).toBe('small');
    expect(router.route('reviewer', 'fast').freshReviewContext).toBe(true);
  });

  it('escalates SMALL to BIG, then to a human', () => {
    const router = new ModelRouter([big, small]);
    expect(router.escalate('coder', 1).modelId).toBe('big');
    const human = router.escalate('coder', 3);
    expect(human.warnings.join(' ')).toMatch(/human/);
  });

  it('enforces plan and fresh-context guards', () => {
    const router = new ModelRouter([big, small]);
    const decision = router.route('reviewer', 'deep');
    expect(() => router.assertDecision(decision, { hasPlan: false, freshContext: true })).toThrow(/plan/);
    expect(() => router.assertDecision(decision, { hasPlan: true, freshContext: false })).toThrow(/fresh context/);
    expect(() => router.assertDecision(decision, { hasPlan: true, freshContext: true })).not.toThrow();
  });

  it('reports role coverage including NANO light roles', () => {
    const router = new ModelRouter([nano]);
    expect(router.isRoleCovered('router')).toBe(true);
    expect(router.isRoleCovered('coder')).toBe(false);
  });
});

describe('fresh-context reviewer', () => {
  const task = makeTask({ files: ['src/server.ts'], acceptanceCriteria: ['GET /health returns 200'] });

  it('passes a clean, tested diff', async () => {
    const service = new ReviewService();
    const verdict = await service.review({
      task,
      changedFiles: ['src/server.ts'],
      diff: '+app.get("/health", (req, res) => res.status(200).json({ ok: true }));',
      testSummary: ['vitest: 5 passed'],
      mode: 'balanced',
    });
    expect(verdict.passed).toBe(true);
    expect(verdict.freshContext).toBe(true);
    expect(verdict.checks.find((check) => check.id === 'tests')?.status).toBe('pass');
  });

  it('fails when tests are red', async () => {
    const service = new ReviewService();
    const verdict = await service.review({
      task,
      changedFiles: ['src/server.ts'],
      diff: '+const x = 1;',
      testSummary: ['vitest: 1 failed'],
      mode: 'balanced',
    });
    expect(verdict.passed).toBe(false);
  });

  it('catches a seeded eval injection bug', () => {
    const findings = scanDiff('+const result = eval(req.body.code);');
    expect(findings.some((finding) => finding.severity === 'critical' && /eval/.test(finding.message))).toBe(true);
  });

  it('catches secrets and placeholders', async () => {
    const service = new ReviewService();
    const verdict = await service.review({
      task,
      changedFiles: ['src/server.ts'],
      diff: '+const token = "sk-abcdefghijklmnopqrstuvwx";\n+// TODO: implement auth',
      testSummary: ['vitest: 2 passed'],
      mode: 'balanced',
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.findings.some((finding) => /secret/i.test(finding.message))).toBe(true);
    expect(verdict.findings.some((finding) => /TODO/.test(finding.message))).toBe(true);
  });

  it('does not leak conversation history into the reviewer prompt', () => {
    const prompt = buildFreshReviewPrompt({
      task,
      changedFiles: ['src/server.ts'],
      diff: '+const ok = true;',
      testSummary: ['vitest: pass'],
      mode: 'deep',
    });
    expect(prompt).toContain('fresh-context senior reviewer');
    assertFreshReviewPrompt(prompt, ['secret conversation', 'user said', 'assistant thought']);
    expect(() => assertFreshReviewPrompt(`${prompt}\nsecret conversation`, ['secret conversation'])).toThrow();
  });

  it('includes advisory model output without trusting it over gates', async () => {
    const service = new ReviewService({ review: async () => 'Model says: looks fine' });
    const verdict = await service.review({
      task,
      changedFiles: ['src/server.ts'],
      diff: '+const x = 1;',
      testSummary: ['vitest: 1 failed'],
      mode: 'balanced',
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.advisory).toMatch(/looks fine/);
  });

  it('flags missing acceptance criteria and empty diffs', async () => {
    const service = new ReviewService();
    const verdict = await service.review({
      task: { ...task, acceptanceCriteria: [] },
      changedFiles: [],
      diff: '',
      testSummary: [],
      mode: 'balanced',
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.checks.find((check) => check.id === 'acceptance')?.status).toBe('fail');
    expect(verdict.checks.find((check) => check.id === 'diff')?.status).toBe('fail');
  });
});
