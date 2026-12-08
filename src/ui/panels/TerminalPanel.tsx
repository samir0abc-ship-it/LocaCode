import { useEffect, useRef, useState } from 'react';
import { GitBranch, Play, ShieldCheck, Trash2 } from 'lucide-react';
import type { ProjectSummary } from '../../shared/ipc';
import type { ApprovalRequest } from '../../shared/types';
import { classifyCommand } from '../../core/permissions/risk';
import { Badge, Button, Empty, IconButton, Notice, Panel, Spinner } from '../components';
import TerminalConsole from '../TerminalConsole';
import { locator } from '../navigation';

interface Output {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export default function TerminalPanel({
  project,
  onApprovalsChanged,
}: {
  project: ProjectSummary | null;
  onApprovalsChanged: () => void;
}) {
  const api = window.locacode;
  const [command, setCommand] = useState('');
  const [pending, setPending] = useState<{ command: string; approval: ApprovalRequest } | null>(null);
  const [outputs, setOutputs] = useState<Output[]>([]);
  const [git, setGit] = useState<{
    available: boolean;
    version?: string;
    reason?: string;
    isRepo?: boolean;
    branch?: string;
    changed?: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState('');
  const activeRun = useRef<string | null>(null);

  useEffect(() => {
    if (!api || !project) return;
    void api.terminal.gitStatus().then(setGit).catch(() => setGit(null));
  }, [api, project?.root]);

  useEffect(() => {
    if (!api) return;
    return api.terminal.onStream((payload) => {
      if (activeRun.current && payload.runId !== activeRun.current) return;
      setLive((current) => `${current}${payload.chunk}`);
    });
  }, [api]);

  const requestRun = async () => {
    if (!api || !command.trim()) return;
    const risk = classifyCommand(command);
    const approval = await api.permissions.request({
      tier: risk.tier,
      title: `Run command: ${command}`,
      detail: `Risk: ${risk.risk}. Categories: ${risk.categories.join(', ') || 'none'}. Output is redacted before display.`,
      command,
    });
    setPending({ command, approval });
    onApprovalsChanged();
  };

  const execute = async (cmd: string, approvalId: string) => {
    if (!api) return;
    const runId = `run_${Date.now()}`;
    activeRun.current = runId;
    setLive(`$ ${cmd}\n`);
    const result = await api.terminal.run(cmd, approvalId, runId);
    activeRun.current = null;
    setOutputs((current) => [result, ...current]);
    setPending(null);
    setCommand('');
  };

  const approveAndRun = async () => {
    if (!api || !pending) return;
    setBusy(true);
    try {
      await api.permissions.decide(pending.approval.id, true);
      onApprovalsChanged();
      await execute(pending.command, pending.approval.id);
    } catch (error) {
      setOutputs((current) => [
        { command: pending.command, exitCode: 1, stdout: '', stderr: (error as Error).message, durationMs: 0, timedOut: false },
        ...current,
      ]);
    } finally {
      setBusy(false);
    }
  };

  const checkAndRun = async () => {
    if (!api || !pending) return;
    const approvals = await api.permissions.list();
    const current = approvals.find((item) => item.id === pending.approval.id);
    if (current?.status !== 'approved') {
      setOutputs((existing) => [
        {
          command: pending.command,
          exitCode: 1,
          stdout: '',
          stderr: `Approval is ${current?.status ?? 'missing'}. Approve it in the Approvals panel first.`,
          durationMs: 0,
          timedOut: false,
        },
        ...existing,
      ]);
      return;
    }
    setBusy(true);
    try {
      await execute(pending.command, pending.approval.id);
    } finally {
      setBusy(false);
    }
  };

  if (!project) {
    return (
      <Panel title="Terminal" className="h-full">
        <Empty title="No project open" body="The terminal runs inside the opened project folder only, after explicit approval." />
      </Panel>
    );
  }

  const risk = command.trim() ? classifyCommand(command) : null;
  const consoleText = live || (outputs[0] ? `${outputs[0].stdout}${outputs[0].stderr ? `\n${outputs[0].stderr}` : ''}` : '');

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <Panel
        title="Terminal"
        subtitle="Approval-gated · timeout-bounded · output redacted · streamed to a read-only console"
        className="min-h-0 flex-1"
        bodyClassName="flex min-h-0 flex-col gap-2 p-2.5"
        actions={
          <IconButton label="Clear output" onClick={() => { setOutputs([]); setLive(''); }} {...locator('terminal.clear')}>
            <Trash2 size={12} />
          </IconButton>
        }
      >
        <div className="flex gap-1.5">
          <div className="relative flex-1">
            <span className="mono pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-accent-500">$</span>
            <input
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !busy) void requestRun();
              }}
              placeholder="npm test"
              className="mono focus-ring w-full rounded-lg border border-ink-700 bg-ink-950 py-1.5 pl-6 pr-2 text-[11px] text-slate-100 placeholder:text-slate-600"
            />
          </div>
          <Button variant="primary" size="sm" onClick={() => void requestRun()} disabled={!command.trim() || busy}>
            <Play size={12} /> Request
          </Button>
        </div>

        {risk && (
          <div className="flex flex-wrap gap-1">
            <Badge tone={risk.risk === 'critical' ? 'bad' : risk.risk === 'high' ? 'warn' : 'info'}>
              {risk.tier} · {risk.risk}
            </Badge>
            {risk.categories.map((category) => (
              <Badge key={category} tone="neutral">
                {category}
              </Badge>
            ))}
          </div>
        )}

        {pending && (
          <Notice tone="warn" title={`Approval required: ${pending.command}`}>
            <p>{pending.approval.detail}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button size="sm" variant="primary" onClick={() => void approveAndRun()} disabled={busy} {...locator('terminal.approval.approve')}>
                <ShieldCheck size={12} /> Approve & run
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void checkAndRun()} disabled={busy} {...locator('terminal.approval.check')}>
                Check approval &amp; run
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPending(null)} {...locator('terminal.approval.dismiss')}>
                Dismiss
              </Button>
            </div>
          </Notice>
        )}

        <TerminalConsole text={consoleText} className="min-h-0 flex-1" />

        {outputs.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[10px] text-slate-500" {...locator('terminal.history')}>
            {outputs.slice(0, 6).map((output, index) => (
              <button
                key={`${output.command}-${index}`}
                onClick={() => setLive(`${output.stdout}${output.stderr ? `\n${output.stderr}` : ''}`)}
                className="mono flex items-center gap-1 rounded border border-ink-800 px-1.5 py-0.5 hover:border-ink-600 hover:text-slate-300"
                title={`${output.command} · ${Math.round(output.durationMs)}ms`}
              >
                <Badge tone={output.exitCode === 0 ? 'good' : 'bad'}>{output.timedOut ? 'timeout' : output.exitCode}</Badge>
                <span className="max-w-[160px] truncate">{output.command}</span>
              </button>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Git" className="min-h-[120px] shrink-0" bodyClassName="space-y-2 p-2.5">
        {!git ? (
          <Spinner />
        ) : !git.available ? (
          <Notice tone="warn" title="Git unavailable">
            {git.reason ?? 'Git is not installed or not on PATH.'} No checkpoint will be claimed.
          </Notice>
        ) : !git.isRepo ? (
          <Notice tone="info" title="Not a Git repository">
            {git.reason ?? 'The opened folder is not a repo.'}
          </Notice>
        ) : (
          <>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-300">
              <GitBranch size={12} className="text-accent-400" /> {git.branch ?? 'detached'}
            </div>
            {git.changed && git.changed.length > 0 ? (
              <ul className="space-y-0.5">
                {git.changed.slice(0, 60).map((path) => (
                  <li key={path} className="mono truncate text-[10px] text-rose-300/80">
                    {path}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-emerald-300">Working tree clean.</p>
            )}
            <p className="mono text-[10px] text-slate-600">{git.version}</p>
          </>
        )}
      </Panel>
    </div>
  );
}
