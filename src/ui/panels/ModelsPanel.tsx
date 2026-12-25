import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  Cpu,
  Download,
  HardDrive,
  Play,
  RotateCw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { HardwarePayload, ModelConsoleResponse, ModelScanResponse } from '../../shared/ipc';
import type { DownloadProgress, FitVerdict, ModelCatalogEntry } from '../../shared/types';
import { checkFitForEntry } from '../../core/model/fit';
import { downloadCommandFor } from '../../core/model/catalog';
import { Badge, Button, Notice, Panel, Spinner, cn, inputClass } from '../components';
import { locator } from '../navigation';

const ROLE_CARDS: Array<{ id: 'big' | 'small'; title: string; subtitle: string }> = [
  { id: 'big', title: 'Big model', subtitle: 'planning, coding, review' },
  { id: 'small', title: 'Small model', subtitle: 'research, quick tasks, compaction' },
];

const TIER_FILTERS = ['all', 'big', 'small', 'nano'] as const;

function gigabytes(bytes: number): string {
  return bytes > 0 ? `${(bytes / 1e9).toFixed(1)} GB` : 'unknown';
}

function formatBytes(value: number): string {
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

function fitBadge(fit: FitVerdict | null): { tone: 'good' | 'warn' | 'bad' | 'neutral'; label: string } {
  if (!fit) return { tone: 'neutral', label: 'fit unknown' };
  if (!fit.compatible) return { tone: 'bad', label: 'needs --force' };
  const warnings = fit.issues.filter((issue) => issue.severity === 'warning').length;
  if (warnings > 0) return { tone: 'warn', label: `fits · ${warnings} warning${warnings === 1 ? '' : 's'}` };
  return { tone: 'good', label: 'fits this PC' };
}

function entryMeta(entry: ModelCatalogEntry): string {
  const parts = [
    `${entry.parameterCountB}B${entry.activeParameterCountB ? ` (≈${entry.activeParameterCountB}B active)` : ''}`,
    entry.quant,
    gigabytes(entry.sizeBytes),
    entry.license ?? 'license unknown',
    `${Math.round(entry.contextWindow / 1024)}k ctx`,
  ];
  return parts.join(' · ');
}

function entryTierTone(tier: ModelCatalogEntry['tier']): 'accent' | 'info' | 'neutral' {
  if (tier === 'big') return 'accent';
  if (tier === 'small') return 'info';
  return 'neutral';
}

interface PendingApproval {
  command: string;
  key: string;
  approval: NonNullable<ModelConsoleResponse['approval']>;
  label: string;
}

/** Anchor C — Models view: hardware-based recommendation, download with approval, catalog, queue. */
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
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [status, setStatus] = useState<{ tone: 'good' | 'warn' | 'info'; lines: string[] } | null>(null);
  const [scanInfo, setScanInfo] = useState<ModelScanResponse | null>(null);
  const [scanning, setScanning] = useState(false);
  const [query, setQuery] = useState('');
  const [tierFilter, setTierFilter] = useState<(typeof TIER_FILTERS)[number]>('all');
  const [input, setInput] = useState('/model recommend');
  const [lines, setLines] = useState<string[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const refresh = async () => {
    if (!api) return;
    setModels(await api.models.list());
  };

  const scanDevice = async () => {
    if (!api) return;
    setScanning(true);
    try {
      const result = await api.models.scanLocal();
      setScanInfo(result);
      await refresh();
    } catch {
      setScanInfo(null);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!api) return;
    void refresh();
    void api.hardware.scan().then(setHardware).catch(() => setHardware(null));
    void api.models.downloads().then(setDownloads);
    const offProgress = api.models.onProgress((progress) => {
      setDownloads((current) => {
        const exists = current.some((item) => item.id === progress.id);
        return exists ? current.map((item) => (item.id === progress.id ? progress : item)) : [progress, ...current];
      });
      if (progress.state === 'done' || progress.state === 'error') void refresh();
    });
    void scanDevice();
    return offProgress;
  }, [api]);

  const installed = useMemo(() => models.filter((model) => model.installed), [models]);
  const installedIds = useMemo(() => new Set(installed.map((model) => model.id)), [installed]);
  const localConnected = useMemo(
    () => installed.filter((model) => model.source.type === 'local'),
    [installed],
  );

  const profile = hardware?.profile ?? null;
  const recommendation = hardware?.recommendation ?? null;

  const recommendationFor = (role: 'big' | 'small'): ModelCatalogEntry | null => {
    const ids = role === 'big'
      ? recommendation?.recommendedModelIds.slice(0, 1) ?? []
      : recommendation?.recommendedModelIds.slice(1) ?? [];
    for (const id of ids) {
      const match = models.find((model) => model.id === id);
      if (match) return match;
    }
    const wantedTier = recommendation?.tier === 'nano' ? 'nano' : role === 'big' ? 'big' : 'small';
    return models.find((model) => model.tier === wantedTier && model.source.type === 'huggingface') ?? null;
  };

  const recommendedBig = recommendationFor('big');
  const recommendedSmall = recommendationFor('small');
  const recommended = useMemo(
    () => [recommendedBig, recommendedSmall].filter((entry, index, list): entry is ModelCatalogEntry => Boolean(entry) && list.indexOf(entry) === index),
    [models, hardware],
  );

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
    await api.settings.update({ modelRoles: { [role]: modelId } });
    if (role === 'big') onSelectModel(modelId);
    setStatus({ tone: 'info', lines: [`${role.toUpperCase()} role now uses ${modelId}.`] });
  };

  const fitFor = (entry: ModelCatalogEntry | null): FitVerdict | null => {
    if (!entry || !profile) return null;
    if (entry.source.type === 'local') {
      // Existing local files are connected as-is; only show a verdict when we can estimate.
      if (!entry.parameterCountB) return null;
    }
    return checkFitForEntry(entry, profile);
  };

  const runCommand = async (command: string, key: string, approvalId?: string, label = command) => {
    if (!api) return;
    setBusyKey(key);
    try {
      const response = await api.models.execute(command, approvalId);
      if (response.approvalRequired && response.approval && !approvalId) {
        setPending({ command, key, approval: response.approval, label });
        setStatus({ tone: 'info', lines: response.lines });
      } else {
        setPending(null);
        setStatus({ tone: response.ok ? 'good' : 'warn', lines: response.lines });
        setLines(response.lines);
      }
      if (response.approvalRequired) onApprovalsChanged();
      await refresh();
    } catch (error) {
      setStatus({ tone: 'warn', lines: [(error as Error).message] });
    } finally {
      setBusyKey(null);
    }
  };

  const approvePending = async () => {
    if (!api || !pending) return;
    const current = pending;
    await api.permissions.decide(current.approval.id, true);
    onApprovalsChanged();
    await runCommand(current.command, current.key, current.approval.id, current.label);
  };

  const rejectPending = async () => {
    if (!api || !pending) return;
    await api.permissions.decide(pending.approval.id, false);
    setPending(null);
    setStatus({ tone: 'info', lines: ['Download cancelled. Nothing was downloaded.'] });
    onApprovalsChanged();
  };

  const startDownload = (entry: ModelCatalogEntry) => {
    const command = downloadCommandFor(entry);
    if (!command) {
      setStatus({ tone: 'warn', lines: [`No download command for ${entry.displayName}.`] });
      return;
    }
    void runCommand(command, `dl:${entry.id}`, undefined, entry.displayName);
  };

  const catalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models
      .filter((entry) => entry.source.type === 'huggingface')
      .filter((entry) => tierFilter === 'all' || entry.tier === tierFilter)
      .filter((entry) => {
        if (!q) return true;
        const haystack = `${entry.displayName} ${entry.family} ${entry.source.repo ?? ''} ${entry.quant}`.toLowerCase();
        return haystack.includes(q);
      })
      .map((entry) => ({ entry, fit: fitFor(entry) }))
      .sort((a, b) => {
        const aRecommended = recommended.some((item) => item.id === a.entry.id) ? 0 : 1;
        const bRecommended = recommended.some((item) => item.id === b.entry.id) ? 0 : 1;
        if (aRecommended !== bRecommended) return aRecommended - bRecommended;
        if (a.entry.tier !== b.entry.tier) {
          const order = { big: 0, small: 1, nano: 2, embedder: 3, custom: 4 } as const;
          return order[a.entry.tier] - order[b.entry.tier];
        }
        return b.entry.parameterCountB - a.entry.parameterCountB;
      });
  }, [models, query, tierFilter, profile, recommended]);

  const hardwareLine = profile
    ? [
        `${profile.cpuCores} cores`,
        `${profile.ramGb} GB RAM`,
        profile.gpus.length ? profile.gpus.map((gpu) => `${gpu.name}${gpu.vramGb > 0 ? ` ${gpu.vramGb} GB` : ''}`).join(', ') : 'no GPU',
        `${profile.diskFreeGb.toFixed(0)} GB free disk`,
      ].join(' · ')
    : 'Scanning hardware…';

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-4" {...locator('models.view')}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-slate-100">Models</p>
          <p className="text-[10.5px] text-slate-500">
            Pick a model for this PC, download it with permission, or use models you already have.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => void scanDevice()} disabled={scanning} title="Scan this device for existing GGUF models" {...locator('models.local.scan')}>
          {scanning ? <Spinner /> : <HardDrive size={12} />} Scan device
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void refresh()} title="Refresh catalog" {...locator('models.catalog.refresh')}>
          <RotateCw size={12} />
        </Button>
      </div>

      {pending && (
        <Notice tone="info" title={`Permission needed to download ${pending.label}`} {...locator('models.download.permission')}>
          <p className="mb-1">Approve this command to start the download. Nothing is fetched before you approve.</p>
          <p className="mono mb-2 break-all rounded bg-ink-950/70 px-2 py-1 text-[10px] text-slate-300">{pending.command}</p>
          <div className="flex items-center gap-1.5">
            <Button size="xs" variant="primary" onClick={() => void approvePending()} disabled={busyKey !== null} {...locator('models.console.approve')}>
              {busyKey ? <Spinner /> : <Play size={10} />} Allow and download
            </Button>
            <Button size="xs" variant="ghost" onClick={() => void rejectPending()} disabled={busyKey !== null}>
              Cancel
            </Button>
          </div>
        </Notice>
      )}

      {status && (
        <Notice tone={status.tone === 'good' ? 'good' : status.tone === 'info' ? 'info' : 'warn'} onDismiss={() => setStatus(null)}>
          {status.lines.slice(0, 4).map((line, index) => (
            <p key={`${index}-${line}`} className="mono break-all text-[10.5px]">
              {line}
            </p>
          ))}
        </Notice>
      )}

      <section className="rounded-xl border border-ink-700/80 bg-ink-900/55 p-3" {...locator('models.recommend')}>
        <div className="flex flex-wrap items-center gap-2">
          <Cpu size={13} className="text-slate-400" />
          <p className="text-[12.5px] font-semibold text-slate-100">Recommended for your PC</p>
          {recommendation && (
            <Badge tone={recommendation.canRunBig ? 'good' : 'info'}>{recommendation.tier.toUpperCase()} tier</Badge>
          )}
          {recommendation?.remoteSuggested && <Badge tone="info">remote provider suggested</Badge>}
          <span className="ml-auto text-[10px] text-slate-500">{hardwareLine}</span>
        </div>
        {recommendation && (
          <div className="mt-2 space-y-1">
            {recommendation.rationale.slice(0, 2).map((line) => (
              <p key={line} className="text-[10.5px] text-slate-400">• {line}</p>
            ))}
            {recommendation.warnings.slice(0, 2).map((line) => (
              <p key={line} className="text-[10.5px] text-rose-300/90">• {line}</p>
            ))}
          </div>
        )}

        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {recommended.map((entry) => {
            const isInstalled = installedIds.has(entry.id);
            const fit = fitFor(entry);
            const badge = fitBadge(fit);
            const command = downloadCommandFor(entry);
            const busy = busyKey === `dl:${entry.id}`;
            return (
              <div key={entry.id} className="rounded-lg border border-ink-800 bg-ink-950/60 p-2.5" {...locator(`models.recommend.${entry.tier}`)}>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] font-semibold text-slate-100" title={entry.displayName}>
                      {entry.displayName}
                    </p>
                    <p className="mt-0.5 text-[10px] text-slate-500">{entryMeta(entry)}</p>
                  </div>
                  <Badge tone={entryTierTone(entry.tier)}>{entry.tier.toUpperCase()}</Badge>
                  <Badge tone={badge.tone}>{badge.label}</Badge>
                </div>
                <p className="mono mt-2 break-all rounded bg-ink-900/80 px-2 py-1 text-[10px] text-slate-400">{command}</p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {isInstalled ? (
                    <>
                      <Badge tone="good">Installed</Badge>
                      <Button size="xs" variant="ghost" onClick={() => void selectRoleModel(entry.tier === 'big' ? 'big' : 'small', entry.id)}>
                        Use for {entry.tier === 'big' ? 'BIG' : 'SMALL'}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="xs"
                      variant="primary"
                      onClick={() => startDownload(entry)}
                      disabled={busyKey !== null}
                      title="Ask for permission, then run the download command"
                      {...locator(`models.recommend.download.${entry.tier}`)}
                    >
                      {busy ? <Spinner /> : <Download size={10} />} Download
                    </Button>
                  )}
                  {fit && !fit.compatible && (
                    <span className="text-[10px] text-rose-300/80">
                      {fit.issues.find((issue) => issue.severity === 'error')?.message ?? 'Needs --force on this PC.'}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {scanInfo && (
          <p className="mt-2 flex items-center gap-1.5 text-[10px] text-slate-500">
            <HardDrive size={10} />
            {scanInfo.found > 0
              ? `Found ${scanInfo.connected.length} model file${scanInfo.connected.length === 1 ? '' : 's'} already on this device and connected them.`
              : `Scanned ${scanInfo.roots.length} model folder${scanInfo.roots.length === 1 ? '' : 's'}; no existing GGUF models found.`}
          </p>
        )}
      </section>

      <div className="grid gap-3 lg:grid-cols-2">
        {ROLE_CARDS.map((card) => {
          const current = roleModel(card.id);
          const candidate = card.id === 'big' ? recommendedBig : recommendedSmall;
          const busy = busyKey === `dl:${candidate?.id ?? ''}`;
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
                    {current
                      ? `${current.quant} · ${gigabytes(current.sizeBytes)} · ${current.source.type === 'local' ? 'existing file on this device' : current.engine}`
                      : installed.length
                        ? 'Pick a model that is already on this device'
                        : 'Download a recommended model above first'}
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
                    <option value="">{installed.length ? 'Select a model…' : 'No models installed'}</option>
                    {installed.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.displayName} · {model.quant}
                      </option>
                    ))}
                  </select>
                  <Button size="xs" variant="ghost" title={`Role: ${card.id}`} {...locator(`models.roles.${card.id}`)}>
                    {card.id === 'big' ? 'BIG' : 'SMALL'}
                  </Button>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <span className="text-[9.5px] text-slate-600">
                  {current ? `Roles: ${current.roles.join(', ')}` : 'No catalog roles recorded.'}
                </span>
                {candidate && !installedIds.has(candidate.id) && (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ml-auto"
                    onClick={() => startDownload(candidate)}
                    disabled={busyKey !== null}
                    title={`Download the recommended ${card.id} model`}
                    {...locator(`models.download.${card.id}`)}
                  >
                    {busy ? <Spinner /> : <Download size={10} />} Download {candidate.displayName.split(' ')[0]}
                  </Button>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <Panel
        title={`Model catalog · ${catalog.length} of ${models.filter((model) => model.source.type === 'huggingface').length}`}
        subtitle={
          localConnected.length > 0
            ? `${localConnected.length} model${localConnected.length === 1 ? '' : 's'} found on this device. Each row shows the exact download command.`
            : 'Open-weight small and big models. Each row shows the exact download command.'
        }
        className="shrink-0"
        bodyClassName="space-y-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-[200px] flex-1">
            <Search size={11} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search model, family or repo…"
              className={cn(inputClass, 'pl-7')}
              {...locator('models.catalog.search')}
            />
          </div>
          <select
            value={tierFilter}
            onChange={(event) => setTierFilter(event.target.value as (typeof TIER_FILTERS)[number])}
            className={cn(inputClass, 'w-32')}
            title="Filter by tier"
            {...locator('models.catalog.tier')}
          >
            {TIER_FILTERS.map((tier) => (
              <option key={tier} value={tier}>
                {tier === 'all' ? 'All tiers' : `${tier[0]!.toUpperCase()}${tier.slice(1)} models`}
              </option>
            ))}
          </select>
        </div>

        <div className="max-h-[420px] space-y-1.5 overflow-auto pr-1" {...locator('models.catalog.list')}>
          {catalog.map(({ entry, fit }) => {
            const isInstalled = installedIds.has(entry.id);
            const badge = fitBadge(fit);
            const command = downloadCommandFor(entry);
            const busy = busyKey === `dl:${entry.id}`;
            return (
              <div key={entry.id} className="rounded-lg border border-ink-800 bg-ink-950/50 p-2.5" {...locator('models.catalog.row')}>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-[11.5px] font-medium text-slate-100" title={`${entry.displayName} · ${entry.source.repo ?? ''}`}>
                        {entry.displayName}
                      </p>
                      <Badge tone={entryTierTone(entry.tier)}>{entry.tier}</Badge>
                      <Badge tone={badge.tone}>{badge.label}</Badge>
                    </div>
                    <p className="mt-0.5 text-[10px] text-slate-500">{entryMeta(entry)}</p>
                    <p className="mono mt-1 break-all rounded bg-ink-900/70 px-2 py-0.5 text-[10px] text-slate-400">{command}</p>
                  </div>
                  <div className="shrink-0">
                    {isInstalled ? (
                      <Badge tone="good" dot>
                        Installed
                      </Badge>
                    ) : (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => startDownload(entry)}
                        disabled={busyKey !== null}
                        title="Ask for permission, then run the download command"
                        {...locator('models.catalog.download')}
                      >
                        {busy ? <Spinner /> : <Download size={10} />} Download
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {catalog.length === 0 && <p className="text-[11px] text-slate-500">No catalog models match this filter.</p>}
        </div>
      </Panel>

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
                  <div className="h-full rounded-full bg-accent-500 transition-all" style={{ width: `${percent}%` }} />
                </div>
                <div className="mt-1 flex justify-between text-[9.5px] text-slate-500">
                  <span>
                    {formatBytes(item.receivedBytes)} / {item.totalBytes > 0 ? formatBytes(item.totalBytes) : 'unknown'}
                  </span>
                  <span>
                    {item.bytesPerSecond > 0 ? `${formatBytes(item.bytesPerSecond)}/s` : ''}
                    {item.attempts > 1 ? ` · attempt ${item.attempts}` : ''}
                  </span>
                </div>
                {item.error && <p className="mt-1 text-[10px] text-slate-400">{item.error}</p>}
              </div>
            );
          })
        ) : (
          <p className="text-[11px] text-slate-500">No downloads yet. Press Download on a model; every download waits for your permission.</p>
        )}
      </Panel>

      <button
        onClick={() => setShowAdvanced((value) => !value)}
        className="focus-ring flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-[11px] text-slate-400 hover:text-slate-200"
        {...locator('models.advanced.toggle')}
      >
        <ChevronDown size={12} className={cn('transition', showAdvanced && 'rotate-180')} /> Advanced
        <span className="text-[10px] text-slate-600">raw /model command console</span>
      </button>

      {showAdvanced && (
        <Panel title="Model command console" className="shrink-0" bodyClassName="space-y-2">
          <div className="flex flex-wrap gap-1" {...locator('models.console.quick')}>
            {['/model recommend', '/model list', '/model doctor', '/model search qwen coder gguf --limit 5'].map((command) => (
              <Button
                key={command}
                size="xs"
                variant="ghost"
                onClick={() => {
                  setInput(command);
                  void runCommand(command, `console:${command}`, undefined, command);
                }}
                disabled={busyKey !== null}
              >
                {command}
              </Button>
            ))}
          </div>
          <div className="flex gap-1.5">
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && busyKey === null) void runCommand(input, `console:${input}`, undefined, input);
              }}
              className={cn(inputClass, 'mono')}
              placeholder="/model pull owner/repo:file.gguf"
              {...locator('models.console.input')}
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void runCommand(input, `console:${input}`, undefined, input)}
              disabled={busyKey !== null || !input.trim()}
              title="Run command"
            >
              {busyKey ? <Spinner /> : <Play size={11} />} Run
            </Button>
          </div>
          {lines.length > 0 && (
            <pre className="mono max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-ink-800 bg-ink-950/70 p-2 text-[10px] leading-relaxed text-slate-300">
              {lines.join('\n')}
            </pre>
          )}
          <p className="flex items-center gap-1 text-[10px] text-slate-600">
            <ShieldCheck size={10} /> Pulls and imports need approval. Fit checks run before any download starts.
          </p>
          {selectedModelId === '' && (
            <p className="flex items-center gap-1 text-[10px] text-slate-600">
              <Sparkles size={10} /> No engine model selected; the engine picks the largest installed model.
            </p>
          )}
        </Panel>
      )}
    </div>
  );
}
