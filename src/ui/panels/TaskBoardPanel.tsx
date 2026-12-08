import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  ClipboardList,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { TaskGateResponse, TaskView } from '../../shared/ipc';
import type {
  ApprovalRequest,
  OrchestratorEventType,
  OrchestratorSnapshot,
  OrchestratorState,
  ReasoningMode,
  TaskCard,
  TaskStatus,
} from '../../shared/types';
import { Orchestrator } from '../../core/orchestrator/stateMachine';
import { Badge, Button, Empty, Field, Notice, Panel, Spinner, cn, inputClass } from '../components';
import { locator } from '../navigation';

/** Only transitions the deterministic state machine actually accepts from the current state. */
function canRun(state: string, event: OrchestratorEventType, mode: ReasoningMode): boolean {
  try {
    const probe = Orchestrator.restore({
      taskId: 'probe',
      mode,
      state: state as OrchestratorState,
      history: [],
      steering: [],
      repairAttempts: 0,
      reviewAttempts: 0,
      approvals: [],
      updatedAt: new Date(0).toISOString(),
    } as OrchestratorSnapshot);
    return probe.canTransition(event);
  } catch {
    // A guard such as "deep mode needs an explicit plan" means the event is legal but conditional.
    return true;
  }
}

const STATUS_TONE: Record<TaskStatus, 'neutral' | 'good' | 'warn' | 'bad' | 'info' | 'accent'> = {
  draft: 'neutral',
  active: 'accent',
  blocked: 'bad',
  verifying: 'info',
  review: 'info',
  done: 'good',
  escalated: 'warn',
  abandoned: 'neutral',
};

const EVENTS: Array<{ id: OrchestratorEventType; label: string }> = [
  { id: 'START', label: 'Start' },
  { id: 'RESEARCH_DONE', label: 'Research done' },
  { id: 'PLAN_READY', label: 'Plan ready' },
  { id: 'APPROVED', label: 'Approved' },
  { id: 'IMPLEMENT_DONE', label: 'Implement done' },
  { id: 'VERIFY_PASS', label: 'Verify pass' },
  { id: 'VERIFY_FAIL', label: 'Verify fail' },
  { id: 'REVIEW_PASS', label: 'Review pass' },
  { id: 'REVIEW_FAIL', label: 'Review fail' },
  { id: 'REFLECT_DONE', label: 'Reflect done' },
  { id: 'COMPACTED', label: 'Compacted' },
  { id: 'COMMIT_DONE', label: 'Commit done' },
  { id: 'COMMIT_SKIP', label: 'Commit skip' },
  { id: 'REPORTED', label: 'Reported' },
  { id: 'ESCALATE', label: 'Escalate' },
  { id: 'RESUME', label: 'Resume' },
];

const FLOW: Array<{ state: string; label: string }> = [
  { state: 'intake', label: 'Intake' },
  { state: 'research', label: 'Research' },
  { state: 'plan', label: 'Plan' },
  { state: 'approve', label: 'Approve' },
  { state: 'implement', label: 'Implement' },
  { state: 'verify', label: 'Verify' },
  { state: 'review', label: 'Review' },
  { state: 'reflect', label: 'Reflect' },
  { state: 'report', label: 'Report' },
];

