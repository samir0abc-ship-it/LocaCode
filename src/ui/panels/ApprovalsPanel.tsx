import { ShieldCheck, ShieldX } from 'lucide-react';
import type { ApprovalRequest } from '../../shared/types';
import { Badge, Button, Empty, Panel, cn } from '../components';
import { CodeDiff } from '../CodeDiff';
import { locator } from '../navigation';

function riskTone(risk: ApprovalRequest['risk']): 'neutral' | 'good' | 'warn' | 'bad' | 'info' {
  if (risk === 'critical') return 'bad';
  if (risk === 'high') return 'warn';
  if (risk === 'medium') return 'info';
  return 'neutral';
}

export default function ApprovalsPanel({
  approvals,
  onDecide,
}: {
  approvals: ApprovalRequest[];
  onDecide: (id: string, approved: boolean) => Promise<void>;
  onRefresh?: () => void;
}) {
  const sorted = [...approvals].sort((a, b) => {
    const rank = (status: ApprovalRequest['status']) => (status === 'pending' ? 0 : status === 'approved' ? 1 : 2);
    return rank(a.status) - rank(b.status) || b.createdAt.localeCompare(a.createdAt);
  });
  const pendingItems = approvals.filter((item) => item.status === 'pending');
  const pending = pendingItems.length;

  return (
    <Panel
      title={`Changes${pending > 0 ? ` · ${pending} pending` : ''}`}
      subtitle="Read is automatic. Write, exec, destructive, network, deploy and model downloads require a decision."
      className="h-full"
    >
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <p className="flex flex-1 items-center gap-1 text-[9.5px] text-slate-600" {...locator('changes.autorefresh')}>
          Auto-refreshing · inline at the origin
        </p>
        {pending > 1 && (
          <>
            <Button
              size="xs"
              variant="primary"
              onClick={async () => {
                for (const item of pendingItems) await onDecide(item.id, true);
              }}
              {...locator('changes.approveAll')}
            >
              Approve all
            </Button>
            <Button
              size="xs"
              variant="danger"
              onClick={async () => {
                for (const item of pendingItems) await onDecide(item.id, false);
              }}
              {...locator('changes.rejectAll')}
            >
              Reject all
            </Button>
          </>
        )}
      </div>
      {sorted.length === 0 ? (
        <Empty
          title="No approvals yet"
          body="Requests appear here when the agent wants to write, run a command, fetch a model, or use the network."
        />
      ) : (
        <div className="space-y-2">
          {sorted.map((approval) => (
            <div
              key={approval.id}
              className={cn(
                'rounded-lg border p-2.5',
                approval.status === 'pending'
                  ? 'border-rose-500/25 bg-rose-500/[0.04]'
                  : approval.status === 'approved'
                    ? 'border-emerald-500/20 bg-emerald-500/[0.03]'
                    : 'border-ink-800 bg-ink-950/40',
              )}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={riskTone(approval.risk)} dot>
                  {approval.risk}
                </Badge>
                <Badge tone="neutral">{approval.tier}</Badge>
                <Badge tone={approval.status === 'approved' ? 'good' : approval.status === 'pending' ? 'warn' : 'bad'}>
                  {approval.status}
                </Badge>
                <span className="mono ml-auto text-[9px] text-slate-600">{approval.id}</span>
              </div>
              <p className="mt-1.5 text-[12px] font-medium text-slate-200">{approval.title}</p>
              <p className="mt-0.5 text-[11px] text-slate-500">{approval.detail}</p>
              {approval.command && (
                <pre className="mono mt-1.5 overflow-auto rounded-md border border-ink-800 bg-ink-950 p-2 text-[10px] text-slate-300">
                  {approval.command}
                </pre>
              )}
              {approval.diff && <CodeDiff diff={approval.diff} className="mt-1.5" />}
              {approval.status === 'pending' && (
                <div className="mt-2 flex gap-1.5">
                  <Button size="sm" variant="primary" onClick={() => void onDecide(approval.id, true)} {...locator('changes.approve')}>
                    <ShieldCheck size={12} /> Approve
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void onDecide(approval.id, false)} {...locator('changes.reject')}>
                    <ShieldX size={12} /> Reject
                  </Button>
                </div>
              )}
              {approval.decidedAt && <p className="mt-1 text-[9px] text-slate-600">decided {approval.decidedAt}</p>}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
