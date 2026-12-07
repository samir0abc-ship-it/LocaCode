import { LocaError } from '../errors';
import { nowIso, shortId } from '../util';
import type { ApprovalRequest, PermissionTier } from '../../shared/types';
import { classifyCommand, isAlwaysApproval, type CommandRisk } from './risk';

export interface PermissionPolicy {
  autoApproveWrite: boolean;
  autoApproveExec: boolean;
  allowNetwork: boolean;
}

export const SAFE_POLICY: PermissionPolicy = {
  autoApproveWrite: false,
  autoApproveExec: false,
  allowNetwork: false,
};

export type ApprovalListener = (approval: ApprovalRequest) => void;

export interface ApprovalInput {
  tier: PermissionTier;
  title: string;
  detail: string;
  diff?: string;
  command?: string;
  risk?: ApprovalRequest['risk'];
  taskId?: string;
}

/**
 * Approval queue. Read is automatic; write/exec are configurable but default to approval.
 * Destructive, deploy, network and model-download are NEVER auto-approved, regardless of policy.
 */
export class PermissionManager {
  private readonly approvals = new Map<string, ApprovalRequest>();
  private listeners: ApprovalListener[] = [];

  constructor(private policy: PermissionPolicy = SAFE_POLICY) {}

  setPolicy(policy: PermissionPolicy): void {
    // Destructive/network/deploy/model-download remain approval-only; requiresApproval enforces that
    // independently of these two convenience flags.
    this.policy = { ...policy };
  }

  getPolicy(): PermissionPolicy {
    return { ...this.policy };
  }

  onRequest(listener: ApprovalListener): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((item) => item !== listener);
    };
  }

  requiresApproval(tier: PermissionTier): boolean {
    if (tier === 'read') return false;
    if (tier === 'write') return !this.policy.autoApproveWrite;
    if (tier === 'exec') return !this.policy.autoApproveExec;
    return true;
  }

  request(input: ApprovalInput): ApprovalRequest {
    if (!this.requiresApproval(input.tier)) {
      const auto: ApprovalRequest = {
        id: shortId('ap'),
        tier: input.tier,
        title: input.title,
        detail: input.detail,
        ...(input.diff ? { diff: input.diff } : {}),
        ...(input.command ? { command: input.command } : {}),
        risk: input.risk ?? (isAlwaysApproval(input.tier) ? 'high' : 'low'),
        status: 'approved',
        createdAt: nowIso(),
        decidedAt: nowIso(),
        ...(input.taskId ? { taskId: input.taskId } : {}),
      };
      this.approvals.set(auto.id, auto);
      return auto;
    }
    const existing = Array.from(this.approvals.values()).find(
      (approval) =>
        approval.status === 'pending' &&
        approval.tier === input.tier &&
        approval.title === input.title &&
        approval.detail === input.detail,
    );
    if (existing) return existing;

    const approval: ApprovalRequest = {
      id: shortId('ap'),
      tier: input.tier,
      title: input.title,
      detail: input.detail,
      ...(input.diff ? { diff: input.diff } : {}),
      ...(input.command ? { command: input.command } : {}),
      risk: input.risk ?? (input.tier === 'destructive' || input.tier === 'deploy' ? 'critical' : 'medium'),
      status: 'pending',
      createdAt: nowIso(),
      ...(input.taskId ? { taskId: input.taskId } : {}),
    };
    this.approvals.set(approval.id, approval);
    for (const listener of this.listeners) listener(approval);
    return approval;
  }

  requestCommand(command: string, detail: string, taskId?: string): { approval: ApprovalRequest; risk: CommandRisk } {
    const risk = classifyCommand(command);
    const approval = this.request({
      tier: risk.tier,
      title: `Run command: ${command.length > 80 ? `${command.slice(0, 77)}…` : command}`,
      detail,
      command,
      risk: risk.risk,
      ...(taskId ? { taskId } : {}),
    });
    return { approval, risk };
  }

  requestWrite(path: string, diff: string, taskId?: string): ApprovalRequest {
    return this.request({
      tier: 'write',
      title: `Write ${path}`,
      detail: 'Review the diff before applying. Only the shown hunks will be written.',
      diff,
      risk: 'medium',
      ...(taskId ? { taskId } : {}),
    });
  }

  decide(id: string, approved: boolean): ApprovalRequest {
    const approval = this.approvals.get(id);
    if (!approval) throw new LocaError('NOT_FOUND', `Unknown approval ${id}.`);
    if (approval.status !== 'pending') {
      throw new LocaError('VALIDATION', `Approval ${id} is already ${approval.status}.`);
    }
    const next: ApprovalRequest = {
      ...approval,
      status: approved ? 'approved' : 'rejected',
      decidedAt: nowIso(),
    };
    this.approvals.set(id, next);
    return next;
  }

  assertApproved(id: string): ApprovalRequest {
    const approval = this.approvals.get(id);
    if (!approval) throw new LocaError('NOT_FOUND', `Unknown approval ${id}.`);
    if (approval.status !== 'approved') {
      throw new LocaError('APPROVAL_REQUIRED', `Approval ${id} is ${approval.status}; action blocked.`);
    }
    return approval;
  }

  list(): ApprovalRequest[] {
    return Array.from(this.approvals.values());
  }

  pending(): ApprovalRequest[] {
    return this.list().filter((approval) => approval.status === 'pending');
  }
}
