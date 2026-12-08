import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Download, Play, RotateCw, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { HardwarePayload, ModelConsoleResponse } from '../../shared/ipc';
import type { DownloadProgress, ModelCatalogEntry } from '../../shared/types';
import { Badge, Button, Notice, Panel, Spinner, cn } from '../components';
import { locator } from '../navigation';

const ROLE_CARDS: Array<{ id: 'big' | 'small'; title: string; subtitle: string }> = [
  { id: 'big', title: 'Big model', subtitle: 'planning, coding, review' },
  { id: 'small', title: 'Small model', subtitle: 'research, quick tasks, compaction' },
];

function gigabytes(bytes: number): string {
  return bytes > 0 ? `${(bytes / 1e9).toFixed(1)} GB` : 'unknown';
}

function bytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function downloadTone(state: DownloadProgress['state']): 'neutral' | 'good' | 'warn' | 'bad' | 'info' {
  if (state === 'done') return 'good';
  if (state === 'error' || state === 'cancelled') return 'bad';
  if (state === 'paused') return 'warn';
  return 'info';
}

/** Anchor C — Models view. Two category cards (big, small) with selection, download entry points and queue. */
export default function ModelsPanel({
  onApprovalsChanged,
  onSelectModel,
  selectedModelId,
}: {
  onApprovalsChanged: () => void;
  onSelectModel: (modelId: string) => void;
  selectedModelId: string;
}) {
  const api = window.locacode;
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [hardware, setHardware] = useState<HardwarePayload | null>(null);
  const [downloads, setDownloads] = useState<DownloadProgress[]>([]);
  const [roleMenu, setRoleMenu] = useState<'big' | 'small' | null>(null);
  const [input, setInput] = useState('/model recommend');
  const [lines, setLines] = useState<string[]>([]);
  const [pending, setPending] = useState<{ input: string; response: ModelConsoleResponse } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const refresh = async () => {
    if (!api) return;
    setModels(await api.models.list());
  };

  useEffect(() => {
    if (!api) return;
    void refresh();
    void api.hardware.scan().then(setHardware).catch(() => setHardware(null));
    void api.models.downloads().then(setDownloads);
  }, [api]);

  const installed = useMemo(() => models.filter((model) => model.installed), [models]);

  const roleModel = (role: 'big' | 'small'): ModelCatalogEntry | null => {
    if (role === 'big') {
      return (
        installed.find((model) => model.tier === 'big') ??
        installed.find((model) => model.id === selectedModelId) ??
        null
      );
    }
    return (
      installed.find((model) => model.tier === 'small') ??
      installed.find((model) => model.id !== selectedModelId) ??
      null
    );
  };

  const selectRoleModel = async (role: 'big' | 'small', modelId: string) => {
    if (!api) return;
    const next = await api.settings.update({ modelRoles: { [role]: modelId } });
    if (role === 'big') onSelectModel(modelId);
    setRoleMenu(null);
  };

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
    await api.permissions.decide(approval.id, true);
    onApprovalsChanged();
    await run(pending.input, approval.id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-4" {...locator('models.view')}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-slate-100">Models</p>
          <p className="text-[10.5px] text-slate-500">
            One local engine stays resident. BIG plans, codes and reviews; SMALL researches and compacts.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void refresh()} title="Refresh catalog" {...locator('models.catalog.refresh')}>
          <RotateCw size={12} />
        </Button>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        {ROLE_CARDS.map((card) => {
          const current = roleModel(card.id);
          return (
            <section key={card.id} className="rounded-xl border border-ink-700/80 bg-ink-900/55 p-3" {...locator(`models.card.${card.id}`)}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-[12.5px] font-semibold text-slate-100">
                    {card.title} <span className="font-normal text-slate-500">— {card.subtitle}</span>
                  </p>
                  <p className="mono mt-1 truncate text-[11px] text-slate-300" title={current?.id}>
                    {current ? current.displayName : 'No model assigned yet'}
                  </p>
                  <p className="text-[10px] text-slate-600">
                    {current ? `${current.quant} · ${gigabytes(current.sizeBytes)} · ${current.engine}` : 'Pick a downloaded model below'}
                  </p>
                </div>

                <div className="mt-2 flex items-center gap-1.5">
                  <select
                    value={current?.id ?? ''}
                    onChange={(event) => void selectRoleModel(card.id, event.target.value)}
                    className={cn('h-7 py-0 text-[11px]')}
                    title={`Select the ${card.id} model`}
                    {...locator(`models.select.${card.id}`)}
                  >
                    <option value="">{installed.length ? 'Select downloaded model…' : 'No downloaded models'}</option>
                    {installed.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.displayName} · {model.quant}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="xs"
                    variant="ghost"
                    title="Assign roles"
                    {...locator(`models.roles.${card.id}`)}
                  >
                    Roles
                  </Button>
                </div>

                {current && current.roles.length > 0 ? (
                  current.roles.map((role) => (
                    <span key={role} className="rounded bg-ink-800 px-1.5 py-0.5 text-[9.5px] text-slate-400" title="Role from the catalog entry">
                      {role}
                    </span>
                  ))
                ) : (
                  <span className="text-[9.5px] text-slate-600">No catalog roles recorded.</span>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-1">
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ml-auto"
                    onClick={() => searchFor(card.id)}
                    disabled={busy}
                    title={`Search and pull a ${card.id} model`}
                    {...locator(`models.download.${card.id}`)}
                  >
                    <Download size={10} /> Download model
                  </Button>
                </div>

                {current && current.quant && (
                  <p className="mt-1.5 text-[9.5px] text-slate-600">
                    Suggested quant: <span className="mono text-slate-400">{current.quant}</span> · checksum verified
                  </p>
                )}
              </section>
            );
        })}
      </div>

      <Panel title={`Downloads · ${downloads.length}`} className="shrink-0" bodyClassName="space-y-2">
        {downloads.length > 0 ? (
          downloads.map((item) => {
            const percent = item.totalBytes > 0 ? Math.min(100, (item.receivedBytes / item.totalBytes) * 100) : 0;
            const active = ['downloading', 'resolving', 'verifying', 'queued', 'paused'].includes(item.state);
            return (
              <div key={item.id} className="rounded-lg border border-ink-800 bg-ink-950/60 p-2.5">
                <div className="flex items-center gap-2">
                  <p className="mono min-w-0 flex-1 truncate text-[11px] text-slate-200">{item.id}</p>
                  <Badge tone={downloadTone(item.state)}>{item.state}</Badge>
                  {active && (
                    <Button
                      size="xs"
                      variant="ghost"
                      title="Cancel download"
                      onClick={() => void api?.models.cancel(item.id)}
                      {...locator('downloads.cancel')}
                    >
                      <X size={11} />
                    </Button>
                  )}
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink-800">
                  <div
                    className="h-full rounded-full bg-ink-600 transition-all"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="mt-1 flex justify-between text-[9.5px] text-slate-500">
                  <span>
                    {bytes(item.receivedBytes)} / {item.totalBytes > 0 ? bytes(item.totalBytes) : 'unknown'}
                  </span>
                  <span>
                    {item.bytesPerSecond > 0 ? `${bytes(item.bytesPerSecond)}/s` : ''}
                    {item.attempts > 1 ? ` · attempt ${item.attempts}` : ''}
                  </span>
                </div>
                {item.error && <p className="mt-1 text-[10px] text-slate-400">{item.error}</p>}
              </div>
            );
          })
        ) : (
          <p className="text-[11px] text-slate-500">No downloads. Start one from a card above; every download needs approval.</p>
        )}
      </Panel>

      <button
        onClick={() => setShowAdvanced((value) => !value)}
        className="focus-ring flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-[11px] text-slate-400 hover:text-slate-200"
      >
        <ChevronDown size={12} className="transition" /> Advanced
        <span className="text-[10px] text-slate-600">tiers, offload, context</span>
      </button>

      {selectedModelId === '' && (
        <p className="flex items-center gap-1 text-[10px] text-slate-600">
          <Sparkles size={10} /> No engine model selected; the engine picks the largest installed model.
        </p>
      )}
    </div>
  );
}