import { describe, expect, it } from 'vitest';
import {
  addDecision,
  addManualNote,
  createProjectState,
  parseProjectState,
  ProjectStateManager,
  renderProjectState,
  syncFromTask,
  toContextSection,
  type ProjectStateDoc,
  type ProjectStateIO,
} from '../src/core/project/projectState';
import { makeTask } from './helpers';

function docWithNotes(): ProjectStateDoc {
  const doc = createProjectState('demo', { updatedAt: '2026-12-07T00:00:00.000Z', taskId: 'task_test_1', mode: 'balanced' });
  doc.notes = ['Manual note survives.', 'Second note'];
  doc.extraSections['Local Setup'] = ['- Use Node 22'];
  return doc;
}

describe('ProjectState', () => {
  it('renders and parses a roundtrip without losing manual notes or extra sections', () => {
    const doc = docWithNotes();
    const parsed = parseProjectState(renderProjectState(doc));
    expect(parsed.meta.project).toBe('demo');
    expect(parsed.meta.taskId).toBe('task_test_1');
    expect(parsed.notes).toEqual(doc.notes);
    expect(parsed.extraSections['Local Setup']).toEqual(['- Use Node 22']);
  });

  it('keeps an active task in progress and marks criteria pending', () => {
    const doc = syncFromTask(docWithNotes(), makeTask(), { allPassed: false, lines: [] });
    expect(doc.inProgress[0]?.text).toBe('Add a health endpoint');
    expect(doc.pending.map((entry) => entry.text)).toContain('GET /health returns 200');
    expect(doc.completed).toHaveLength(0);
    expect(doc.meta.revision).toBe(1);
  });

  it('never marks done when task status is done but gates are red', () => {
    const doc = syncFromTask(docWithNotes(), makeTask({ status: 'done' }), {
      allPassed: false,
      lines: ['vitest: 1 failed'],
    });
    expect(doc.completed).toHaveLength(0);
    expect(doc.pending.map((entry) => entry.text)).toContain('GET /health returns 200');
    expect(doc.blocked.join(' ')).toMatch(/vitest: 1 failed/);
  });

  it('marks goal and criteria done only with green gates and done status', () => {
    const doc = syncFromTask(docWithNotes(), makeTask({ status: 'done' }), {
      allPassed: true,
      lines: ['vitest: 12 passed', 'tsc: clean'],
    });
    expect(doc.completed.map((entry) => entry.text)).toContain('Add a health endpoint');
    expect(doc.completed.map((entry) => entry.text)).toContain('GET /health returns 200');
    expect(doc.snapshot).toMatch(/Verification: green/);
    expect(doc.decisions.join(' ')).toMatch(/Use the existing router/);
  });

  it('replaces prior auto entries for the same task but preserves manual entries', () => {
    let doc = syncFromTask(docWithNotes(), makeTask(), { allPassed: false, lines: [] });
    doc.inProgress.unshift({ text: 'Manual in-progress item', auto: false });
    doc = syncFromTask(doc, makeTask({ status: 'done' }), { allPassed: true, lines: ['ok'] });
    expect(doc.inProgress.some((entry) => entry.text === 'Add a health endpoint')).toBe(false);
    expect(doc.inProgress.some((entry) => entry.text === 'Manual in-progress item')).toBe(true);
  });

  it('deduplicates notes and decisions', () => {
    let doc = docWithNotes();
    doc = addManualNote(doc, 'Manual note survives.');
    doc = addDecision(doc, 'Use the existing router — Avoid a second HTTP stack');
    doc = addDecision(doc, 'Use the existing router — Avoid a second HTTP stack');
    expect(doc.notes).toHaveLength(2);
    expect(doc.decisions).toHaveLength(1);
  });

  it('builds a bounded context section', () => {
    const doc = syncFromTask(docWithNotes(), makeTask({ status: 'done' }), { allPassed: true, lines: ['ok'] });
    const section = toContextSection(doc, 400);
    expect(section.key).toBe('project-state');
    expect(section.priority).toBe(88);
    expect(section.content.length).toBeLessThanOrEqual(400);
    expect(section.content).toContain('ProjectState truncated');
  });

  it('creates a file only when missing and preserves existing content', async () => {
    let content: string | null = null;
    const io: ProjectStateIO = {
      read: async () => content,
      write: async (next) => {
        content = next;
      },
    };
    const manager = new ProjectStateManager(io, 'demo', () => '2026-12-07T00:00:00.000Z');
    const created = await manager.load();
    expect(created.meta.project).toBe('demo');
    expect(content).toContain('# Project State');

    content = renderProjectState({ ...created, notes: ['user edited'] });
    const loaded = await manager.load();
    expect(loaded.notes).toEqual(['user edited']);
  });
});
