import { LocaError } from '../errors';
import { nowIso } from '../util';
import type {
  ApprovalRequest,
  OrchestratorEventType,
  OrchestratorSnapshot,
  OrchestratorState,
  OrchestratorTransition,
  ReasoningMode,
  TaskCard,
} from '../../shared/types';

const REPAIR_LIMIT = 3;
const REVIEW_LIMIT = 2;

export interface TransitionContext {
  task?: TaskCard;
  planReady?: boolean;
  approved?: boolean;
  verificationPassed?: boolean;
  reviewPassed?: boolean;
  gitAvailable?: boolean;
  note?: string;
}

export interface TransitionResult {
  snapshot: OrchestratorSnapshot;
  transition: OrchestratorTransition;
  requiresHuman: boolean;
}

/**
 * Deterministic orchestration. LLM output can only advance the machine through explicit events;
 * code owns the transition table, budgets and gates. Any state can be steered or escalated.
 */
export class Orchestrator {
  private snapshot: OrchestratorSnapshot;

  constructor(taskId: string, mode: ReasoningMode, at: string = nowIso()) {
    this.snapshot = {
      state: 'intake',
      taskId,
      mode,
      history: [],
      steering: [],
      repairAttempts: 0,
      reviewAttempts: 0,
      approvals: [],
      updatedAt: at,
    };
  }

  static restore(snapshot: OrchestratorSnapshot): Orchestrator {
    const instance = new Orchestrator(snapshot.taskId, snapshot.mode, snapshot.updatedAt);
    instance.snapshot = { ...snapshot, history: [...snapshot.history], steering: [...snapshot.steering] };
    return instance;
  }

  get(): OrchestratorSnapshot {
    return { ...this.snapshot, history: [...this.snapshot.history], steering: [...this.snapshot.steering] };
  }

  addApproval(approval: ApprovalRequest): void {
    this.snapshot = {
      ...this.snapshot,
      approvals: [...this.snapshot.approvals.filter((item) => item.id !== approval.id), approval],
      updatedAt: nowIso(),
    };
  }

  resolveApproval(id: string, status: 'approved' | 'rejected'): void {
    this.snapshot = {
      ...this.snapshot,
      approvals: this.snapshot.approvals.map((approval) =>
        approval.id === id ? { ...approval, status, decidedAt: nowIso() } : approval,
      ),
      updatedAt: nowIso(),
    };
  }

  steer(note: string): OrchestratorSnapshot {
    const trimmed = note.trim();
    if (!trimmed) throw new LocaError('VALIDATION', 'Steering note cannot be empty.');
    this.snapshot = {
      ...this.snapshot,
      steering: [...this.snapshot.steering, trimmed],
      history: [
        ...this.snapshot.history,
        {
          from: this.snapshot.state,
          event: 'STEER',
          to: this.snapshot.state,
          reason: trimmed,
          at: nowIso(),
        },
      ],
      updatedAt: nowIso(),
    };
    return this.get();
  }

  canTransition(event: OrchestratorEventType): boolean {
    return this.nextState(this.snapshot.state, event, {}) !== null;
  }

