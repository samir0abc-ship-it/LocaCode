import { useEffect, useState } from 'react';
import {
  Download,
  FolderCog,
  GitBranch,
  HardDrive,
  KeyRound,
  Plug,
  Play,
  Power,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AppInfo,
  ConnectorInfo,
  HardwarePayload,
  SecretStatusPayload,
  ToolAuditView,
  ToolInfo,
  UpdateStatusPayload,
} from '../../shared/ipc';
import type { ApprovalRequest, DownloadProgress, EngineRuntimeStatus } from '../../shared/types';
import { Badge, Button, Field, KeyValue, Notice, Spinner, cn, inputClass } from '../components';
import { SETTINGS_TABS, locator, type SettingsTab } from '../navigation';
import SkillsPanel from '../panels/SkillsPanel';
import HardwarePanel from '../panels/HardwarePanel';
import { COACH_MARK_KEY } from './CoachMarks';

function bytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

const POLICY = [
  ['read', 'Automatic', 'File reads, tree listing, index lookups, git status.'],
  ['write', 'Approval', 'Every file write and ProjectState.md update shows a diff first.'],
  ['exec', 'Approval', 'Commands run after an explicit decision, with a timeout.'],
  ['network', 'Approval', 'Downloads, web search and fetch need a decision per request.'],
  ['destructive', 'Approval', 'Deletes, resets and force operations always ask.'],
  ['deploy', 'Approval', 'Publishing never happens without an explicit approval.'],
] as const;

