import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskBoardService } from '../electron/main/services/tasks';

const roots: string[] = [];

async function board(): Promise<TaskBoardService> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'locacode-board-'));
  roots.push(root);
  const service = new TaskBoardService(root, path.join(root, 'project'));
  await service.init();
  return service;
}

afterAll(async () => {
  await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('task board + ledger persistence', () => {
  it('persists tasks and exposes a task view', async () => {
    const service = await board();
    const task = await service.create({ goal: 'Add a health endpoint', acceptanceCriteria: ['GET /health returns 200'] });
    const view = service.view(task.id);
    expect(view.task.goal).toBe('Add a health endpoint');
    expect(view.state).toBe('intake');
    expect(view.gates).toEqual([]);
    expect(service.views()).toHaveLength(1);
  });

  it('refuses VERIFY_PASS without a green gate result', async () => {
    const service = await board();
    const task = await service.create({ goal: 'Fix the parser', acceptanceCriteria: ['parser handles empty input'] });
    await service.advance(task.id, 'START');
    await service.advance(task.id, 'RESEARCH_DONE');
    await service.advance(task.id, 'PLAN_READY', { planReady: true });
    await service.advance(task.id, 'APPROVED');
    await service.advance(task.id, 'IMPLEMENT_DONE');
    // A model claiming success is not evidence: the ledger requires a recorded green gate.
    await expect(service.advance(task.id, 'VERIFY_PASS')).rejects.toThrow(/no passing gate result/);
    const view = service.view(task.id);
    expect(view.state).toBe('verify');
    expect(view.gates).toHaveLength(0);
  });

  it('blocks verify/review when the recorded gate is red', async () => {
    const service = await board();
    const task = await service.create({ goal: 'Refactor the router', acceptanceCriteria: ['tests pass'] });
    await service.advance(task.id, 'START');
    await service.advance(task.id, 'RESEARCH_DONE');
    await service.advance(task.id, 'PLAN_READY', { planReady: true });
    await service.advance(task.id, 'APPROVED');
    await service.advance(task.id, 'IMPLEMENT_DONE');
    await service.recordGate(task.id, { ok: false, lines: ['FAIL test (1, 40ms)'] });
    await expect(service.advance(task.id, 'VERIFY_PASS')).rejects.toThrow(/no passing gate result/);
    const view = service.view(task.id);
    expect(view.gates).toHaveLength(1);
    expect(view.gates[0]?.ok).toBe(false);
  });

  it('marks work done only after a green gate and produces a verified ledger', async () => {
    const service = await board();
    const task = await service.create({ goal: 'Document the CLI', acceptanceCriteria: ['README lists commands'] });
    await service.advance(task.id, 'START');
    await service.advance(task.id, 'RESEARCH_DONE');
    await service.advance(task.id, 'PLAN_READY', { planReady: true });
    await service.advance(task.id, 'APPROVED');
    await service.advance(task.id, 'IMPLEMENT_DONE');
    const gate = await service.recordGate(task.id, { ok: true, lines: ['PASS lint (0, 12ms)', 'PASS test (0, 90ms)'] });
    expect(gate.summary.allPassed).toBe(true);
    const verified = await service.advance(task.id, 'VERIFY_PASS');
    expect(verified.state).toBe('review');
    expect(verified.task.status).toBe('review');
    expect(verified.proposedState).toContain('PASS lint');
  });

  it('survives a reload from disk', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'locacode-board-'));
    roots.push(root);
    const projectRoot = path.join(root, 'project');
    const first = new TaskBoardService(root, projectRoot);
    await first.init();
    const task = await first.create({ goal: 'Persisted task', acceptanceCriteria: ['reload works'] });
    const second = new TaskBoardService(root, projectRoot);
    await second.init();
    expect(second.list().map((item) => item.id)).toContain(task.id);
  });
});
