import { LocaError } from '../errors';
import { nowIso, shortId } from '../util';
import type {
  AttemptRecord,
  BlastRadius,
  Confidence,
  EvidenceKind,
  EvidenceRef,
  EvidenceSource,
  ReasoningMode,
  TaskCard,
} from '../../shared/types';

export interface CreateTaskInput {
  goal: string;
  acceptanceCriteria: string[];
  mode?: ReasoningMode;
  constraints?: string[];
  stack?: string[];
  files?: string[];
  tests?: string[];
  blastRadius?: BlastRadius;
  models?: TaskCard['models'];
  id?: string;
}

export function createTaskCard(input: CreateTaskInput): TaskCard {
  const goal = input.goal.trim();
  if (!goal) throw new LocaError('VALIDATION', 'A task goal is required.');
  const acceptanceCriteria = input.acceptanceCriteria.map((criterion) => criterion.trim()).filter(Boolean);
  if (acceptanceCriteria.length === 0) {
    throw new LocaError('VALIDATION', 'At least one explicit acceptance criterion is required before planning.');
  }
  const now = nowIso();
  return {
    id: input.id ?? shortId('task'),
    goal,
    acceptanceCriteria,
    constraints: input.constraints ?? [],
    stack: input.stack ?? [],
    files: input.files ?? [],
    tests: input.tests ?? [],
    risks: [],
    blastRadius: input.blastRadius ?? { files: input.files ?? [], symbols: [], tests: input.tests ?? [], estimate: 'small', reasons: [] },
    evidence: [],
    assumptions: [],
    decisions: [],
    attempts: [],
    mode: input.mode ?? 'balanced',
    models: input.models ?? {},
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
}

export interface EvidenceInput {
  kind: EvidenceKind;
  claim: string;
  source: EvidenceSource;
  confidence?: Confidence;
  key?: string;
  value?: string;
}

export class EvidenceLedger {
  private readonly items: EvidenceRef[] = [];

  add(input: EvidenceInput): EvidenceRef {
    const claim = input.claim.trim();
    if (!claim) throw new LocaError('VALIDATION', 'Evidence requires a claim.');
    const hasSource =
      Boolean(input.source.path) ||
      Boolean(input.source.url) ||
      Boolean(input.source.command) ||
      Boolean(input.source.artifactId) ||
      input.kind === 'assumption';
    if (!hasSource) {
      throw new LocaError('VALIDATION', 'Evidence requires a source (file, URL, command, artifact) or must be an explicit assumption.');
    }
    if (input.kind === 'doc' && input.source.url && !input.source.retrievedAt) {
      throw new LocaError('VALIDATION', 'Documentation evidence requires a retrieval date.');
    }
    const ref: EvidenceRef = {
      id: shortId('ev'),
      kind: input.kind,
      claim,
      source: { ...input.source },
      confidence: input.confidence ?? (input.kind === 'assumption' ? 'assumed' : 'verified'),
      createdAt: nowIso(),
      ...(input.key ? { key: input.key } : {}),
      ...(input.value ? { value: input.value } : {}),
    };
    this.items.push(ref);
    return ref;
  }

  all(): EvidenceRef[] {
    return [...this.items];
  }

  byKey(key: string): EvidenceRef[] {
    return this.items.filter((item) => item.key === key);
  }

  /** Structured contradictions: same key, different values, both verified/reported. */
  contradictions(): Array<{ key: string; values: Array<{ value: string; evidenceId: string }> }> {
    const grouped = new Map<string, Map<string, string>>();
    for (const item of this.items) {
      if (!item.key || item.value === undefined || item.confidence === 'assumed') continue;
      const values = grouped.get(item.key) ?? new Map<string, string>();
      values.set(item.value, item.id);
      grouped.set(item.key, values);
    }
    const out: Array<{ key: string; values: Array<{ value: string; evidenceId: string }> }> = [];
    for (const [key, values] of grouped) {
      if (values.size > 1) {
        out.push({ key, values: Array.from(values.entries()).map(([value, evidenceId]) => ({ value, evidenceId })) });
      }
    }
    return out;
  }

  /** Unresolved assumptions are allowed but surfaced; invalidated assumptions are flagged. */
  unresolvedAssumptions(): EvidenceRef[] {
    return this.items.filter((item) => item.kind === 'assumption' && !item.value?.includes('validated'));
  }
}

export function addAttempt(task: TaskCard, attempt: Omit<AttemptRecord, 'id' | 'at'>): TaskCard {
  return {
    ...task,
    attempts: [...task.attempts, { ...attempt, id: shortId('attempt'), at: nowIso() }],
    updatedAt: nowIso(),
  };
}

export function updateTaskStatus(task: TaskCard, status: TaskCard['status']): TaskCard {
  return { ...task, status, updatedAt: nowIso() };
}

export interface TaskStore {
  save(task: TaskCard): Promise<void>;
  load(id: string): Promise<TaskCard | undefined>;
  list(): Promise<TaskCard[]>;
}

export class MemoryTaskStore implements TaskStore {
  private readonly tasks = new Map<string, TaskCard>();
  async save(task: TaskCard): Promise<void> {
    this.tasks.set(task.id, task);
  }
  async load(id: string): Promise<TaskCard | undefined> {
    return this.tasks.get(id);
  }
  async list(): Promise<TaskCard[]> {
    return Array.from(this.tasks.values());
  }
}
