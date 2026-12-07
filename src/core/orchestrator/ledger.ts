import { LocaError } from '../errors';
import { nowIso } from '../util';
import type { OrchestratorEventType, OrchestratorSnapshot, TaskCard, TaskStatus } from '../../shared/types';
import { Orchestrator, type TransitionContext } from './stateMachine';
import { updateTaskStatus } from './task';
import {
  addDecision,
  addManualNote,
  syncFromTask,
  type ProjectStateDoc,
  type VerificationSummary,
} from '../project/projectState';

/**
 * ProjectState hooks. Every orchestrator transition and every gate result flows through this ledger,
 * which is the only place that may mark work done. `syncFromTask` refuses to write a done item when
 * gates are red; this class additionally refuses to advance verification/review without a green gate
 * result, so the machine cannot "pass" on model confidence.
 */

export interface GateOutcome {
  ok: boolean;
  lines: string[];
  durationMs?: number;
  commands?: string[];
}

export interface GateRecord extends GateOutcome {
  at: string;
  taskId: string;
}

export interface LedgerTransition {
  event: OrchestratorEventType;
  from: string;
  to: string;
  at: string;
  reason: string;
  requiresHuman: boolean;
}

export interface LedgerOptions {
  task: TaskCard;
  doc: ProjectStateDoc;
  orchestrator?: Orchestrator;
  verification?: VerificationSummary;
  clock?: () => string;
}

export class ProjectLedger {
  private task: TaskCard;
  private doc: ProjectStateDoc;
  private readonly orchestrator: Orchestrator;
  private readonly clock: () => string;
  private verification: VerificationSummary = { allPassed: false, lines: [] };
  private readonly gates: GateRecord[] = [];
  private readonly transitions: LedgerTransition[] = [];

  constructor(options: LedgerOptions) {
    this.task = options.task;
    this.doc = options.doc;
    this.orchestrator = options.orchestrator ?? new Orchestrator(options.task.id, options.task.mode, options.task.createdAt);
    this.verification = options.verification ?? { allPassed: false, lines: [] };
    this.clock = options.clock ?? nowIso;
  }

  get card(): TaskCard {
    return { ...this.task, evidence: [...this.task.evidence], attempts: [...this.task.attempts] };
  }

  get state(): ProjectStateDoc {
    return this.doc;
  }

  get snapshot(): OrchestratorSnapshot {
    return this.orchestrator.get();
  }

  get verificationSummary(): VerificationSummary {
    return { ...this.verification, lines: [...this.verification.lines] };
  }

  get gateHistory(): GateRecord[] {
    return [...this.gates];
  }

  get transitionHistory(): LedgerTransition[] {
    return [...this.transitions];
  }

  /** Records a gate run. A failed run can never leave a task marked done. */
  recordGate(outcome: GateOutcome): { doc: ProjectStateDoc; task: TaskCard; summary: VerificationSummary } {
    const at = this.clock();
    this.gates.push({
      ok: outcome.ok,
      lines: [...outcome.lines],
      ...(outcome.durationMs !== undefined ? { durationMs: outcome.durationMs } : {}),
      ...(outcome.commands ? { commands: [...outcome.commands] } : {}),
      at,
      taskId: this.task.id,
    });
    this.verification = { allPassed: outcome.ok, lines: [...outcome.lines] };

    if (!outcome.ok) {
      if (this.task.status === 'done') this.task = updateTaskStatus(this.task, 'blocked');
      else if (this.task.status === 'review' || this.task.status === 'verifying') this.task = updateTaskStatus(this.task, 'active');
    } else if (this.task.status === 'blocked' && this.snapshot.state === 'implement') {
      this.task = updateTaskStatus(this.task, 'active');
    }
    this.sync();
    return { doc: this.doc, task: this.card, summary: this.verificationSummary };
  }