  transition(event: OrchestratorEventType, context: TransitionContext = {}): TransitionResult {
    const from = this.snapshot.state;
    const to = this.nextState(from, event, context);
    if (!to) {
      throw new LocaError(
        'STATE_TRANSITION',
        `Event ${event} is not valid in state ${from}.`,
        { details: { state: from, event } },
      );
    }

    let repairAttempts = this.snapshot.repairAttempts;
    let reviewAttempts = this.snapshot.reviewAttempts;
    let requiresHuman = false;
    let reason = context.note ?? defaultReason(event, to);

    if (event === 'VERIFY_FAIL' || event === 'REVIEW_FAIL') {
      if (event === 'VERIFY_FAIL') repairAttempts += 1;
      else reviewAttempts += 1;
      const overLimit = repairAttempts > REPAIR_LIMIT || reviewAttempts > REVIEW_LIMIT;
      if (overLimit) {
        requiresHuman = true;
        reason = `${reason} (bounded attempts exhausted: repairs=${repairAttempts}, reviews=${reviewAttempts})`;
      }
    }

    if (event === 'ESCALATE') requiresHuman = true;
    if (to === 'escalate') requiresHuman = true;

    let nextState: OrchestratorState = to;
    if (requiresHuman && to === 'implement' && (event === 'VERIFY_FAIL' || event === 'REVIEW_FAIL')) {
      nextState = 'escalate';
    }
    if (from === 'commit' && context.gitAvailable === false) {
      // Git is a soft gate: record the skip and continue to report.
      nextState = 'report';
      reason = 'Git is unavailable; checkpoint skipped (reported, not hidden).';
      event = 'COMMIT_SKIP';
    }

    const transition: OrchestratorTransition = {
      from,
      event,
      to: nextState,
      reason,
      at: nowIso(),
    };
    this.snapshot = {
      ...this.snapshot,
      state: nextState,
      repairAttempts,
      reviewAttempts,
      history: [...this.snapshot.history, transition],
      updatedAt: transition.at,
    };
    return { snapshot: this.get(), transition, requiresHuman };
  }

  private nextState(
    state: OrchestratorState,
    event: OrchestratorEventType,
    context: TransitionContext,
  ): OrchestratorState | null {
    if (event === 'MANUAL_COMPACT') return 'compact';
    if (event === 'ESCALATE') return 'escalate';
    if (event === 'STEER') return state;

    switch (state) {
      case 'intake':
        if (event === 'START') return this.snapshot.mode === 'fast' ? 'plan' : 'research';
        if (event === 'RESUME') return 'intake';
        return null;
      case 'research':
        if (event === 'RESEARCH_DONE') return 'plan';
        return null;
      case 'plan':
        if (event === 'PLAN_READY') {
          if (!context.planReady && this.snapshot.mode === 'deep') {
            throw new LocaError('STATE_TRANSITION', 'Deep mode requires an explicit plan before approval.');
          }
          return 'approve';
        }
        if (event === 'APPROVED') return 'approve';
        return null;
      case 'approve':
        if (event === 'APPROVED') {
          if (this.snapshot.mode !== 'fast' && context.planReady === false) {
            throw new LocaError('STATE_TRANSITION', 'Cannot approve without a plan in balanced/deep mode.');
          }
          return 'implement';
        }
        if (event === 'REJECTED') return 'plan';
        return null;
      case 'implement':
        if (event === 'IMPLEMENT_DONE') return 'verify';
        return null;
      case 'verify':
        if (event === 'VERIFY_PASS') return 'review';
        if (event === 'VERIFY_FAIL') {
          return this.snapshot.repairAttempts + 1 > REPAIR_LIMIT ? 'escalate' : 'implement';
        }
        return null;
      case 'review':
        if (event === 'REVIEW_PASS') return 'reflect';
        if (event === 'REVIEW_FAIL') {
          return this.snapshot.reviewAttempts + 1 > REVIEW_LIMIT ? 'escalate' : 'implement';
        }
        return null;
      case 'reflect':
        if (event === 'REFLECT_DONE') return 'compact';
        if (event === 'COMPACTED') return 'commit';
        return null;
      case 'compact':
        if (event === 'COMPACTED') return 'commit';
        return null;
      case 'commit':
        if (event === 'COMMIT_DONE' || event === 'COMMIT_SKIP') return 'report';
        return null;
      case 'report':
        if (event === 'REPORTED') return 'report';
        return null;
      case 'escalate':
        if (event === 'RESUME') return 'intake';
        return null;
      default:
        return null;
    }
  }
}

function defaultReason(event: OrchestratorEventType, to: OrchestratorState): string {
  return `${event} → ${to}`;
}

export const ORCHESTRATOR_LIMITS = { repair: REPAIR_LIMIT, review: REVIEW_LIMIT } as const;