export default function TaskBoardPanel({
  mode,
  onApprovalsChanged,
}: {
  mode: ReasoningMode;
  onApprovalsChanged: () => void;
}) {
  const api = window.locacode;
  const [views, setViews] = useState<TaskView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [goal, setGoal] = useState('');
  const [criteria, setCriteria] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'info' | 'warn' | 'good' | 'bad'; text: string } | null>(null);
  const [pendingGate, setPendingGate] = useState<{ taskId: string; approval: ApprovalRequest } | null>(null);
  const [pendingState, setPendingState] = useState<{ taskId: string; approval: ApprovalRequest; content: string } | null>(null);
  const [menu, setMenu] = useState<'actions' | 'advance' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const refresh = async () => {
    if (!api) return;
    const next = await api.tasks.list();
    setViews(next);
    setSelectedId((current) => current ?? next[0]?.task.id ?? null);
  };

  useEffect(() => {
    void refresh();
  }, [api]);

  const selected = useMemo(() => views.find((view) => view.task.id === selectedId) ?? views[0] ?? null, [views, selectedId]);

  const create = async () => {
    if (!api || !goal.trim()) return;
    setBusy(true);
    try {
      const task: TaskCard = await api.tasks.create({
        goal: goal.trim(),
        acceptanceCriteria: criteria
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
        mode,
      });
      setGoal('');
      setCriteria('');
      setCreating(false);
      setSelectedId(task.id);
      setMessage({ tone: 'good', text: `Created ${task.id}. Start it to move through research → plan → implement.` });
      await refresh();
    } catch (error) {
      setMessage({ tone: 'bad', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const advance = async (taskId: string, event: OrchestratorEventType) => {
    if (!api) return;
    setBusy(true);
    try {
      const result = await api.tasks.advance(taskId, event);
      setMessage({
        tone: result.requiresHuman ? 'warn' : 'info',
        text: `${event} → ${result.state}${result.requiresHuman ? ' (human decision required)' : ''}`,
      });
      await refresh();
    } catch (error) {
      setMessage({ tone: 'bad', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const runGates = async (taskId: string) => {
    if (!api) return;
    setBusy(true);
    try {
      const response: TaskGateResponse = await api.tasks.gates(taskId);
      if (response.approvalRequired && response.approval) {
        setPendingGate({ taskId, approval: response.approval });
        onApprovalsChanged();
        setMessage({ tone: 'warn', text: 'Gate run needs approval. Approve it here, or from the Approvals panel.' });
      } else {
        setMessage({
          tone: response.ok ? 'good' : 'bad',
          text: response.ok ? `Gates passed: ${response.lines.join(' · ')}` : `Gates failed: ${response.lines.join(' · ')}`,
        });
      }
      await refresh();
    } catch (error) {
      setMessage({ tone: 'bad', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const approveAndRunGates = async () => {
    if (!api || !pendingGate) return;
    setBusy(true);
    try {
      const current = (await api.permissions.list()).find((item) => item.id === pendingGate.approval.id);
      if (current?.status === 'pending') {
        await api.permissions.decide(pendingGate.approval.id, true);
        onApprovalsChanged();
      } else if (current && current.status !== 'approved') {
        setMessage({ tone: 'bad', text: `Approval is ${current.status}. Gates were not run.` });
        setPendingGate(null);
        return;
      }
      const response = await api.tasks.gates(pendingGate.taskId, pendingGate.approval.id);
      setMessage({
        tone: response.ok ? 'good' : 'bad',
        text: response.ok ? `Gates passed: ${response.lines.join(' · ')}` : `Gates failed: ${response.lines.join(' · ')}`,
      });
      setPendingGate(null);
      await refresh();
    } catch (error) {
      setMessage({ tone: 'bad', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const requestStateSave = async (taskId: string) => {
    if (!api) return;
    const content = await api.tasks.proposedState(taskId);
    const approval = await api.permissions.request({
      tier: 'write',
      title: 'Update ProjectState.md from the task ledger',
      detail: 'Only gate-verified work is marked done. Review the full ledger before writing.',
      diff: content,
    });
    setPendingState({ taskId, approval, content });
    onApprovalsChanged();
  };

  const approveStateSave = async () => {
    if (!api || !pendingState) return;
    setBusy(true);
    try {
      const current = (await api.permissions.list()).find((item) => item.id === pendingState.approval.id);
      if (current?.status === 'pending') {
        await api.permissions.decide(pendingState.approval.id, true);
        onApprovalsChanged();
      } else if (current && current.status !== 'approved') {
        setMessage({ tone: 'bad', text: `Approval is ${current.status}. ProjectState.md was not written.` });
        setPendingState(null);
        return;
      }
      await api.tasks.saveState(pendingState.taskId, pendingState.approval.id);
      setMessage({ tone: 'good', text: 'ProjectState.md written from verified ledger state.' });
      setPendingState(null);
      await refresh();
    } catch (error) {
      setMessage({ tone: 'bad', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (taskId: string) => {
    if (!api) return;
    await api.tasks.remove(taskId);
    if (selectedId === taskId) setSelectedId(null);
    await refresh();
  };

  const setStatus = async (taskId: string, status: TaskStatus) => {
    if (!api) return;
    await api.tasks.setStatus(taskId, status);
    await refresh();
  };

  const currentIndex = selected ? FLOW.findIndex((step) => step.state === selected.state) : -1;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto">
      <div className="flex min-h-[170px] shrink-0 flex-col gap-2">
        <Panel
          title="Tasks"
          subtitle="Every task carries a state machine and a gate ledger."
          actions={
            <Button size="sm" variant="ghost" onClick={() => void refresh()} title="Refresh tasks" {...locator('tasks.refresh')}>
              <RefreshCw size={12} />
            </Button>
          }
          className="min-h-0 flex-1"
          bodyClassName="flex min-h-0 flex-col gap-2 p-2"
        >
          <Button variant="primary" size="sm" onClick={() => setCreating((value) => !value)} {...locator('tasks.new')}>
            <Plus size={13} /> New task
          </Button>

          {creating && (
            <div className="space-y-2 rounded-lg border border-ink-700 bg-ink-950/60 p-2.5">
              <Field label="Goal">
                <textarea
                  value={goal}
                  onChange={(event) => setGoal(event.target.value)}
                  rows={2}
                  placeholder="Add a health endpoint that reports build version"
                  className={cn(inputClass, 'resize-none')}
                />
              </Field>
              <Field label="Acceptance criteria" hint="One per line. Defaults to a single verified-change criterion.">
                <textarea
                  value={criteria}
                  onChange={(event) => setCriteria(event.target.value)}
                  rows={3}
                  placeholder={'GET /health returns 200\nResponse includes version'}
                  className={cn(inputClass, 'resize-none')}
                />
              </Field>
              <div className="flex gap-1.5">
                <Button variant="primary" size="sm" onClick={() => void create()} disabled={busy || !goal.trim()}>
                  {busy ? <Spinner /> : <Plus size={12} />} Create
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setCreating(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 space-y-1.5 overflow-auto">
            {views.length === 0 ? (
              <Empty title="No tasks yet" body="Create a task card so the work has acceptance criteria and a gate ledger." />
            ) : (
              views.map((view) => (
                <button
                  key={view.task.id}
                  onClick={() => setSelectedId(view.task.id)}
                  className={cn(
                    'w-full rounded-lg border px-2.5 py-2 text-left transition',
                    selected?.task.id === view.task.id
                      ? 'border-accent-500/40 bg-accent-500/[0.07]'
                      : 'border-ink-800 bg-ink-950/40 hover:border-ink-700',
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <Badge tone={STATUS_TONE[view.task.status]} dot>
                      {view.task.status}
                    </Badge>
                    <span className="mono ml-auto text-[9px] text-slate-600">{view.task.id}</span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-300">{view.task.goal}</p>
                  <p className="mt-1 text-[9px] uppercase tracking-wide text-slate-600">
                    {view.state} · {view.gates.length} gate run(s)
                  </p>
                </button>
              ))
            )}
          </div>
        </Panel>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2">
        {message && (
          <Notice tone={message.tone} onDismiss={() => setMessage(null)}>
            {message.text}
          </Notice>
        )}

        {confirmDelete && selected && (
          <Notice tone="bad" title="Delete this task?" onDismiss={() => setConfirmDelete(false)}>
            <p className="mt-1">The task card and its gate ledger are removed. ProjectState.md is not touched.</p>
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  setConfirmDelete(false);
                  void remove(selected.task.id);
                }}
                {...locator('tasks.delete.confirm')}
              >
                <Trash2 size={12} /> Delete task
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
            </div>
          </Notice>
        )}

        {pendingGate && (
          <Notice tone="warn" title="Verification gates need approval">
            <p className="mono mt-1 break-all text-[10px]">{pendingGate.approval.command}</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void approveAndRunGates()} disabled={busy} {...locator('tasks.notice.approve')}>
                <ShieldCheck size={12} /> Approve &amp; run gates
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPendingGate(null)}>
                Dismiss
              </Button>
            </div>
          </Notice>
        )}

        {pendingState && (
          <Notice tone="warn" title="Approve ProjectState.md write">
            <p className="mt-1">Only gate-verified items are checked. Review the ledger below, then approve.</p>
            <pre className="mono mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded border border-ink-800 bg-ink-950 p-2 text-[10px] text-slate-300">
              {pendingState.content}
            </pre>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void approveStateSave()} disabled={busy}>
                <ShieldCheck size={12} /> Approve & write
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPendingState(null)}>
                Cancel
              </Button>
            </div>
          </Notice>
        )}

        {!selected ? (
          <Panel title="Task detail" className="min-h-0 flex-1">
            <Empty title="Select a task" body="Task detail shows the state machine, acceptance criteria, gate history and the derived ProjectState." />
          </Panel>
        ) : (
          <>
            <Panel
              title={selected.task.goal}
              subtitle={`${selected.task.id} · mode ${selected.task.mode} · ${selected.task.blastRadius.estimate} blast radius`}
              className="shrink-0"
              actions={
                <div className="relative">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setMenu(menu === 'actions' ? null : 'actions')}
                    {...locator('tasks.actions.menu')}
                  >
                    Actions <ChevronDown size={11} />
                  </Button>
                  {menu === 'actions' && (
                    <div className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-ink-700 bg-ink-900 p-1 shadow-panel">
                      <button
                        onClick={() => {
                          setMenu(null);
                          void runGates(selected.task.id);
                        }}
                        className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] text-slate-300 hover:bg-ink-800"
                        {...locator('tasks.actions.gates')}
                      >
                        <Play size={11} /> Run gates
                      </button>
                      <button
                        onClick={() => {
                          setMenu(null);
                          void requestStateSave(selected.task.id);
                        }}
                        className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] text-slate-300 hover:bg-ink-800"
                        {...locator('tasks.actions.ledger')}
                      >
                        <ClipboardList size={11} /> Write ledger
                      </button>
                      <button
                        onClick={() => {
                          setMenu(null);
                          setConfirmDelete(true);
                        }}
                        title="Delete this task (asks again)"
                        className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-[11px] text-rose-300 hover:bg-rose-500/10"
                        {...locator('tasks.actions.delete')}
                      >
                        <Trash2 size={11} /> Delete…
                      </button>
                    </div>
                  )}
                </div>
              }
            >
              <div className="flex flex-wrap items-center gap-1">
                {FLOW.map((step, index) => {
                  const reached = currentIndex >= index;
                  const active = selected.state === step.state;
                  return (
                    <div key={step.state} className="flex items-center gap-1">
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px]',
                          active
                            ? 'border-accent-500/50 bg-accent-500/10 text-accent-300'
                            : reached
                              ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-300/80'
                              : 'border-ink-800 text-slate-600',
                        )}
                      >
                        {active ? <Circle size={8} className="fill-current" /> : reached ? <Check size={9} /> : null}
                        {step.label}
                      </span>
                      {index < FLOW.length - 1 && <ArrowRight size={9} className="text-slate-700" />}
                    </div>
                  );
                })}
              </div>

              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <div className="rounded-lg border border-ink-800 bg-ink-950/50 p-2.5">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Acceptance criteria</p>
                  <ul className="space-y-1">
                    {selected.task.acceptanceCriteria.map((criterion, index) => (
                      <li key={index} className="flex items-start gap-1.5 text-[11px] text-slate-300">
                        <Circle size={8} className="mt-1 shrink-0 text-slate-600" />
                        {criterion}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-lg border border-ink-800 bg-ink-950/50 p-2.5">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Transitions</p>
                  {selected.transitions.length === 0 ? (
                    <p className="text-[11px] text-slate-600">No transitions yet.</p>
                  ) : (
                    <ul className="space-y-0.5">
                      {selected.transitions.slice(-6).reverse().map((transition, index) => (
                        <li key={index} className="mono text-[10px] text-slate-400">
                          <span className="text-accent-300">{transition.event}</span> {transition.from} → {transition.to}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setMenu(menu === 'advance' ? null : 'advance')}
                    disabled={busy}
                    {...locator('tasks.advance.menu')}
                  >
                    Advance state <ChevronDown size={11} />
                  </Button>
                  {menu === 'advance' && (
                    <div className="absolute left-0 z-20 mt-1 w-52 rounded-lg border border-ink-700 bg-ink-900 p-1 shadow-panel">
                      {EVENTS.filter((event) => canRun(selected.state, event.id, selected.task.mode)).map((event) => (
                        <button
                          key={event.id}
                          onClick={() => {
                            setMenu(null);
                            void advance(selected.task.id, event.id);
                          }}
                          disabled={busy}
                          className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-slate-300 hover:bg-ink-800 disabled:opacity-40"
                        >
                          <ArrowRight size={10} className="text-slate-600" /> {event.label}
                        </button>
                      ))}
                      {EVENTS.filter((event) => canRun(selected.state, event.id, selected.task.mode)).length === 0 && (
                        <p className="px-2 py-1.5 text-[10.5px] text-slate-500">No valid transitions from {selected.state}.</p>
                      )}
                      <p className="border-t border-ink-800 px-2 py-1 text-[9px] text-slate-600">
                        {EVENTS.length} events exist; only valid ones are listed.
                      </p>
                    </div>
                  )}
                </div>

                <label className="flex items-center gap-1.5 text-[10px] text-slate-600">
                  Status
                  <select
                    value={selected.task.status}
                    onChange={(event) => void setStatus(selected.task.id, event.target.value as TaskStatus)}
                    className={cn(inputClass, 'h-6 w-24 py-0 text-[10.5px]')}
                    {...locator('tasks.status.select')}
                  >
                    {(['draft', 'active', 'blocked', 'verifying', 'review', 'done', 'escalated', 'abandoned'] as TaskStatus[]).map((status) => (
                      <option key={status} value={status}>
                        {status}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </Panel>

            <Panel
              title="Gate history"
              subtitle="A task can only reach verify/review pass when the latest gate run is green."
              className="min-h-0"
            >
              {selected.gates.length === 0 ? (
                <Empty title="No gate runs" body="Run gates to record real lint/typecheck/test output. Model confidence is not evidence." />
              ) : (
                <div className="space-y-1.5">
                  {[...selected.gates].reverse().map((gate, index) => (
                    <div
                      key={index}
                      className={cn(
                        'rounded-lg border px-2.5 py-2',
                        gate.ok ? 'border-emerald-500/25 bg-emerald-500/[0.05]' : 'border-rose-500/25 bg-rose-500/[0.05]',
                      )}
                    >
                      <div className="flex items-center gap-2">
                        {gate.ok ? <CheckCircle2 size={12} className="text-emerald-400" /> : <XCircle size={12} className="text-rose-400" />}
                        <span className="text-[11px] font-medium text-slate-200">{gate.ok ? 'Green' : 'Red'}</span>
                        <span className="mono ml-auto text-[9px] text-slate-600">{gate.at}</span>
                      </div>
                      <ul className="mt-1 space-y-0.5">
                        {gate.lines.map((line, lineIndex) => (
                          <li key={lineIndex} className="mono text-[10px] leading-relaxed text-slate-400">
                            {line}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}