  /**
   * Advances the orchestrator. VERIFY_PASS/REVIEW_PASS require a green gate result from this ledger;
   * a model saying "tests pass" is not evidence.
   */
  transition(event: OrchestratorEventType, context: TransitionContext = {}): {
    snapshot: OrchestratorSnapshot;
    doc: ProjectStateDoc;
    task: TaskCard;
    requiresHuman: boolean;
    transition: LedgerTransition;
  } {
    if ((event === 'VERIFY_PASS' || event === 'REVIEW_PASS') && !this.verification.allPassed) {
      throw new LocaError('VERIFICATION', `Cannot apply ${event}: no passing gate result has been recorded for ${this.task.id}.`, {
        details: { taskId: this.task.id, gates: this.gates.length },
      });
    }
    const result = this.orchestrator.transition(event, {
      ...context,
      verificationPassed: this.verification.allPassed,
    });
    const at = this.clock();
    const transition: LedgerTransition = {
      event,
      from: result.transition.from,
      to: result.transition.to,
      at,
      reason: result.transition.reason,
      requiresHuman: result.requiresHuman,
    };
    this.transitions.push(transition);

    const nextStatus = statusForState(result.transition.to, this.verification.allPassed);
    if (nextStatus) this.task = updateTaskStatus(this.task, nextStatus);
    this.task = { ...this.task, updatedAt: at };
    this.sync();
    return {
      snapshot: result.snapshot,
      doc: this.doc,
      task: this.card,
      requiresHuman: result.requiresHuman,
      transition,
    };
  }

  setTaskStatus(status: TaskStatus): { doc: ProjectStateDoc; task: TaskCard } {
    this.task = updateTaskStatus(this.task, status);
    this.sync();
    return { doc: this.doc, task: this.card };
  }

  /** Manual note and decision helpers keep user-authored content intact. */
  addNote(note: string): ProjectStateDoc {
    this.doc = addManualNote(this.doc, note);
    return this.doc;
  }

  addDecision(decision: string): ProjectStateDoc {
    this.doc = addDecision(this.doc, decision);
    return this.doc;
  }

  /** Explicit completion. Refuses when gates are red or the machine has not reached review. */
  complete(): { doc: ProjectStateDoc; task: TaskCard } {
    if (!this.verification.allPassed) {
      throw new LocaError('VERIFICATION', 'Refusing to mark the task done: the latest gate result is not green.', {
        details: { lines: this.verification.lines },
      });
    }
    const state = this.snapshot.state;
    if (!['verify', 'review', 'reflect', 'compact', 'commit', 'report'].includes(state)) {
      throw new LocaError('STATE_TRANSITION', `Refusing to complete from state ${state}; reach verification and review first.`);
    }
    this.task = updateTaskStatus(this.task, 'done');
    this.sync();
    return { doc: this.doc, task: this.card };
  }

  /** Prompt block for the local model: what is proven, what is not, what comes next. */
  toPrompt(): string {
    const state = this.snapshot;
    const lines = [
      `Task ${this.task.id}: ${this.task.goal}`,
      `Status: ${this.task.status} · Orchestrator: ${state.state} · Mode: ${this.task.mode}`,
      `Gates: ${this.verification.allPassed ? 'green' : 'not green'} (${this.gates.length} run(s))`,
      ...this.verification.lines.slice(0, 6).map((line) => `- ${line}`),
      'Acceptance criteria:',
      ...this.task.acceptanceCriteria.map((criterion) => `- [${this.verification.allPassed ? ' ' : ' '}] ${criterion}`),
      state.steering.length ? `Steering: ${state.steering.slice(-3).join(' | ')}` : '',
      this.doc.nextActions.length ? `Next: ${this.doc.nextActions.slice(0, 3).join(' | ')}` : '',
    ];
    return lines.filter(Boolean).join('\n');
  }

  private sync(): void {
    this.doc = syncFromTask(this.doc, this.task, this.verification, { updatedAt: this.clock() });
  }
}

function statusForState(state: string, gatesGreen: boolean): TaskStatus | null {
  switch (state) {
    case 'implement':
      return 'active';
    case 'verify':
      return 'verifying';
    case 'review':
      return 'review';
    case 'escalate':
      return 'escalated';
    case 'report':
      return gatesGreen ? 'done' : 'blocked';
    default:
      return null;
  }
}

export function summarizeLedger(ledger: ProjectLedger): string {
  const snapshot = ledger.snapshot;
  const verification = ledger.verificationSummary;
  return [
    `${snapshot.state} · ${ledger.card.status}`,
    `gates ${verification.allPassed ? 'green' : 'red'}`,
    `${ledger.transitionHistory.length} transition(s)`,
    `${ledger.gateHistory.length} gate run(s)`,
  ].join(' · ');
}
