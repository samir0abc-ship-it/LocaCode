import { nowIso } from '../util';
import type { ContextSection, TaskCard } from '../../shared/types';

/**
 * Per-project ProjectState.md is the durable work ledger the local model reads on every turn.
 * It is generated from verified state, never from model prose. A "done" item requires a task card
 * marked done AND a green verification summary; otherwise it stays in progress with a reason.
 */

export interface ProjectStateMeta {
  version: 1;
  project: string;
  updatedAt: string;
  revision: number;
  taskId?: string;
  mode?: string;
}

export interface ProjectStateEntry {
  text: string;
  evidence?: string;
  doneAt?: string;
  taskId?: string;
  auto: boolean;
}

export type StateBucket = 'completed' | 'inProgress' | 'pending';

export interface ProjectStateDoc {
  meta: ProjectStateMeta;
  snapshot: string;
  completed: ProjectStateEntry[];
  inProgress: ProjectStateEntry[];
  pending: ProjectStateEntry[];
  blocked: string[];
  decisions: string[];
  nextActions: string[];
  verification: string[];
  notes: string[];
  extraSections: Record<string, string[]>;
}

export interface ProjectStateIO {
  read(): Promise<string | null>;
  write(content: string): Promise<void>;
}

export interface VerificationSummary {
  allPassed: boolean;
  lines: string[];
}

const KNOWN_SECTIONS = new Set([
  'Snapshot',
  'Completed',
  'In Progress',
  'Pending',
  'Blocked / Risks',
  'Decisions',
  'Next Actions',
  'Verification',
  'Notes',
]);

export function createProjectState(
  projectName: string,
  options: { updatedAt?: string; taskId?: string; mode?: string } = {},
): ProjectStateDoc {
  return {
    meta: {
      version: 1,
      project: projectName,
      updatedAt: options.updatedAt ?? nowIso(),
      revision: 0,
      ...(options.taskId ? { taskId: options.taskId } : {}),
      ...(options.mode ? { mode: options.mode } : {}),
    },
    snapshot: 'No work recorded yet. The agent updates this file from verified task state.',
    completed: [],
    inProgress: [],
    pending: [],
    blocked: [],
    decisions: [],
    nextActions: [],
    verification: [],
    notes: [],
    extraSections: {},
  };
}

function stripTaskComment(line: string): { text: string; taskId?: string } {
  const match = /<!--\s*task:([^\s]+)\s*-->/.exec(line);
  const text = line.replace(/<!--\s*task:[^\s]+\s*-->/g, '').replace(/\s+$/, '');
  return { text, ...(match?.[1] ? { taskId: match[1] } : {}) };
}

function parseEntry(raw: string): ProjectStateEntry {
  let text = raw.trim();
  let doneAt: string | undefined;
  if (text.startsWith('- [x]') || text.startsWith('- [X]')) text = text.slice(5).trim();
  else if (text.startsWith('- [ ]')) text = text.slice(5).trim();
  else if (text.startsWith('-')) text = text.slice(1).trim();
  const stripped = stripTaskComment(text);
  text = stripped.text;
  const doneMatch = /\(done (?:at )?([^)]+)\)\s*$/.exec(text);
  if (doneMatch) {
    doneAt = doneMatch[1];
    text = text.slice(0, doneMatch.index).trim();
  }
  let evidence: string | undefined;
  const evidenceMatch = /\(evidence: ([^)]+)\)\s*$/.exec(text);
  if (evidenceMatch) {
    evidence = evidenceMatch[1];
    text = text.slice(0, evidenceMatch.index).trim();
  }
  return {
    text,
    ...(evidence ? { evidence } : {}),
    ...(doneAt ? { doneAt } : {}),
    ...(stripped.taskId ? { taskId: stripped.taskId } : {}),
    auto: Boolean(stripped.taskId),
  };
}

