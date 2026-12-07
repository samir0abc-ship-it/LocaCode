import { describe, expect, it } from 'vitest';
import { buildGuidancePrompt, buildResumeBrief } from '../src/core/project/guidance';
import { ProjectLedger } from '../src/core/orchestrator/ledger';
import type { TransitionContext } from '../src/core/orchestrator/stateMachine';
import type { OrchestratorEventType } from '../src/shared/types';
import { createProjectState, syncFromTask } from '../src/core/project/projectState';
import { ContextGuard } from '../src/core/context/autocompact';
import { ContextManager } from '../src/core/context/compaction';
import { MemoryArtifactSink, MemoryMemorySink } from '../src/core/context/artifacts';
import { FixedTokenCounter } from '../src/core/context/tokens';
import { isLocaError } from '../src/core/errors';
import { makeTask } from './helpers';

function doc() {
  return syncFromTask(createProjectState('demo', { updatedAt: '2026-12-07T00:00:00.000Z' }), makeTask(), {
    allPassed: false,
    lines: ['vitest: not run'],
  });
}

function ledger() {
  const task = makeTask();
  return new ProjectLedger({
    task,
    doc: doc(),
    clock: () => '2026-12-07T00:00:00.000Z',
  });
}

describe('guidance prompt', () => {
  it('is grounded on ProjectState and the evidence ledger', () => {
    const prompt = buildGuidancePrompt({
      projectState: doc(),
      task: makeTask(),
      mode: 'deep',
      modelId: 'qwen3-4b',
      skills: ['release-checklist'],
    });
    expect(prompt).toContain('Verified project state');
    expect(prompt).toContain('Add a health endpoint');
    expect(prompt).toContain('GET /health returns 200');
    expect(prompt).toContain('Evidence ledger');
    expect(prompt).toContain('[verified] createServer is defined in src/server.ts');
    expect(prompt).toContain('Definition of done');
    expect(prompt).toContain('release-checklist');
    expect(prompt).toContain('deep');
  });

  it('labels missing state instead of inventing it and respects the budget', () => {
    const prompt = buildGuidancePrompt({ maxChars: 1500 });
    expect(prompt).toContain('No ProjectState.md is available');
    expect(prompt.length).toBeLessThanOrEqual(1500);
    expect(buildGuidancePrompt({ maxChars: 400 })).toContain('guidance truncated');
  });

  it('includes a country rule and its not-legal-advice note', () => {
    const prompt = buildGuidancePrompt({
      countryRule: {
        title: 'Iran',
        lastVerified: '2026-12-07',
        sources: ['https://example.gov/iran'],
        summary: 'Offline-first constraints.',
        constraints: ['No circumvention advice.'],
        notLegalAdvice: true,
      },
    });
    expect(prompt).toContain('Country rules: Iran');
    expect(prompt).toContain('not legal advice');
    expect(prompt).toContain('No circumvention advice.');
  });

  it('builds a resume brief from verified state', () => {
    const brief = buildResumeBrief(doc(), makeTask());
    expect(brief).toContain('ProjectState revision');
    expect(brief).toContain('Add a health endpoint');
  });
});

