import fs from 'node:fs/promises';
import path from 'node:path';
import { LocaError } from '../../../src/core/errors';
import { hashString, nowIso } from '../../../src/core/util';
import { createTaskCard, updateTaskStatus } from '../../../src/core/orchestrator/task';
import { Orchestrator, type TransitionContext } from '../../../src/core/orchestrator/stateMachine';
import { ProjectLedger, type GateOutcome, type GateRecord, type LedgerTransition } from '../../../src/core/orchestrator/ledger';
import {
  createProjectState,
  renderProjectState,
  type ProjectStateDoc,
  type VerificationSummary,
} from '../../../src/core/project/projectState';
import type { OrchestratorEventType, OrchestratorSnapshot, ReasoningMode, TaskCard, TaskStatus } from '../../../src/shared/types';
import type { TaskView } from '../../../src/shared/ipc';

/**
 * Per-project task board. Tasks, orchestrator snapshots, gate history and the derived ProjectState
 * document are persisted under app-data (never inside the project). ProjectState.md on disk is only
 * written through the normal diff approval path, so a hook can update the ledger without silently
 * editing the user's repository.
 */

export interface TaskBoardEntry {
  task: TaskCard;
  snapshot?: OrchestratorSnapshot;
  verification: VerificationSummary;
  doc: ProjectStateDoc;
  gates: GateRecord[];
  transitions: LedgerTransition[];
}

interface TaskBoardFile {
  version: 1;
  projectRoot: string;
  entries: Record<string, TaskBoardEntry>;
}

export interface CreateTaskInput {
  goal: string;
  acceptanceCriteria: string[];
  mode?: ReasoningMode;
  constraints?: string[];
  files?: string[];
}

export interface AdvanceResult {
  task: TaskCard;
  snapshot: OrchestratorSnapshot;
  state: string;
  requiresHuman: boolean;
  doc: ProjectStateDoc;
  proposedState: string;
}

export interface GateResultPayload {
  task: TaskCard;
  summary: VerificationSummary;
  doc: ProjectStateDoc;
  proposedState: string;
}

export class TaskBoardService {
  private data: TaskBoardFile;
  private readonly file: string;

  constructor(
    private readonly root: string,
    projectRoot: string,
  ) {
    this.data = { version: 1, projectRoot, entries: {} };
    this.file = path.join(root, `${hashString(projectRoot)}.tasks.json`);
  }

  async init(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<TaskBoardFile>;
      if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
        this.data = { version: 1, projectRoot: this.data.projectRoot, entries: parsed.entries };
      }
    } catch {
      // First run for this project.
    }
  }

  list(): TaskCard[] {
    return Object.values(this.data.entries)
      .map((entry) => entry.task)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  views(): TaskView[] {
    return Object.values(this.data.entries)
      .sort((a, b) => b.task.updatedAt.localeCompare(a.task.updatedAt))
      .map((entry) => this.toView(entry));
  }

  view(id: string): TaskView {
    return this.toView(this.get(id));
  }

  private toView(entry: TaskBoardEntry): TaskView {
    return {
      task: entry.task,
      state: entry.snapshot?.state ?? 'intake',
      gates: entry.gates.map((gate) => ({
        at: gate.at,
        ok: gate.ok,
        lines: [...gate.lines],
        ...(gate.durationMs !== undefined ? { durationMs: gate.durationMs } : {}),
        ...(gate.commands ? { commands: [...gate.commands] } : {}),
      })),
      transitions: entry.transitions.map((transition) => ({
        event: transition.event,
        from: transition.from,
        to: transition.to,
        at: transition.at,
        reason: transition.reason,
        requiresHuman: transition.requiresHuman,
      })),
    };
  }

  get(id: string): TaskBoardEntry {
    const entry = this.data.entries[id];
    if (!entry) throw new LocaError('NOT_FOUND', `Unknown task: ${id}`);
    return entry;
  }

  gates(id: string): GateRecord[] {
    return [...this.get(id).gates];
  }

  transitions(id: string): LedgerTransition[] {
    return [...this.get(id).transitions];
  }

  async create(input: CreateTaskInput, doc?: ProjectStateDoc): Promise<TaskCard> {
    const task = createTaskCard({
      goal: input.goal,
      acceptanceCriteria: input.acceptanceCriteria,
      ...(input.mode ? { mode: input.mode } : {}),
      ...(input.constraints ? { constraints: input.constraints } : {}),
      ...(input.files ? { files: input.files } : {}),
    });
    this.data.entries[task.id] = {
      task,
      verification: { allPassed: false, lines: [] },
      doc: doc ?? createProjectState(this.data.projectRoot.split(/[\\/]/).pop() ?? 'project'),
      gates: [],
      transitions: [],
    };
    await this.save();
    return task;
  }

  async advance(id: string, event: OrchestratorEventType, context: TransitionContext = {}): Promise<AdvanceResult> {
    const entry = this.get(id);
    const ledger = this.ledgerFor(entry);
    const result = ledger.transition(event, context);
    entry.task = result.task;
    entry.snapshot = result.snapshot;
    entry.doc = result.doc;
    entry.verification = ledger.verificationSummary;
    entry.transitions.push(result.transition);
    await this.save();
    return {
      task: result.task,
      snapshot: result.snapshot,
      state: result.snapshot.state,
      requiresHuman: result.requiresHuman,
      doc: result.doc,
      proposedState: renderProjectState(result.doc),
    };
  }

  async recordGate(id: string, outcome: GateOutcome): Promise<GateResultPayload> {
    const entry = this.get(id);
    const ledger = this.ledgerFor(entry);
    const result = ledger.recordGate(outcome);
    entry.task = result.task;
    entry.doc = result.doc;
    entry.verification = result.summary;
    entry.gates.push({
      ...outcome,
      at: nowIso(),
      taskId: id,
    });
    await this.save();
    return {
      task: result.task,
      summary: result.summary,
      doc: result.doc,
      proposedState: renderProjectState(result.doc),
    };
  }

  async setStatus(id: string, status: TaskStatus): Promise<TaskCard> {
    const entry = this.get(id);
    entry.task = updateTaskStatus(entry.task, status);
    const ledger = this.ledgerFor(entry);
    const result = ledger.setTaskStatus(status);
    entry.doc = result.doc;
    await this.save();
    return result.task;
  }

  proposedState(id: string): string {
    return renderProjectState(this.get(id).doc);
  }

  async remove(id: string): Promise<void> {
    if (!this.data.entries[id]) throw new LocaError('NOT_FOUND', `Unknown task: ${id}`);
    delete this.data.entries[id];
    await this.save();
  }

  private ledgerFor(entry: TaskBoardEntry): ProjectLedger {
    const orchestrator = entry.snapshot
      ? Orchestrator.restore(entry.snapshot)
      : new Orchestrator(entry.task.id, entry.task.mode, entry.task.createdAt);
    return new ProjectLedger({
      task: entry.task,
      doc: entry.doc,
      orchestrator,
      verification: entry.verification,
    });
  }

  private async save(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    await fs.rename(tmp, this.file);
  }
}