function parseScalar(value: string): string {
  return value.trim().replace(/^["']|["']$/g, '');
}

export function parseProjectState(markdown: string): ProjectStateDoc {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const meta: ProjectStateMeta = {
    version: 1,
    project: 'unknown',
    updatedAt: nowIso(),
    revision: 0,
  };
  let cursor = 0;
  if (lines[0]?.trim() === '---') {
    cursor = 1;
    for (; cursor < lines.length; cursor++) {
      const line = lines[cursor]!;
      if (line.trim() === '---') {
        cursor++;
        break;
      }
      const match = /^([a-zA-Z_]+):\s*(.*)$/.exec(line);
      if (!match) continue;
      const [, key, raw] = match;
      switch (key) {
        case 'project':
          meta.project = parseScalar(raw!);
          break;
        case 'updated_at':
          meta.updatedAt = parseScalar(raw!);
          break;
        case 'revision':
          meta.revision = Number.parseInt(parseScalar(raw!), 10) || 0;
          break;
        case 'task_id':
          meta.taskId = parseScalar(raw!);
          break;
        case 'mode':
          meta.mode = parseScalar(raw!);
          break;
        default:
          break;
      }
    }
  }

  const sections = new Map<string, string[]>();
  let current: string | null = null;
  for (; cursor < lines.length; cursor++) {
    const line = lines[cursor]!;
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = heading[1]!;
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    if (current) sections.get(current)!.push(line);
  }

  const doc: ProjectStateDoc = {
    meta,
    snapshot: '',
    completed: [],
    inProgress: [],
    pending: [],
    blocked: [],
    decisions: [],
    nextActions: [],
    verification: [],
    notes: [],
    extraSections: {},
  };

  for (const [name, body] of sections) {
    const compact = body.map((line) => line.trim()).filter(Boolean);
    switch (name) {
      case 'Snapshot':
        doc.snapshot = compact.join(' ');
        break;
      case 'Completed':
        doc.completed = compact.map((line) => parseEntry(line));
        break;
      case 'In Progress':
        doc.inProgress = compact.map((line) => parseEntry(line));
        break;
      case 'Pending':
        doc.pending = compact.map((line) => parseEntry(line));
        break;
      case 'Blocked / Risks':
        doc.blocked = compact.map((line) => line.replace(/^-\s*/, ''));
        break;
      case 'Decisions':
        doc.decisions = compact.map((line) => line.replace(/^-\s*/, ''));
        break;
      case 'Next Actions':
        doc.nextActions = compact.map((line) => line.replace(/^-\s*/, ''));
        break;
      case 'Verification':
        doc.verification = compact.map((line) => line.replace(/^-\s*/, ''));
        break;
      case 'Notes':
        doc.notes = compact.map((line) => line.replace(/^-\s*/, ''));
        break;
      default:
        doc.extraSections[name] = compact;
        break;
    }
  }
  return doc;
}

function renderEntry(entry: ProjectStateEntry, bucket: StateBucket): string {
  const check = bucket === 'completed' ? '[x]' : '[ ]';
  const parts = [`- ${check} ${entry.text}`];
  if (entry.evidence) parts.push(`(evidence: ${entry.evidence})`);
  if (entry.doneAt) parts.push(`(done ${entry.doneAt})`);
  if (entry.taskId) parts.push(`<!-- task:${entry.taskId} -->`);
  return parts.join(' ');
}

export function renderProjectState(doc: ProjectStateDoc): string {
  const out: string[] = [
    '---',
    'locacode_state: 1',
    `project: ${doc.meta.project}`,
    `updated_at: ${doc.meta.updatedAt}`,
    `revision: ${doc.meta.revision}`,
    ...(doc.meta.taskId ? [`task_id: ${doc.meta.taskId}`] : []),
    ...(doc.meta.mode ? [`mode: ${doc.meta.mode}`] : []),
    '---',
    '',
    '# Project State',
    '',
    '> Generated and maintained by LocaCode from verified task state. Manual notes are preserved.',
    '> A checked item requires passing verification, not model confidence.',
    '',
    '## Snapshot',
    '',
    doc.snapshot || 'No snapshot recorded.',
    '',
    '## Completed',
    '',
    ...(doc.completed.length ? doc.completed.map((entry) => renderEntry(entry, 'completed')) : ['- None yet.']),
    '',
    '## In Progress',
    '',
    ...(doc.inProgress.length ? doc.inProgress.map((entry) => renderEntry(entry, 'inProgress')) : ['- None.']),
    '',
    '## Pending',
    '',
    ...(doc.pending.length ? doc.pending.map((entry) => renderEntry(entry, 'pending')) : ['- None.']),
    '',
    '## Blocked / Risks',
    '',
    ...(doc.blocked.length ? doc.blocked.map((line) => `- ${line}`) : ['- None.']),
    '',
    '## Decisions',
    '',
    ...(doc.decisions.length ? doc.decisions.map((line) => `- ${line}`) : ['- None recorded.']),
    '',
    '## Next Actions',
    '',
    ...(doc.nextActions.length ? doc.nextActions.map((line) => `- ${line}`) : ['- None.']),
    '',
    '## Verification',
    '',
    ...(doc.verification.length ? doc.verification.map((line) => `- ${line}`) : ['- Not run yet.']),
    '',
    '## Notes',
    '',
    ...(doc.notes.length ? doc.notes.map((line) => `- ${line}`) : ['- None.']),
  ];
  for (const [name, body] of Object.entries(doc.extraSections)) {
    if (KNOWN_SECTIONS.has(name)) continue;
    out.push('', `## ${name}`, '', ...body);
  }
  out.push('');
  return out.join('\n');
}

export function syncFromTask(
  doc: ProjectStateDoc,
  task: TaskCard,
  verification: VerificationSummary,
  options: { nextActions?: string[]; updatedAt?: string } = {},
): ProjectStateDoc {
  const updatedAt = options.updatedAt ?? nowIso();
  const taskId = task.id;
  const dropAuto = (entries: ProjectStateEntry[]) => entries.filter((entry) => entry.taskId !== taskId);
  const completed = dropAuto(doc.completed);
  const inProgress = dropAuto(doc.inProgress);
  const pending = dropAuto(doc.pending);

  const verified = verification.allPassed && task.status === 'done';
  const evidenceText = verification.allPassed
    ? verification.lines[0] ?? 'verification gates passed'
    : 'verification not green';

  if (verified) {
    completed.push({
      text: task.goal,
      evidence: evidenceText,
      doneAt: updatedAt,
      taskId,
      auto: true,
    });
    for (const criterion of task.acceptanceCriteria) {
      completed.push({
        text: criterion,
        evidence: 'acceptance criterion verified by gates',
        doneAt: updatedAt,
        taskId,
        auto: true,
      });
    }
  } else if (task.status === 'active' || task.status === 'verifying' || task.status === 'review' || task.status === 'blocked') {
    inProgress.push({
      text: task.goal,
      evidence: verification.allPassed ? 'gates green; awaiting task completion' : evidenceText,
      taskId,
      auto: true,
    });
    for (const criterion of task.acceptanceCriteria) {
      pending.push({ text: criterion, taskId, auto: true });
    }
  } else {
    for (const criterion of task.acceptanceCriteria) {
      pending.push({ text: criterion, taskId, auto: true });
    }
  }

  const decisions = [...doc.decisions];
  for (const decision of task.decisions) {
    const line = `${decision.decision} — ${decision.rationale}`;
    if (!decisions.includes(line)) decisions.push(line);
  }

  const blocked = new Set(doc.blocked);
  for (const risk of task.risks) {
    if (risk.severity === 'high' || risk.severity === 'critical') {
      blocked.add(`${risk.description}${risk.mitigation ? ` — mitigation: ${risk.mitigation}` : ''}`);
    }
  }
  if (!verification.allPassed && verification.lines.length > 0) {
    for (const line of verification.lines.slice(0, 5)) blocked.add(`Verification: ${line}`);
  } else if (verification.allPassed) {
    for (const line of verification.lines) blocked.delete(`Verification: ${line}`);
  }

  const snapshot = [
    `Task: ${task.goal}`,
    `Status: ${task.status}`,
    `Mode: ${task.mode}`,
    `Verification: ${verification.allPassed ? 'green' : 'not green'}`,
    `${completed.length} completed / ${inProgress.length} in progress / ${pending.length} pending`,
  ].join(' · ');

  const nextActions = options.nextActions
    ? Array.from(new Set(options.nextActions))
    : verified
      ? doc.nextActions
      : Array.from(new Set([...doc.nextActions, ...task.acceptanceCriteria.filter(() => !verification.allPassed).map((c) => `Verify: ${c}`)]));

  return {
    ...doc,
    meta: {
      ...doc.meta,
      updatedAt,
      revision: doc.meta.revision + 1,
      taskId: task.id,
      mode: task.mode,
    },
    snapshot,
    completed,
    inProgress,
    pending,
    blocked: Array.from(blocked),
    decisions,
    nextActions,
    verification: verification.lines.length ? verification.lines : doc.verification,
  };
}

export function addManualNote(doc: ProjectStateDoc, note: string): ProjectStateDoc {
  const trimmed = note.trim();
  if (!trimmed || doc.notes.includes(trimmed)) return doc;
  return { ...doc, notes: [...doc.notes, trimmed] };
}

export function addDecision(doc: ProjectStateDoc, decision: string): ProjectStateDoc {
  const trimmed = decision.trim();
  if (!trimmed || doc.decisions.includes(trimmed)) return doc;
  return { ...doc, decisions: [...doc.decisions, trimmed] };
}

export function toContextSection(doc: ProjectStateDoc, maxChars = 4000): ContextSection {
  const lines = [
    `Project: ${doc.meta.project} · revision ${doc.meta.revision} · updated ${doc.meta.updatedAt}`,
    `Snapshot: ${doc.snapshot}`,
    '',
    'Completed (verified):',
    ...(doc.completed.length ? doc.completed.slice(-12).map((entry) => `- ${entry.text}${entry.evidence ? ` (${entry.evidence})` : ''}`) : ['- None']),
    '',
    'In progress:',
    ...(doc.inProgress.length ? doc.inProgress.slice(0, 8).map((entry) => `- ${entry.text}${entry.evidence ? ` (${entry.evidence})` : ''}`) : ['- None']),
    '',
    'Pending:',
    ...(doc.pending.length ? doc.pending.slice(0, 12).map((entry) => `- ${entry.text}`) : ['- None']),
    '',
    'Blocked / risks:',
    ...(doc.blocked.length ? doc.blocked.slice(0, 8).map((line) => `- ${line}`) : ['- None']),
    '',
    'Next actions:',
    ...(doc.nextActions.length ? doc.nextActions.slice(0, 8).map((line) => `- ${line}`) : ['- None']),
  ];
  let content = lines.join('\n');
  if (content.length > maxChars) {
    content = `${content.slice(0, Math.max(0, maxChars - 80))}\n…[ProjectState truncated for budget; full file is in the workspace]`;
  }
  return {
    key: 'project-state',
    title: 'Project State (durable, verified ledger)',
    priority: 88,
    content,
    citations: ['ProjectState.md'],
  };
}

export class ProjectStateManager {
  constructor(
    private readonly io: ProjectStateIO,
    private readonly projectName: string,
    private readonly clock: () => string = nowIso,
  ) {}

  async load(): Promise<ProjectStateDoc> {
    const raw = await this.io.read();
    if (!raw || !raw.trim()) {
      const doc = createProjectState(this.projectName, { updatedAt: this.clock() });
      await this.save(doc);
      return doc;
    }
    return parseProjectState(raw);
  }

  async save(doc: ProjectStateDoc): Promise<void> {
    await this.io.write(renderProjectState(doc));
  }

  async syncFromTask(
    task: TaskCard,
    verification: VerificationSummary,
    options: { nextActions?: string[] } = {},
  ): Promise<ProjectStateDoc> {
    const doc = await this.load();
    const next = syncFromTask(doc, task, verification, { ...options, updatedAt: this.clock() });
    await this.save(next);
    return next;
  }
}

/** Writes a ProjectState.md if the project has none, without touching an existing file. */
export async function ensureProjectState(io: ProjectStateIO, projectName: string): Promise<ProjectStateDoc> {
  const raw = await io.read();
  if (raw && raw.trim()) return parseProjectState(raw);
  const doc = createProjectState(projectName);
  await io.write(renderProjectState(doc));
  return doc;
}