describe('project ledger hooks', () => {
  it('refuses verification/review without a recorded green gate', () => {
    const instance = ledger();
    instance.transition('START');
    instance.transition('RESEARCH_DONE');
    instance.transition('PLAN_READY', { planReady: true });
    instance.transition('APPROVED', { planReady: true });
    instance.transition('IMPLEMENT_DONE');
    expect(() => instance.transition('VERIFY_PASS')).toThrow(/no passing gate result/);
    instance.recordGate({ ok: false, lines: ['FAIL vitest'] });
    expect(() => instance.transition('VERIFY_PASS')).toThrow(/no passing gate result/);
  });

  it('records every transition and gate, and marks done only with green gates', () => {
    const instance = ledger();
    const sequence: Array<[OrchestratorEventType, TransitionContext?]> = [
      ['START'],
      ['RESEARCH_DONE'],
      ['PLAN_READY', { planReady: true }],
      ['APPROVED', { planReady: true }],
      ['IMPLEMENT_DONE'],
    ];
    for (const [event, context] of sequence) instance.transition(event, context ?? {});

    const failed = instance.recordGate({ ok: false, lines: ['FAIL npm test'] });
    expect(failed.task.status).toBe('active');
    expect(failed.doc.blocked.join(' ')).toMatch(/FAIL npm test/);
    expect(failed.doc.completed).toHaveLength(0);

    const passed = instance.recordGate({ ok: true, lines: ['PASS lint', 'PASS test'], commands: ['npm test'] });
    expect(passed.summary.allPassed).toBe(true);

    instance.transition('VERIFY_PASS');
    instance.transition('REVIEW_PASS');
    instance.transition('REFLECT_DONE');
    instance.transition('COMPACTED');
    instance.transition('COMMIT_SKIP', { gitAvailable: false });
    const report = instance.transition('REPORTED');
    expect(report.task.status).toBe('done');
    expect(report.doc.completed.map((entry) => entry.text)).toContain('Add a health endpoint');
    expect(instance.transitionHistory.length).toBeGreaterThanOrEqual(11);
    expect(instance.gateHistory).toHaveLength(2);
    expect(instance.toPrompt()).toContain('Gates: green');
  });

  it('refuses to complete from an early state even with green gates', () => {
    const instance = ledger();
    instance.recordGate({ ok: true, lines: ['PASS'] });
    try {
      instance.complete();
      throw new Error('should have thrown');
    } catch (error) {
      expect(isLocaError(error)).toBe(true);
      if (isLocaError(error)) expect(error.code).toBe('STATE_TRANSITION');
    }
  });

  it('demotes a done task when a later gate fails', () => {
    const instance = ledger();
    instance.setTaskStatus('done');
    const result = instance.recordGate({ ok: false, lines: ['FAIL after commit'] });
    expect(result.task.status).toBe('blocked');
    expect(result.doc.completed).toHaveLength(0);
  });
});

describe('auto-compaction call-site guard', () => {
  function guard(maxInlineChars = 500) {
    const manager = new ContextManager({
      counter: new FixedTokenCounter(0.25),
      artifacts: new MemoryArtifactSink(),
      memory: new MemoryMemorySink(),
      config: { contextWindow: 2000, reservedOutputTokens: 100, toolSchemaTokens: 100, safetyMarginTokens: 100 },
      clock: () => '2026-12-07T00:00:00.000Z',
    });
    manager.setMessages(
      Array.from({ length: 10 }, (_, index) => ({
        id: `m${index}`,
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `message ${index} ${'x'.repeat(600)}`,
        createdAt: '2026-12-07T00:00:00.000Z',
      })),
    );
    const instance = new ContextGuard({
      manager,
      maxInlineChars,
      extras: () => ({
        task: makeTask(),
        approvals: [],
        lastErrors: ['none'],
        testResults: ['not run'],
        routing: 'balanced',
        safety: 'sandbox',
      }),
      clock: () => '2026-12-07T00:00:00.000Z',
    });
    return { instance, manager };
  }

  it('compacts before a large read and spills oversized output to an artifact', async () => {
    const { instance, manager } = guard();
    const before = manager.pressure().pressure;
    const result = await instance.guardRead('src/big.ts', async () => 'y'.repeat(4000));
    expect(result.compacted).toBe(true);
    expect(result.artifactId).toBeTruthy();
    expect(result.preview).toContain('artifact');
    expect(manager.pressure().pressure).toBeLessThan(before);
    const events = instance.getEvents();
    expect(events.some((event) => event.reason === 'large-read' && event.action === 'compacted')).toBe(true);
    expect(events.some((event) => event.action === 'artifact')).toBe(true);
  });

  it('spills tool output and measures pressure before a model switch', async () => {
    const { instance } = guard();
    const spill = await instance.guardToolOutput('npm test', 'z'.repeat(3000));
    expect(spill.artifactId).toBeTruthy();
    expect(spill.preview.length).toBeLessThan(3000);
    const switched = await instance.guardModelSwitch('qwen3-4b');
    expect(switched.pressure.level).toBe('ok');
    expect(instance.getEvents().length).toBeGreaterThanOrEqual(2);
  });
});
