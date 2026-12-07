import { describe, expect, it } from 'vitest';
import { Orchestrator } from '../src/core/orchestrator/stateMachine';
import { EvidenceLedger, createTaskCard } from '../src/core/orchestrator/task';
import { isLocaError } from '../src/core/errors';

const run = (orchestrator: Orchestrator, event: Parameters<Orchestrator['transition']>[0], context = {}) =>
  orchestrator.transition(event, context);

describe('orchestrator state machine', () => {
  it('runs the full balanced path including a git skip', () => {
    const task = createTaskCard({ goal: 'Ship health endpoint', acceptanceCriteria: ['200 on /health'] });
    const orchestrator = new Orchestrator(task.id, 'balanced');
    expect(orchestrator.get().state).toBe('intake');
    expect(run(orchestrator, 'START').snapshot.state).toBe('research');
    expect(run(orchestrator, 'RESEARCH_DONE').snapshot.state).toBe('plan');
    expect(run(orchestrator, 'PLAN_READY', { planReady: true }).snapshot.state).toBe('approve');
    expect(run(orchestrator, 'APPROVED', { planReady: true }).snapshot.state).toBe('implement');
    expect(run(orchestrator, 'IMPLEMENT_DONE').snapshot.state).toBe('verify');
    expect(run(orchestrator, 'VERIFY_PASS').snapshot.state).toBe('review');
    expect(run(orchestrator, 'REVIEW_PASS').snapshot.state).toBe('reflect');
    expect(run(orchestrator, 'REFLECT_DONE').snapshot.state).toBe('compact');
    expect(run(orchestrator, 'COMPACTED').snapshot.state).toBe('commit');
    const commit = run(orchestrator, 'COMMIT_DONE', { gitAvailable: false });
    expect(commit.snapshot.state).toBe('report');
    expect(commit.transition.event).toBe('COMMIT_SKIP');
    expect(commit.transition.reason).toMatch(/Git is unavailable/);
    expect(orchestrator.get().history.every((entry) => entry.at)).toBe(true);
  });

  it('starts fast mode at plan but still requires explicit approval', () => {
    const orchestrator = new Orchestrator('task_fast', 'fast');
    expect(run(orchestrator, 'START').snapshot.state).toBe('plan');
    expect(run(orchestrator, 'PLAN_READY').snapshot.state).toBe('approve');
    expect(run(orchestrator, 'APPROVED').snapshot.state).toBe('implement');
  });

  it('requires a plan in deep mode', () => {
    const orchestrator = new Orchestrator('task_deep', 'deep');
    run(orchestrator, 'START');
    run(orchestrator, 'RESEARCH_DONE');
    try {
      run(orchestrator, 'PLAN_READY', { planReady: false });
      throw new Error('should fail');
    } catch (error) {
      expect(isLocaError(error)).toBe(true);
      if (isLocaError(error)) expect(error.code).toBe('STATE_TRANSITION');
    }
  });

  it('rejects invalid transitions and allows steering from any state', () => {
    const orchestrator = new Orchestrator('task_1', 'balanced');
    try {
      run(orchestrator, 'VERIFY_PASS');
      throw new Error('should fail');
    } catch (error) {
      expect(isLocaError(error)).toBe(true);
    }
    orchestrator.steer('Please stop and explain the diff first.');
    expect(orchestrator.get().state).toBe('intake');
    expect(orchestrator.get().steering[0]).toMatch(/stop and explain/);
  });

  it('escalates after bounded repair attempts', () => {
    const orchestrator = new Orchestrator('task_1', 'balanced');
    run(orchestrator, 'START');
    run(orchestrator, 'RESEARCH_DONE');
    run(orchestrator, 'PLAN_READY', { planReady: true });
    run(orchestrator, 'APPROVED', { planReady: true });
    for (let i = 0; i < 3; i++) {
      run(orchestrator, 'IMPLEMENT_DONE');
      expect(run(orchestrator, 'VERIFY_FAIL', { note: 'tests failed' }).snapshot.state).toBe('implement');
    }
    run(orchestrator, 'IMPLEMENT_DONE');
    const final = run(orchestrator, 'VERIFY_FAIL', { note: 'tests failed again' });
    expect(final.snapshot.state).toBe('escalate');
    expect(final.requiresHuman).toBe(true);
    expect(final.snapshot.repairAttempts).toBe(4);
  });

  it('restores a snapshot without losing history', () => {
    const orchestrator = new Orchestrator('task_1', 'balanced');
    run(orchestrator, 'START');
    const restored = Orchestrator.restore(orchestrator.get());
    expect(restored.get().state).toBe('research');
    expect(restored.get().history).toHaveLength(1);
  });

  it('tracks approvals in the snapshot', () => {
    const orchestrator = new Orchestrator('task_1', 'balanced');
    orchestrator.addApproval({
      id: 'ap1',
      tier: 'write',
      title: 'Write file',
      detail: 'diff',
      risk: 'medium',
      status: 'pending',
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    expect(orchestrator.get().approvals).toHaveLength(1);
    orchestrator.resolveApproval('ap1', 'approved');
    expect(orchestrator.get().approvals[0]?.status).toBe('approved');
  });
});

describe('task cards & evidence ledger', () => {
  it('requires a goal and acceptance criteria', () => {
    expect(() => createTaskCard({ goal: '', acceptanceCriteria: ['x'] })).toThrow();
    expect(() => createTaskCard({ goal: 'x', acceptanceCriteria: [] })).toThrow();
  });

  it('rejects evidence without a source', () => {
    const ledger = new EvidenceLedger();
    expect(() => ledger.add({ kind: 'file', claim: 'x', source: {} })).toThrow(/requires a source/);
    expect(() => ledger.add({ kind: 'doc', claim: 'x', source: { url: 'https://example.com' } })).toThrow(/retrieval date/);
  });

  it('detects contradictions and unresolved assumptions', () => {
    const ledger = new EvidenceLedger();
    ledger.add({ kind: 'file', claim: 'Node version is 22', source: { path: 'a.ts', line: 1 }, key: 'node', value: '22' });
    ledger.add({ kind: 'doc', claim: 'Node version is 20', source: { url: 'https://nodejs.org', retrievedAt: '2026-12-07' }, key: 'node', value: '20' });
    ledger.add({ kind: 'assumption', claim: 'CI uses Linux', source: {}, key: 'ci', value: 'unknown' });
    expect(ledger.contradictions()).toHaveLength(1);
    expect(ledger.contradictions()[0]?.key).toBe('node');
    expect(ledger.unresolvedAssumptions()).toHaveLength(1);
  });
});