export default function SettingsModal({
  info,
  initialTab,
  theme,
  approvals,
  onClose,
  onTheme,
  onInfoChanged,
  onDecide,
  onCompact,
}: {
  info: AppInfo | null;
  initialTab: SettingsTab;
  theme: 'light' | 'dark';
  approvals: ApprovalRequest[];
  onClose: () => void;
  onTheme: (next: 'light' | 'dark') => void;
  onInfoChanged: () => void;
  onDecide: (id: string, approved: boolean) => Promise<void>;
  onCompact: () => void;
}) {
  const api = window.locacode;
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [secrets, setSecrets] = useState<SecretStatusPayload | null>(null);
  const [secretName, setSecretName] = useState('OPENAI_API_KEY');
  const [secretValue, setSecretValue] = useState('');

  const [updates, setUpdates] = useState<UpdateStatusPayload | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [audit, setAudit] = useState<ToolAuditView[]>([]);
  const [hardware, setHardware] = useState<HardwarePayload | null>(null);
  const [downloads, setDownloads] = useState<DownloadProgress[]>([]);
  const [denyDraft, setDenyDraft] = useState('');

  const [engine, setEngine] = useState<EngineRuntimeStatus | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);
  const [engineMessage, setEngineMessage] = useState<string | null>(null);
  const [pendingStart, setPendingStart] = useState<ApprovalRequest | null>(null);
  const [installBusy, setInstallBusy] = useState(false);
  const [installProgress, setInstallProgress] = useState<{ received: number; total: number; percent: number } | null>(null);
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const [installApproval, setInstallApproval] = useState<ApprovalRequest | null>(null);

  useEffect(() => {
    if (!api) return;
    void api.settings.get().then((next) => {
      setSettings(next);
      const deny = (next.commandDenyList as string[] | undefined) ?? [];
      setDenyDraft(deny.join('\n'));
    });
    void api.secrets.status().then(setSecrets).catch(() => setSecrets(null));
    void api.updates.status().then(setUpdates).catch(() => setUpdates(null));
    void api.connectors.list().then(setConnectors).catch(() => setConnectors([]));
    void api.tools.list().then(setTools).catch(() => setTools([]));
    void api.tools.audit().then(setAudit).catch(() => setAudit([]));
    void api.hardware.scan().then(setHardware).catch(() => setHardware(null));
    void api.models.downloads().then(setDownloads).catch(() => setDownloads([]));
    void api.engine.status().then(setEngine).catch(() => setEngine(null));
    const timer = window.setInterval(() => {
      void api.engine.status().then(setEngine).catch(() => undefined);
    }, 5000);
    const offProgress = api.engine.onInstallProgress((progress) => setInstallProgress(progress));
    const offDownloads = api.models.onProgress((progress) => {
      setDownloads((current) => {
        const exists = current.some((item) => item.id === progress.id);
        return exists ? current.map((item) => (item.id === progress.id ? progress : item)) : [progress, ...current];
      });
    });
    return () => {
      window.clearInterval(timer);
      offProgress();
      offDownloads();
    };
  }, [api]);

  const update = async (patch: Record<string, unknown>) => {
    if (!api) return;
    const next = await api.settings.update(patch);
    setSettings(next);
    onInfoChanged();
    return next;
  };

  const save = async () => {
    setSaving(true);
    try {
      await update({ ...settings, commandDenyList: denyDraft.split('\n').map((line) => line.trim()).filter(Boolean) });
      setMessage('Settings saved locally.');
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const exportDiagnostics = async () => {
    if (!api) return;
    const bundle = await api.app.diagnostics();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `locacode-diagnostics-${Date.now()}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const storeSecret = async () => {
    if (!api || !secretName.trim() || !secretValue.trim()) return;
    try {
      setSecrets(await api.secrets.set(secretName.trim(), secretValue));
      setSecretValue('');
      setMessage(`${secretName.trim().toUpperCase()} stored in the OS keychain.`);
    } catch (error) {
      setMessage((error as Error).message);
    }
  };

  const removeSecret = async (name: string) => {
    if (!api) return;
    setSecrets(await api.secrets.remove(name));
    setMessage(`${name} removed.`);
  };

  const refreshEngine = async () => {
    if (!api) return;
    setEngine(await api.engine.status());
  };

  const installEngine = async (approvalId?: string) => {
    if (!api) return;
    setInstallBusy(true);
    setInstallMessage(null);
    setInstallProgress(null);
    try {
      const result = await api.engine.install(approvalId);
      if (result.approvalRequired && result.approval) {
        setInstallApproval(result.approval);
        setInstallMessage('Approve the download to install the official llama.cpp CPU build.');
        return;
      }
      setInstallApproval(null);
      setInstallMessage(result.lines.join('\n'));
      if (result.ok) await refreshEngine();
    } catch (error) {
      setInstallMessage((error as Error).message);
    } finally {
      setInstallBusy(false);
    }
  };

  const startEngine = async () => {
    if (!api) return;
    setEngineBusy(true);
    setEngineMessage(null);
    try {
      await update(settings);
      const result = await api.engine.start();
      setEngine(result.status);
      if (result.approvalRequired && result.approval) {
        setPendingStart(result.approval);
        setEngineMessage('Approve the request to launch llama-server.');
      } else {
        setPendingStart(null);
        setEngineMessage(result.status.message);
      }
    } catch (error) {
      setEngineMessage((error as Error).message);
    } finally {
      setEngineBusy(false);
    }
  };

  const stopEngine = async () => {
    if (!api) return;
    setEngineBusy(true);
    try {
      setEngine(await api.engine.stop());
      setEngineMessage('Local engine stopped.');
      setPendingStart(null);
    } catch (error) {
      setEngineMessage((error as Error).message);
    } finally {
      setEngineBusy(false);
    }
  };

  const llama = (settings.llamaServer as Record<string, unknown> | undefined) ?? {};
  const updateLlama = (patch: Record<string, unknown>) => update({ llamaServer: { ...llama, ...patch } });
  const provider = (settings.remoteProvider as { baseUrl?: string; model?: string } | undefined) ?? {};
  const denyList = (settings.commandDenyList as string[] | undefined) ?? [];
  const engineTone =
    engine?.state === 'running' ? 'good' : engine?.state === 'error' || engine?.state === 'unavailable' ? 'warn' : 'neutral';
  const history = [...approvals].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40);

  return (
    <div className="scrim fixed inset-0 z-40 flex items-center justify-center p-4" onClick={onClose} role="dialog" aria-label="Settings">
      <div
        className="flex h-[min(86vh,780px)] w-full max-w-4xl overflow-hidden rounded-xl border border-ink-600/80 bg-ink-900 shadow-panel"
        onClick={(event) => event.stopPropagation()}
        {...locator('settings.modal')}
      >
        <nav className="flex w-[190px] shrink-0 flex-col border-r border-ink-800 bg-ink-950/40 p-2" {...locator('settings.nav')}>
          <p className="px-2 pb-1 pt-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-600">Settings</p>
          {SETTINGS_TABS.map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={cn(
                'focus-ring flex w-full items-center rounded-md px-2 py-1.5 text-left text-[11.5px] transition',
                tab === item.id ? 'bg-ink-800 text-slate-100' : 'text-slate-400 hover:bg-ink-800/60 hover:text-slate-200',
              )}
              {...locator(`settings.tab.${item.id}`)}
            >
              {item.id === 'general' && 'General'}
              {item.id === 'permissions' && 'Permissions'}
              {item.id === 'engine' && 'Engine'}
              {item.id === 'models' && 'Models & Downloads'}
              {item.id === 'skills' && 'Skills'}
              {item.id === 'connectors' && 'Connectors'}
              {item.id === 'secrets' && 'Secrets'}
              {item.id === 'hardware' && 'Hardware'}
              {item.id === 'context' && 'Context & Memory'}
              {item.id === 'system' && 'System & About'}
            </button>
          ))}
          <p className="mt-auto px-2 pt-2 text-[9px] leading-relaxed text-slate-600">
            Everything is local. Secrets live in the OS keychain; settings.json never holds a credential.
          </p>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-ink-800 px-3">
            <p className="flex-1 text-[12.5px] font-semibold text-slate-100">
              {SETTINGS_TABS.find((item) => item.id === tab)?.label}
            </p>
            <Badge tone={info?.mock ? 'info' : 'good'} dot>
              {info?.mock ? 'MOCK' : 'LIVE'}
            </Badge>
            <Button size="sm" variant="ghost" onClick={() => void save()} disabled={saving}>
              {saving ? <Spinner /> : <Save size={12} />} Save
            </Button>
            <button onClick={onClose} className="focus-ring rounded-md p-1 text-slate-500 hover:text-slate-200" aria-label="Close settings">
              <X size={15} />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-auto p-3">
            {message && (
              <div className="mb-3">
                <Notice tone="info" onDismiss={() => setMessage(null)}>
                  {message}
                </Notice>
              </div>
            )}

            {tab === 'general' && (
              <div className="space-y-3">
                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-2 text-[11px] font-semibold text-slate-300">Appearance</p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Field label="Theme">
                      <select
                        value={theme}
                        onChange={(event) => onTheme(event.target.value === 'light' ? 'light' : 'dark')}
                        className={inputClass}
                        {...locator('settings.general.theme')}
                      >
                        <option value="dark">dark (charcoal)</option>
                        <option value="light">light</option>
                      </select>
                    </Field>
                    <Field label="Language">
                      <select value="en" className={inputClass} disabled>
                        <option value="en">English</option>
                      </select>
                    </Field>
                  </div>
                </div>

                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-2 text-[11px] font-semibold text-slate-300">Startup and panels</p>
                  <label className="flex items-center gap-2 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={Boolean(llama.autoStart)}
                      onChange={(event) => void updateLlama({ autoStart: event.target.checked })}
                      className="h-3.5 w-3.5 accent-teal-500"
                    />
                    Start the local engine on launch (approved binary only)
                  </label>
                  <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                    <Field label="Auto-open aux panel" hint="Controls the rail on launch.">
                      <select
                        value={String(settings.autoOpenAux ?? 'remember')}
                        onChange={(event) => void update({ autoOpenAux: event.target.value })}
                        className={inputClass}
                        {...locator('settings.general.aux')}
                      >
                        <option value="remember">remember last panel</option>
                        <option value="closed">start collapsed</option>
                        <option value="context">always start on Context</option>
                      </select>
                    </Field>
                    <Field label="Default download mirror" hint="Applied to model pulls; leave empty for huggingface.co.">
                      <input
                        value={String(settings.downloadMirror ?? '')}
                        onChange={(event) => void update({ downloadMirror: event.target.value })}
                        placeholder="https://hf-mirror.example"
                        className={cn(inputClass, 'mono')}
                      />
                    </Field>
                  </div>
                </div>

                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-1 text-[11px] font-semibold text-slate-300">Guided tour</p>
                  <p className="text-[10px] leading-relaxed text-slate-500">
                    The four-step coach mark runs once. Reset it to see the anchors explained again.
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-2"
                    onClick={() => {
                      try {
                        window.localStorage.removeItem(COACH_MARK_KEY);
                      } catch {
                        // ignore
                      }
                      setMessage('Coach marks reset. They show again on the next launch.');
                    }}
                    {...locator('settings.general.resetCoach')}
                  >
                    Reset coach marks
                  </Button>
                </div>
              </div>
            )}

            {tab === 'permissions' && (
              <div className="space-y-3">
                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-1 text-[11px] font-semibold text-slate-300">Approval tiers (enforced)</p>
                  <div className="space-y-0.5">
                    {POLICY.map(([tier, behaviour, detail]) => (
                      <div key={tier} className="flex items-start gap-2 border-b border-ink-800/60 py-1 last:border-0">
                        <span className="mono w-24 shrink-0 text-[10px] text-slate-400">{tier}</span>
                        <Badge tone={behaviour === 'Automatic' ? 'good' : 'warn'}>{behaviour}</Badge>
                        <span className="text-[10px] leading-relaxed text-slate-500">{detail}</span>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 flex items-start gap-1.5 text-[10px] leading-relaxed text-slate-600">
                    <ShieldCheck size={11} className="mt-0.5 shrink-0" />
                    Auto-accept for writes, exec, network, destructive and deploy is blocked by project policy. Reads stay automatic.
                  </p>
                  <select value="reads-only" disabled className={cn(inputClass, 'mt-2 h-7 text-[10.5px]')} {...locator('settings.permissions.autoAccept')}>
                    <option value="reads-only">auto-accept policy: reads only (enforced)</option>
                  </select>
                </div>

                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-1 text-[11px] font-semibold text-slate-300">Denied commands</p>
                  <p className="mb-2 text-[10px] leading-relaxed text-slate-500">
                    One substring per line. A request whose command contains a denial is refused before it reaches the queue.
                  </p>
                  <textarea
                    value={denyDraft}
                    onChange={(event) => setDenyDraft(event.target.value)}
                    rows={4}
                    placeholder={'rm -rf /\nformat c:'}
                    className={cn(inputClass, 'mono resize-none')}
                    {...locator('settings.permissions.denyList')}
                  />
                  <p className="mt-1 text-[9.5px] text-slate-600">
                    {denyList.length} stored · saved with the Save button. Allow-list entries never skip an approval.
                  </p>
                </div>

                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-1.5 text-[11px] font-semibold text-slate-300">Approval history</p>
                  {history.length === 0 ? (
                    <p className="text-[10.5px] text-slate-500">No requests recorded in this run.</p>
                  ) : (
                    <div className="max-h-56 space-y-1 overflow-auto">
                      {history.map((approval) => (
                        <div key={approval.id} className="flex items-center gap-2 rounded border border-ink-800 bg-ink-950 px-2 py-1">
                          <Badge tone={approval.status === 'approved' ? 'good' : approval.status === 'pending' ? 'warn' : 'bad'}>
                            {approval.status}
                          </Badge>
                          <span className="mono text-[9.5px] text-slate-500">{approval.tier}</span>
                          <span className="min-w-0 flex-1 truncate text-[10.5px] text-slate-300">{approval.title}</span>
                          {approval.status === 'pending' && (
                            <Button size="xs" variant="primary" onClick={() => void onDecide(approval.id, true)}>
                              Approve
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'engine' && (
              <div className="space-y-3">
                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[11px] font-semibold text-slate-300">Local engine · llama-server</p>
                    <Badge tone={engineTone}>{engine?.state ?? 'unknown'}</Badge>
                    {engine?.baseUrl && <span className="mono text-[10px] text-slate-500">{engine.baseUrl}</span>}
                  </div>
                  <p className="mt-1 text-[10px] leading-relaxed text-slate-500">{engine?.message ?? 'Checking the local engine…'}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Button size="xs" variant="ghost" onClick={() => void installEngine()} disabled={installBusy || engineBusy} {...locator('settings.engine.install')}>
                      {installBusy ? <Spinner /> : <Download size={10} />} Install engine
                    </Button>
                    <Button size="xs" variant="primary" onClick={() => void startEngine()} disabled={engineBusy || engine?.state === 'running'} {...locator('settings.engine.start')}>
                      {engineBusy ? <Spinner /> : <Play size={10} />} Start
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => void stopEngine()} disabled={engineBusy || !engine || engine.state === 'stopped'} {...locator('settings.engine.stop')}>
                      <Power size={10} /> Stop
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => void refreshEngine()} disabled={engineBusy} {...locator('settings.engine.refresh')}>
                      <RefreshCw size={10} /> Refresh status
                    </Button>
                  </div>

                  {pendingStart && (
                    <Notice tone="warn" title="Approval needed" onDismiss={() => setPendingStart(null)}>
                      <p className="mb-1.5">{pendingStart.detail}</p>
                      <div className="flex gap-1.5">
                        <Button
                          size="xs"
                          variant="primary"
                          onClick={async () => {
                            if (!api) return;
                            await api.permissions.decide(pendingStart.id, true);
                            const result = await api.engine.start(pendingStart.id);
                            setEngine(result.status);
                            setPendingStart(null);
                          }}
                          {...locator('settings.engine.approveStart')}
                        >
                          <ShieldCheck size={10} /> Approve &amp; start
                        </Button>
                        <Button size="xs" variant="ghost" onClick={() => setPendingStart(null)}>
                          Cancel
                        </Button>
                      </div>
                    </Notice>
                  )}

                  {installApproval && (
                    <Notice tone="warn" title="Approval needed" onDismiss={() => setInstallApproval(null)}>
                      <p className="mb-1.5">{installApproval.detail}</p>
                      <div className="flex gap-1.5">
                        <Button
                          size="xs"
                          variant="primary"
                          disabled={installBusy}
                          onClick={async () => {
                            if (!api) return;
                            await api.permissions.decide(installApproval.id, true);
                            await installEngine(installApproval.id);
                          }}
                          {...locator('settings.engine.approveDownload')}
                        >
                          <ShieldCheck size={10} /> Approve &amp; download
                        </Button>
                        <Button size="xs" variant="ghost" onClick={() => setInstallApproval(null)}>
                          Cancel
                        </Button>
                      </div>
                    </Notice>
                  )}

                  {installBusy && installProgress && (
                    <p className="mt-1.5 text-[10px] text-slate-500">
                      {installProgress.percent}% · {bytes(installProgress.received)}
                      {installProgress.total > 0 ? ` of ${bytes(installProgress.total)}` : ''}
                    </p>
                  )}
                  {engineMessage && <p className="mt-1 text-[10px] text-slate-400">{engineMessage}</p>}
                  {installMessage && (
                    <pre className="mono mt-2 max-h-28 overflow-auto whitespace-pre-wrap rounded border border-ink-800 bg-ink-950 p-2 text-[9px] leading-relaxed text-slate-400">
                      {installMessage}
                    </pre>
                  )}
                </div>

                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-2 text-[11px] font-semibold text-slate-300">Model and offload</p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Field label="Model">
                      <select
                        value={String(llama.modelId ?? '')}
                        onChange={(event) => void updateLlama({ modelId: event.target.value || undefined })}
                        className={inputClass}
                        {...locator('settings.engine.model')}
                      >
                        <option value="">auto — largest installed</option>
                        {(engine?.installedModels ?? []).map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.displayName} · {model.tier}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="llama-server executable">
                      <input
                        value={String(llama.binaryPath ?? '')}
                        onChange={(event) => void updateLlama({ binaryPath: event.target.value || undefined })}
                        placeholder="auto: runtime folder, then PATH"
                        className={cn(inputClass, 'mono')}
                        {...locator('settings.engine.binary')}
                      />
                    </Field>
                  </div>
                  <div className="mt-2 grid gap-2.5 sm:grid-cols-3">
                    <Field label="Context / KV (ctx)">
                      <input
                        type="number"
                        min={512}
                        step={512}
                        value={Number(llama.contextSize ?? 8192)}
                        onChange={(event) => void updateLlama({ contextSize: Number(event.target.value) })}
                        className={inputClass}
                        {...locator('settings.engine.ctx')}
                      />
                    </Field>
                    <Field label="GPU layers (-1 = all)">
                      <input
                        type="number"
                        min={-1}
                        value={Number(llama.gpuLayers ?? -1)}
                        onChange={(event) => void updateLlama({ gpuLayers: Number(event.target.value) })}
                        className={inputClass}
                        {...locator('settings.engine.offload')}
                      />
                    </Field>
                    <Field label="Threads">
                      <input
                        type="number"
                        min={1}
                        value={Number(llama.threads ?? 0)}
                        onChange={(event) => void updateLlama({ threads: event.target.value ? Number(event.target.value) : undefined })}
                        className={inputClass}
                      />
                    </Field>
                  </div>
                  <label className="mt-2 flex items-start gap-2 text-[10px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.visionEnabled)}
                      onChange={(event) => void update({ visionEnabled: event.target.checked })}
                      className="mt-0.5 h-3.5 w-3.5 accent-teal-500"
                    />
                    <span>
                      Send screenshots to the model (vision)
                      <span className="mt-0.5 block text-[9px] leading-relaxed text-slate-600">
                        Requires a vision-capable model (mmproj projector or a remote vision model). Off by default.
                      </span>
                    </span>
                  </label>
                  {engine && engine.logs.length > 0 && (
                    <pre className="mono mt-2 max-h-28 overflow-auto rounded border border-ink-800 bg-ink-950 p-2 text-[9px] leading-relaxed text-slate-400">
                      {engine.logs.slice(-20).join('\n')}
                    </pre>
                  )}
                </div>

                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-2 text-[11px] font-semibold text-slate-300">OpenAI-compatible endpoint</p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Field label="Base URL">
                      <input
                        value={provider.baseUrl ?? ''}
                        onChange={(event) => void update({ remoteProvider: { ...provider, baseUrl: event.target.value } })}
                        placeholder="http://127.0.0.1:8080"
                        className={cn(inputClass, 'mono')}
                      />
                    </Field>
                    <Field label="Model name">
                      <input
                        value={provider.model ?? ''}
                        onChange={(event) => void update({ remoteProvider: { ...provider, model: event.target.value } })}
                        placeholder="qwen3-coder"
                        className={cn(inputClass, 'mono')}
                      />
                    </Field>
                  </div>
                  <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                    <Field label="Engine preference">
                      <select
                        value={String(settings.enginePreference ?? 'auto')}
                        onChange={(event) => void update({ enginePreference: event.target.value })}
                        className={inputClass}
                      >
                        <option value="auto">auto — local, then remote</option>
                        <option value="llama-server">local llama-server only</option>
                        <option value="remote">remote endpoint only</option>
                        <option value="mock">mock (no inference)</option>
                      </select>
                    </Field>
                    <Field label="Terminal timeout (ms)">
                      <input
                        type="number"
                        min={1000}
                        step={1000}
                        value={Number(settings.terminalTimeoutMs ?? 120000)}
                        onChange={(event) => void update({ terminalTimeoutMs: Number(event.target.value) })}
                        className={inputClass}
                      />
                    </Field>
                  </div>
                  <label className="mt-2 flex items-center gap-2 text-[10px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.allowNetworkResearch)}
                      onChange={(event) => void update({ allowNetworkResearch: event.target.checked })}
                      className="h-3.5 w-3.5 accent-teal-500"
                    />
                    Allow web research (still approval-gated per request)
                  </label>
                </div>
              </div>
            )}

            {tab === 'models' && (
              <div className="space-y-3">
                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-1.5 text-[11px] font-semibold text-slate-300">Storage</p>
                  <KeyValue label="Model storage" value={<span className="mono text-[9.5px]">{info?.dataRoot ? `${info.dataRoot}\\models` : 'app data'}</span>} />
                  <KeyValue label="Catalog" value="bundled seed + pulled entries" />
                  <Button
                    size="xs"
                    variant="ghost"
                    className="mt-1.5"
                    onClick={() => {
                      void api?.models.list().then((list) => setMessage(`Catalog refreshed: ${list.length} entries.`));
                    }}
                    {...locator('settings.models.refresh')}
                  >
                    <RefreshCw size={10} /> Refresh catalog
                  </Button>
                  <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                    <Field label="Download mirror" hint="Passed to pulls as --mirror.">
                      <input
                        value={String(settings.downloadMirror ?? '')}
                        onChange={(event) => void update({ downloadMirror: event.target.value })}
                        placeholder="https://hf-mirror.example"
                        className={cn(inputClass, 'mono')}
                        {...locator('settings.models.mirror')}
                      />
                    </Field>
                    <Field label="Proxy" hint="Proxy support is not wired into the downloader in this build; recorded only.">
                      <input
                        value={String(settings.downloadProxy ?? '')}
                        onChange={(event) => void update({ downloadProxy: event.target.value })}
                        placeholder="http://127.0.0.1:8080"
                        className={cn(inputClass, 'mono')}
                      />
                    </Field>
                  </div>
                </div>

                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-1.5 text-[11px] font-semibold text-slate-300">Download history</p>
                  {downloads.length === 0 ? (
                    <p className="text-[10.5px] text-slate-500">No downloads in this run.</p>
                  ) : (
                    <div className="space-y-1">
                      {downloads.map((item) => (
                        <div key={item.id} className="flex items-center gap-2 rounded border border-ink-800 bg-ink-950 px-2 py-1">
                          <span className="mono min-w-0 flex-1 truncate text-[10px] text-slate-300">{item.id}</span>
                          <Badge tone={item.state === 'done' ? 'good' : item.state === 'error' ? 'bad' : 'info'}>{item.state}</Badge>
                          {['downloading', 'resolving', 'verifying', 'queued', 'paused'].includes(item.state) && (
                            <Button size="xs" variant="ghost" title="Cancel" onClick={() => void api?.models.cancel(item.id)} {...locator('settings.models.cancel')}>
                              <X size={10} />
                            </Button>
                          )}
                          {(item.state === 'error' || item.state === 'cancelled') && (
                            <Button size="xs" variant="ghost" title="Retry" onClick={() => void api?.models.execute(`/model pull ${item.id}`)}>
                              Retry
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'skills' && (
              <div className="h-[560px]">
                <SkillsPanel onApprovalsChanged={onInfoChanged} />
              </div>
            )}

            {tab === 'connectors' && (
              <div className="space-y-2">
                <Notice tone="info" title="Bundled connector registry">
                  Connectors are declared in code with an explicit transport and capability set. Remote connectors stay stubs until an endpoint
                  and credentials exist; every call needs approval.
                </Notice>
                {connectors.map((connector) => (
                  <div key={connector.id} className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5" {...locator('settings.connectors.row')}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Plug size={11} className="text-slate-500" />
                      <p className="text-[11px] font-semibold text-slate-200">{connector.name}</p>
                      <Badge tone={connector.status === 'available' ? 'good' : 'neutral'}>{connector.status}</Badge>
                      <Badge tone={connector.transport === 'local' ? 'accent' : 'info'}>{connector.transport}</Badge>
                      {connector.requiresApproval && <Badge tone="warn">approval</Badge>}
                      <span className="mono ml-auto text-[9px] text-slate-600">{connector.id}</span>
                    </div>
                    <p className="mt-1 text-[10px] leading-relaxed text-slate-500">{connector.description}</p>
                    <p className="mt-1 text-[9.5px] text-slate-600">
                      Tools: <span className="mono text-slate-400">{connector.capabilities.join(', ') || 'none'}</span>
                      {connector.envVars.length > 0 && <> · Env: <span className="mono">{connector.envVars.join(', ')}</span></>}
                    </p>
                    {connector.notes && <p className="mt-0.5 text-[9.5px] text-slate-600">{connector.notes}</p>}
                  </div>
                ))}
                {connectors.length === 0 && <p className="text-[11px] text-slate-500">No connectors reported.</p>}
                <Button size="sm" variant="ghost" onClick={() => setTab('secrets')}>
                  <KeyRound size={12} /> Manage connector secrets
                </Button>
              </div>
            )}

            {tab === 'secrets' && (
              <div className="space-y-3">
                <Notice tone={secrets?.encryption === 'os-keychain' ? 'good' : 'warn'} title="OS keychain">
                  {secrets?.encryption === 'os-keychain'
                    ? 'Values are encrypted with Electron safeStorage (DPAPI / Keychain / libsecret). The renderer can never read a value back.'
                    : (secrets?.reason ?? 'Checking keychain availability…')}
                </Notice>
                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-2 text-[11px] font-semibold text-slate-300">Store a secret</p>
                  <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                    <Field label="Name">
                      <input value={secretName} onChange={(event) => setSecretName(event.target.value)} className={cn(inputClass, 'mono')} />
                    </Field>
                    <Field label="Value">
                      <input
                        type="password"
                        value={secretValue}
                        onChange={(event) => setSecretValue(event.target.value)}
                        placeholder="never shown again"
                        className={cn(inputClass, 'mono')}
                        {...locator('settings.secrets.value')}
                      />
                    </Field>
                    <Button variant="primary" onClick={() => void storeSecret()} disabled={!secretValue.trim()} {...locator('settings.secrets.save')}>
                      <ShieldCheck size={12} /> Save to store
                    </Button>
                  </div>
                </div>
                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-1.5 text-[11px] font-semibold text-slate-300">Stored names</p>
                  {!secrets || secrets.names.length === 0 ? (
                    <p className="text-[11px] text-slate-500">No secrets stored.</p>
                  ) : (
                    <ul className="space-y-1">
                      {secrets.names.map((name) => (
                        <li key={name} className="flex items-center justify-between rounded border border-ink-800 bg-ink-950 px-2 py-1">
                          <span className="mono text-[11px] text-slate-300">{name}</span>
                          <button onClick={() => void removeSecret(name)} className="flex items-center gap-1 text-[10px] text-rose-300 hover:text-rose-200" {...locator('settings.secrets.remove')}>
                            <Trash2 size={10} /> Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {tab === 'hardware' && (
              <div className="h-[560px]">
                <div {...locator('settings.hardware.rescan')}>
                  <HardwarePanel />
                </div>
              </div>
            )}

            {tab === 'context' && (
              <div className="space-y-3">
                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-1.5 text-[11px] font-semibold text-slate-300">Compaction thresholds</p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {[
                      ['0.70', 'Warn', 'Show pressure, plan extraction.'],
                      ['0.80', 'Compact', 'Deterministic extraction, then summarise, then verify integrity.'],
                      ['0.90', 'Hard stop', 'Refuse new large tool output until compaction finishes.'],
                    ].map(([level, action, detail]) => (
                      <div key={level} className="rounded-lg border border-ink-800 bg-ink-950/60 p-2">
                        <div className="flex items-center justify-between">
                          <span className="mono text-[12px] font-semibold text-accent-300">{level}</span>
                          <Badge tone={action === 'Hard stop' ? 'bad' : action === 'Compact' ? 'warn' : 'info'}>{action}</Badge>
                        </div>
                        <p className="mt-1 text-[9.5px] leading-relaxed text-slate-500">{detail}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
                  <p className="mb-2 text-[11px] font-semibold text-slate-300">Memory and summaries</p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Field label="Memory retention">
                      <select
                        value={String(settings.memoryRetention ?? 'session')}
                        onChange={(event) => void update({ memoryRetention: event.target.value })}
                        className={inputClass}
                        {...locator('settings.context.retention')}
                      >
                        <option value="session">session only</option>
                        <option value="project">project lifetime</option>
                      </select>
                    </Field>
                    <Field label="Max context tokens">
                      <input
                        type="number"
                        min={2048}
                        step={1024}
                        value={Number(settings.maxContextTokens ?? 8192)}
                        onChange={(event) => void update({ maxContextTokens: Number(event.target.value) })}
                        className={inputClass}
                      />
                    </Field>
                  </div>
                  <label className="mt-2 flex items-center gap-2 text-[10px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.sessionSummaries)}
                      onChange={(event) => void update({ sessionSummaries: event.target.checked })}
                      className="h-3.5 w-3.5 accent-teal-500"
                    />
                    Write a session summary into the compaction pack
                  </label>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Button size="sm" variant="ghost" onClick={() => void onCompact()} {...locator('settings.context.compact')}>
                      Compact now
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        if (!api) return;
                        const result = await api.project.index();
                        setMessage(`Indexed ${result.files} files · ${result.symbols} symbols.`);
                      }}
                      {...locator('settings.context.reindex')}
                    >
                      <RefreshCw size={12} /> Reindex project
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {tab === 'system' && (
              <div className="grid gap-3 lg:grid-cols-2">
                <div className="space-y-3">
                  <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                    <p className="mb-1 text-[11px] font-semibold text-slate-300">Environment</p>
                    <KeyValue label="Name" value={info?.name ?? 'LocaCode'} />
                    <KeyValue label="Version" value={`v${info?.version ?? '0.1.0'}`} />
                    <KeyValue label="License" value="Apache-2.0" />
                    <KeyValue label="Telemetry" value={<span className="text-emerald-300">none</span>} />
                    <KeyValue label="Runtime" value={info?.mock ? 'mock (no inference)' : 'Electron + local llama-server'} />
                    <KeyValue
                      label="Graphics"
                      value={
                        <span className="flex items-center gap-1">
                          <HardDrive size={10} /> {hardware?.profile.gpus[0]?.name ?? 'CPU only'}
                        </span>
                      }
                    />
                    <KeyValue
                      label="Git"
                      value={
                        <span className="flex items-center gap-1">
                          <GitBranch size={10} /> {info?.git.available ? (info.git.version ?? 'available') : 'unavailable'}
                        </span>
                      }
                    />
                    <p className="mono mt-1.5 break-all text-[9px] text-slate-600">{info?.dataRoot}</p>
                    {hardware && (
                      <p className="mt-1 text-[9.5px] text-slate-600">
                        {hardware.profile.cpuModel ?? 'CPU'} · {hardware.profile.cpuCores} cores · {hardware.profile.ramGb} GB RAM ·{' '}
                        {hardware.recommendation.tier.toUpperCase()} tier
                      </p>
                    )}
                  </div>

                  <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                    <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                      <RefreshCw size={11} /> Updates
                    </p>
                    <p className="text-[10px] leading-relaxed text-slate-500">{updates?.message ?? 'Checking…'}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge tone="neutral">{updates?.channel ?? 'manual'}</Badge>
                      <Badge tone={updates?.autoUpdate ? 'good' : 'neutral'}>auto: {updates?.autoUpdate ? 'on' : 'off'}</Badge>
                      <Button size="xs" variant="ghost" onClick={async () => api && setUpdates(await api.updates.check())} {...locator('settings.system.updates')}>
                        Check manually
                      </Button>
                    </div>
                  </div>

                  <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                    <p className="mb-1 text-[11px] font-semibold text-slate-300">Diagnostics</p>
                    <p className="text-[10px] leading-relaxed text-slate-500">
                      Generated only when you click export: hardware, catalog, settings and logs. No telemetry, no network call.
                    </p>
                    <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => void exportDiagnostics()} {...locator('settings.system.export')}>
                      <Download size={12} /> Export diagnostics JSON
                    </Button>
                    <p className="mt-1.5 flex items-center gap-1 text-[9px] text-slate-600">
                      <FolderCog size={10} /> Logs: <span className="mono truncate">{info?.dataRoot ? `${info.dataRoot}\\logs` : 'app data'}</span>
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                    <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                      <Wrench size={11} /> Tools ({tools.length})
                    </p>
                    <ul className="max-h-52 space-y-0.5 overflow-auto">
                      {tools.map((tool) => (
                        <li key={tool.name} className="flex items-center gap-1.5 text-[10px]">
                          <span className="mono text-slate-300">{tool.name}</span>
                          <Badge tone={tool.permission === 'read' ? 'good' : 'warn'}>{tool.permission}</Badge>
                        </li>
                      ))}
                      {tools.length === 0 && <li className="text-[10px] text-slate-500">Open a project to register workspace tools.</li>}
                    </ul>
                  </div>
                  <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                    <p className="mb-1 text-[11px] font-semibold text-slate-300">Tool audit ({audit.length})</p>
                    {audit.length === 0 ? (
                      <p className="text-[10px] text-slate-500">No tool calls recorded. Args are redacted before logging.</p>
                    ) : (
                      <ul className="max-h-52 space-y-0.5 overflow-auto">
                        {audit.slice(0, 40).map((entry) => (
                          <li key={entry.id} className="mono text-[9px] text-slate-500">
                            <span className={entry.ok ? 'text-emerald-400' : 'text-rose-400'}>{entry.ok ? 'ok' : 'err'}</span> {entry.tool} · {entry.durationMs}ms
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
