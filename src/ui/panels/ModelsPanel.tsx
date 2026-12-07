import { useEffect, useState } from 'react';
import { Play, RotateCw, ShieldCheck } from 'lucide-react';
import type { ModelCatalogEntry } from '../../shared/types';
import type { ModelConsoleResponse } from '../../shared/ipc';
import { Badge, Button, Empty, Notice, Panel, Spinner } from '../components';

const QUICK = [
  { label: 'recommend', command: '/model recommend' },
  { label: 'list', command: '/model list' },
  { label: 'doctor', command: '/model doctor' },
  { label: 'search qwen3 coder', command: '/model search qwen3 coder' },
];

function gigabytes(bytes: number): string {
  return bytes > 0 ? `${(bytes / 1e9).toFixed(1)} GB` : 'unknown';
}

export default function ModelsPanel({ onApprovalsChanged }: { onApprovalsChanged: () => void }) {
  const api = window.locacode;
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [input, setInput] = useState('/model recommend');
  const [lines, setLines] = useState<string[]>([]);
  const [pending, setPending] = useState<{ input: string; response: ModelConsoleResponse } | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!api) return;
    setModels(await api.models.list());
  };

  useEffect(() => {
    void refresh();
  }, [api]);

  const run = async (command = input, approvalId?: string) => {
    if (!api) return;
    setBusy(true);
    try {
      const response = await api.models.execute(command, approvalId);
      setLines(response.lines);
      setPending(response.approvalRequired && response.approval ? { input: command, response } : null);
      if (response.approvalRequired) onApprovalsChanged();
      await refresh();
    } catch (error) {
      setLines([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  };

  const approveAndRetry = async () => {
    if (!api || !pending?.response.approval) return;
    const approval = pending.response.approval;
    const current = (await api.permissions.list()).find((item) => item.id === approval.id);
    if (current && current.status !== 'pending' && current.status !== 'approved') {
      setLines([`Approval is ${current.status}. Nothing was downloaded.`]);
      setPending(null);
      return;
    }
    if (current?.status === 'pending') {
      await api.permissions.decide(approval.id, true);
      onApprovalsChanged();
    }
    await run(pending.input, approval.id);
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_420px] gap-4">
      <Panel
        title="Model Command Console"
        subtitle="Pull, import, verify and assign any compatible GGUF. Names are resolved from the registry; nothing is guessed."
        className="min-h-0"
        bodyClassName="flex min-h-0 flex-col gap-3"
      >
        <div className="flex flex-wrap gap-1.5">
          {QUICK.map((item) => (
            <Button key={item.label} size="sm" variant="ghost" onClick={() => void run(item.command)} disabled={busy}>
              {item.label}
            </Button>
          ))}
        </div>

        <div className="flex gap-2">
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void run();
            }}
            className="focus-ring mono flex-1 rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-xs"
            placeholder="/model pull owner/repo:file.gguf --tier big"
          />
          <Button variant="primary" onClick={() => void run()} disabled={busy || !input.trim()}>
            {busy ? <Spinner /> : <Play size={14} />} Run
          </Button>
        </div>

        {pending?.response.approval && (
          <Notice tone="warn" title="Approval required">
            <p>{pending.response.approval.title}</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void approveAndRetry()}>
                <ShieldCheck size={13} /> Approve & retry
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPending(null);
                  setLines(['Request dismissed. Nothing was downloaded or fetched.']);
                }}
              >
                Dismiss
              </Button>
            </div>
          </Notice>
        )}

        <pre className="mono min-h-0 flex-1 overflow-auto whitespace-pre-wrap rounded-lg border border-ink-800 bg-ink-950 p-3 text-[11px] leading-relaxed text-slate-300">
          {lines.length ? lines.join('\n') : 'Run a command. Downloads and network calls require approval.'}
        </pre>
      </Panel>

      <Panel
        title={`Catalog (${models.filter((model) => model.installed).length} installed / ${models.length})`}
        actions={<Button size="sm" variant="ghost" onClick={() => void refresh()}><RotateCw size={13} /></Button>}
        className="min-h-0"
        bodyClassName="space-y-2"
      >
        {models.length === 0 ? (
          <Empty title="No catalog entries" body="The seed catalog loads on first launch. Pull a model to add it." />
        ) : (
          models.map((model) => (
            <div key={model.id} className="rounded-lg border border-ink-800 bg-ink-950/60 p-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-slate-200">{model.displayName}</p>
                  <p className="mono truncate text-[10px] text-slate-500">{model.id}</p>
                </div>
                <Badge tone={model.installed ? 'good' : 'neutral'}>{model.installed ? 'installed' : model.tier}</Badge>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-slate-500">
                <span className="rounded bg-ink-800 px-1.5 py-0.5">{model.quant}</span>
                <span className="rounded bg-ink-800 px-1.5 py-0.5">{gigabytes(model.sizeBytes)}</span>
                <span className="rounded bg-ink-800 px-1.5 py-0.5">{model.engine}</span>
                {model.roles.slice(0, 4).map((role) => (
                  <span key={role} className="rounded bg-ink-800 px-1.5 py-0.5">{role}</span>
                ))}
              </div>
              <p className="mt-1 text-[10px] text-slate-600">License: {model.license ?? 'unknown'}</p>
            </div>
          ))
        )}
      </Panel>
    </div>
  );
}
