import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Download, Play, RotateCw, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { HardwarePayload, ModelConsoleResponse } from '../../shared/ipc';
import type { DownloadProgress, ModelCatalogEntry } from '../../shared/types';
import { Badge, Button, Field, Notice, Panel, Spinner, cn, inputClass } from '../components';
import { locator } from '../navigation';

const QUICK = [
  { label: 'recommend', command: '/model recommend' },
  { label: 'list', command: '/model list' },
  { label: 'doctor', command: '/model doctor' },
  { label: 'search qwen3 coder', command: '/model search qwen3 coder' },
];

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

/**
 * Anchor C — Models view. Exactly two category cards (big, small) with selection, role chips,
 * download entry points and queue; Advanced keeps the model command console, tier controls and
 * offload settings that used to live on the standalone Models/Downloads screens.
 */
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
  const [advanced, setAdvanced] = useState(false);
  const [input, setInput] = useState('/model recommend');
  const [lines, setLines] = useState<string[]>([]);
  const [pending, setPending] = useState<{ input: string; response: ModelConsoleResponse } | null>(null);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<Record<string, unknown>>({});

  const refresh = async () => {
    if (!api) return;
    setModels(await api.models.list());
  };

  useEffect(() => {
    if (!api) return;
    void refresh();
    void api.hardware.scan().then(setHardware).catch(() => setHardware(null));
    void api.models.downloads().then(setDownloads);
    void api.settings.get().then(setSettings);
    return api.models.onProgress((progress) => {
      setDownloads((current) => {
        const exists = current.some((item) => item.id === progress.id);
        return exists ? current.map((item) => (item.id === progress.id ? progress : item)) : [progress, ...current];
      });
    });
  }, [api]);

  const installed = useMemo(() => models.filter((model) => model.installed), [models]);
  const llama = (settings.llamaServer as Record<string, unknown> | undefined) ?? {};
  const roles = (settings.modelRoles as { big?: string; small?: string } | undefined) ?? {};

  const roleModel = (role: 'big' | 'small'): ModelCatalogEntry | null => {
    const explicit = role === 'big' ? roles.big : roles.small;
    if (explicit) return installed.find((model) => model.id === explicit) ?? null;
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
    const next = await api.settings.update({ modelRoles: { ...roles, [role]: modelId } });
    setSettings(next);
    if (role === 'big') onSelectModel(modelId);
    setRoleMenu(null);
  };

  const saveLlama = async (patch: Record<string, unknown>) => {
    if (!api) return;
    const next = await api.settings.update({ llamaServer: { ...llama, ...patch } });
    setSettings(next);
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

  const searchFor = (role: 'big' | 'small') => {
    const suggested = hardware?.recommendation.recommendedModelIds ?? [];
    const command = `search ${suggested[0] ?? (role === 'big' ? 'qwen3 coder' : 'qwen2.5 0.5b')}`;
    setInput(`/model ${command}`);
    setAdvanced(true);
    void run(`/model ${command}`);
  };

  const quant = hardware?.recommendation.suggestedQuant;
  const warnings = hardware?.recommendation.warnings ?? [];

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
          const fits = card.id === 'big' ? hardware?.recommendation.canRunBig : true;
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
                {fits === false && <Badge tone="warn">tight fit</Badge>}
                {fits === true && <Badge tone="good">fits</Badge>}
              </div>

              <div className="mt-2 flex items-center gap-1.5">
                <select
                  value={current?.id ?? ''}
                  onChange={(event) => void selectRoleModel(card.id, event.target.value)}
                  className={cn(inputClass, 'h-7 py-0 text-[11px]')}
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
                  onClick={() => setRoleMenu(roleMenu === card.id ? null : card.id)}
                  title="Assign roles"
                  {...locator(`models.roles.${card.id}`)}
                >
                  Roles
                </Button>
              </div>

              {roleMenu === card.id && (
                <div className="mt-2 rounded-lg border border-ink-800 bg-ink-950/70 p-2" {...locator('models.roles.menu')}>
                  <p className="text-[10px] text-slate-500">Assign the {card.id} slot to a downloaded model. Roles from the catalog are shown below.</p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {installed.length === 0 && <span className="text-[10px] text-slate-600">Download a model first.</span>}
                    {installed.map((model) => (
                      <button
                        key={model.id}
                        onClick={() => void selectRoleModel(card.id, model.id)}
                        className="rounded border border-ink-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-accent-500/50 hover:text-accent-200"
                      >
                        {model.displayName}
                        {model.roles.length > 0 && <span className="ml-1 text-[9px] text-slate-600">({model.roles.join(', ')})</span>}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1">
                {current && current.roles.length > 0 ? (
                  current.roles.map((role) => (
                    <span key={role} className="rounded bg-ink-800 px-1.5 py-0.5 text-[9.5px] text-slate-400" title="Role from the catalog entry">
                      {role}
                    </span>
                  ))
                ) : (
                  <span className="text-[9.5px] text-slate-600">No catalog roles recorded.</span>
                )}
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

              {quant && (
                <p className="mt-1.5 text-[9.5px] text-slate-600">
                  Suggested quant: <span className="mono text-slate-400">{quant}</span> · checksum verified · mirror supported
                </p>
              )}
            </section>
          );
        })}
      </div>

      {warnings.length > 0 && (
        <Notice tone="warn" title="Hardware fit">
          {warnings.slice(0, 2).join(' ')}
        </Notice>
      )}

      <Panel title={`Downloads${downloads.length ? ` · ${downloads.length}` : ''}`} className="shrink-0" bodyClassName="space-y-2">
        {downloads.length === 0 ? (
          <p className="text-[11px] text-slate-500">No downloads. Start one from a card above; every download needs approval.</p>
        ) : (
          downloads.map((item) => {
            const percent = item.totalBytes > 0 ? Math.min(100, (item.receivedBytes / item.totalBytes) * 100) : 0;
            const active = ['downloading', 'resolving', 'verifying', 'queued', 'paused'].includes(item.state);
            return (
              <div key={item.id} className="rounded-lg border border-ink-800 bg-ink-950/60 p-2.5" {...locator('downloads.row')}>
                <div className="flex items-center gap-2">
                  <p className="mono min-w-0 flex-1 truncate text-[11px] text-slate-200">{item.id}</p>
                  <Badge tone={downloadTone(item.state)}>{item.state}</Badge>
                  {active && (
                    <Button
                      size="xs"
                      variant="ghost"
                      title="Cancel download (the downloader resumes partial files on the next pull)"
                      onClick={() => void api?.models.cancel(item.id)}
                      {...locator('downloads.cancel')}
                    >
                      <X size={11} />
                    </Button>
                  )}
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink-800">
                  <div
                    className="h-full rounded-full bg-accent-500 transition-all"
                    style={{ width: `${item.totalBytes > 0 ? percent : item.state === 'done' ? 100 : 3}%` }}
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
                {item.error && <p className="mt-1 text-[10px] text-red-300">{item.error}</p>}
              </div>
            );
          })
        )}
      </Panel>

      <div className="shrink-0">
        <button
          onClick={() => setAdvanced((value) => !value)}
          className="focus-ring flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-[11px] text-slate-400 hover:text-slate-200"
          {...locator('models.advanced.toggle')}
        >
          <ChevronDown size={12} className={cn('transition', !advanced && '-rotate-90')} /> Advanced
          <span className="text-[10px] text-slate-600">tiers, offload, context</span>
        </button>
        {advanced && (
          <div className="mt-2 space-y-3" {...locator('models.advanced')}>
            <Panel title="Model Command Console" subtitle="Pull, import, verify and assign any compatible GGUF. Names are resolved; nothing is guessed." bodyClassName="flex flex-col gap-2.5">
              <div className="flex flex-wrap gap-1.5">
                {QUICK.map((item) => (
                  <Button key={item.label} size="sm" variant="ghost" onClick={() => void run(item.command)} disabled={busy} {...locator('models.console.quick')}>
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
                  className={cn(inputClass, 'mono h-8')}
                  placeholder="/model pull owner/repo:file.gguf --tier big"
                />
                <Button variant="primary" size="sm" onClick={() => void run()} disabled={busy || !input.trim()}>
                  {busy ? <Spinner /> : <Play size={12} />} Run
                </Button>
              </div>

              {pending?.response.approval && (
                <Notice tone="warn" title="Approval required">
                  <p>{pending.response.approval.title}</p>
                  <div className="mt-2 flex gap-2">
                    <Button size="sm" variant="primary" onClick={() => void approveAndRetry()} {...locator('models.console.approve')}>
                      <ShieldCheck size={12} /> Approve &amp; retry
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

              <pre className="mono max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-ink-800 bg-ink-950 p-2.5 text-[10.5px] leading-relaxed text-slate-300">
                {lines.length ? lines.join('\n') : 'Run a command. Downloads and network calls require approval.'}
              </pre>
            </Panel>

            <Panel title="Tiers & offload" subtitle="BIG stays resident for plan/code/review. SMALL is CPU-only by default." bodyClassName="grid gap-2.5 sm:grid-cols-3">
              <Field label="Context size (ctx)">
                <input
                  type="number"
                  min={512}
                  step={512}
                  value={Number(llama.contextSize ?? 8192)}
                  onChange={(event) => void saveLlama({ contextSize: Number(event.target.value) })}
                  className={inputClass}
                  {...locator('models.advanced.ctx')}
                />
              </Field>
              <Field label="GPU layers (-1 = all)">
                <input
                  type="number"
                  min={-1}
                  value={Number(llama.gpuLayers ?? -1)}
                  onChange={(event) => void saveLlama({ gpuLayers: Number(event.target.value) })}
                  className={inputClass}
                  {...locator('models.advanced.offload')}
                />
              </Field>
              <Field label="Threads (optional)">
                <input
                  type="number"
                  min={1}
                  value={Number(llama.threads ?? 0)}
                  onChange={(event) => void saveLlama({ threads: event.target.value ? Number(event.target.value) : undefined })}
                  className={inputClass}
                />
              </Field>
              <div className="sm:col-span-3">
                <p className="text-[10px] leading-relaxed text-slate-500">
                  Custom, nano and embedder tiers come from the catalog manifest:
                </p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {models.slice(0, 12).map((model) => (
                    <span key={model.id} className="rounded bg-ink-800 px-1.5 py-0.5 text-[9.5px] text-slate-400" title={model.id}>
                      {model.tier}: {model.displayName}
                    </span>
                  ))}
                  {models.length === 0 && <span className="text-[10px] text-slate-600">Catalog empty.</span>}
                </div>
              </div>
            </Panel>

            <Panel title={`Catalog (${installed.length} installed / ${models.length})`} bodyClassName="space-y-1.5">
              {models.length === 0 ? (
                <p className="text-[11px] text-slate-500">The seed catalog loads on first launch. Pull a model to add it.</p>
              ) : (
                models.map((model) => (
                  <div key={model.id} className="flex items-center gap-2 rounded-lg border border-ink-800 bg-ink-950/60 px-2.5 py-1.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[11px] text-slate-200">{model.displayName}</p>
                      <p className="mono truncate text-[9.5px] text-slate-600">{model.id}</p>
                    </div>
                    <span className="rounded bg-ink-800 px-1 py-0.5 text-[9px] text-slate-500">{model.quant}</span>
                    <Badge tone={model.installed ? 'good' : 'neutral'}>{model.installed ? 'installed' : model.tier}</Badge>
                  </div>
                ))
              )}
            </Panel>
          </div>
        )}
      </div>

      {selectedModelId === '' && (
        <p className="flex items-center gap-1 text-[10px] text-slate-600">
          <Sparkles size={10} /> No engine model selected; the engine picks the largest installed model.
        </p>
      )}
    </div>
  );
}
