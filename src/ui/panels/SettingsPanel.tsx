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
  Server,
  ShieldCheck,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { AppInfo, ConnectorInfo, SecretStatusPayload, ToolAuditView, ToolInfo, UpdateStatusPayload } from '../../shared/ipc';
import type { ApprovalRequest, EngineRuntimeStatus } from '../../shared/types';
import { Badge, Button, Field, KeyValue, Notice, Panel, Segmented, Spinner, cn, inputClass } from '../components';

type Tab = 'engine' | 'secrets' | 'connectors' | 'system';

export default function SettingsPanel({ info, onInfoChanged }: { info: AppInfo | null; onInfoChanged: () => void }) {
  const api = window.locacode;
  const [tab, setTab] = useState<Tab>('engine');
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const [secrets, setSecrets] = useState<SecretStatusPayload | null>(null);
  const [secretName, setSecretName] = useState('OPENAI_API_KEY');
  const [secretValue, setSecretValue] = useState('');

  const [updates, setUpdates] = useState<UpdateStatusPayload | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [audit, setAudit] = useState<ToolAuditView[]>([]);

  const [engine, setEngine] = useState<EngineRuntimeStatus | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);
  const [engineMessage, setEngineMessage] = useState<string | null>(null);
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);
  const [installBusy, setInstallBusy] = useState(false);
  const [installProgress, setInstallProgress] = useState<{ received: number; total: number; percent: number } | null>(null);
  const [installMessage, setInstallMessage] = useState<string | null>(null);
  const [installApproval, setInstallApproval] = useState<ApprovalRequest | null>(null);

  useEffect(() => {
    if (!api) return;
    void api.settings.get().then(setSettings);
    void api.secrets.status().then(setSecrets).catch(() => setSecrets(null));
    void api.updates.status().then(setUpdates).catch(() => setUpdates(null));
    void api.connectors.list().then(setConnectors).catch(() => setConnectors([]));
    void api.tools.list().then(setTools).catch(() => setTools([]));
    void api.tools.audit().then(setAudit).catch(() => setAudit([]));
    void api.engine.status().then(setEngine).catch(() => setEngine(null));
    const timer = window.setInterval(() => {
      void api.engine.status().then(setEngine).catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [api]);

  useEffect(() => {
    if (!api) return;
    return api.engine.onInstallProgress((progress) => setInstallProgress(progress));
  }, [api]);

  const update = (patch: Record<string, unknown>) => setSettings((current) => ({ ...current, ...patch }));

  const save = async () => {
    if (!api) return;
    setSaving(true);
    try {
      const next = await api.settings.update(settings);
      setSettings(next);
      setMessage('Settings saved locally.');
      onInfoChanged();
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
      const next = await api.secrets.set(secretName.trim(), secretValue);
      setSecrets(next);
      setSecretValue('');
      setMessage(`${secretName.trim().toUpperCase()} stored in the OS keychain.`);
    } catch (error) {
      setMessage((error as Error).message);
    }
  };

  const removeSecret = async (name: string) => {
    if (!api) return;
    const next = await api.secrets.remove(name);
    setSecrets(next);
    setMessage(`${name} removed.`);
  };

  const checkUpdates = async () => {
    if (!api) return;
    setUpdates(await api.updates.check());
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

  const approveAndInstall = async () => {
    if (!api || !installApproval) return;
    await api.permissions.decide(installApproval.id, true);
    await installEngine(installApproval.id);
  };

  const startEngine = async () => {
    if (!api) return;
    setEngineBusy(true);
    setEngineMessage(null);
    try {
      // Save first so a path or model edited above is the one that launches.
      await api.settings.update(settings);
      const result = await api.engine.start();
      setEngine(result.status);
      if (result.approvalRequired && result.approval) {
        setPendingApproval(result.approval);
        setEngineMessage('Approve the request to launch llama-server.');
      } else {
        setPendingApproval(null);
        setEngineMessage(result.status.message);
      }
    } catch (error) {
      setEngineMessage((error as Error).message);
    } finally {
      setEngineBusy(false);
    }
  };

  const approveAndStart = async () => {
    if (!api || !pendingApproval) return;
    setEngineBusy(true);
    try {
      await api.permissions.decide(pendingApproval.id, true);
      const result = await api.engine.start(pendingApproval.id);
      setEngine(result.status);
      setEngineMessage(result.status.message);
      setPendingApproval(null);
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
      setPendingApproval(null);
    } catch (error) {
      setEngineMessage((error as Error).message);
    } finally {
      setEngineBusy(false);
    }
  };

  const provider = (settings.remoteProvider as { baseUrl?: string; model?: string } | undefined) ?? {};
  const llama = (settings.llamaServer as Record<string, unknown> | undefined) ?? {};
  const updateLlama = (patch: Record<string, unknown>) =>
    update({ llamaServer: { ...llama, ...patch } });
  const engineTone =
    engine?.state === 'running' ? 'good' : engine?.state === 'error' || engine?.state === 'unavailable' ? 'warn' : 'neutral';

  return (
    <Panel
      title={
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { id: 'engine', label: 'Engine' },
            { id: 'secrets', label: 'Secrets' },
            { id: 'connectors', label: 'Connectors' },
            { id: 'system', label: 'System' },
          ]}
        />
      }
      subtitle="Everything is local. Secrets live in the OS keychain; settings.json never holds a credential."
      className="h-full"
      bodyClassName="p-3"
      actions={
        tab === 'engine' ? (
          <Button size="sm" variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? <Spinner /> : <Save size={12} />} Save
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-3">
        {message && (
          <Notice tone="info" onDismiss={() => setMessage(null)}>
            {message}
          </Notice>
        )}

        {tab === 'engine' && (
          <>
            <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Server size={12} className="text-slate-500" />
                <p className="text-[11px] font-semibold text-slate-300">Local engine · llama-server</p>
                <Badge tone={engineTone}>{engine?.state ?? 'unknown'}</Badge>
                {engine?.baseUrl && <span className="mono text-[10px] text-slate-500">{engine.baseUrl}</span>}
                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void installEngine()}
                    disabled={installBusy || engineBusy}
                    title="Download the official llama.cpp CPU build into LocaCode app data"
                  >
                    {installBusy ? <Spinner /> : <Download size={10} />} Install engine
                  </Button>
                  <Button
                    size="xs"
                    variant="primary"
                    onClick={() => void startEngine()}
                    disabled={engineBusy || engine?.state === 'running' || engine?.state === 'starting'}
                  >
                    {engineBusy ? <Spinner /> : <Play size={10} />} Start
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void stopEngine()}
                    disabled={engineBusy || !engine || engine.state === 'stopped' || engine.state === 'unavailable'}
                  >
                    <Power size={10} /> Stop
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => void refreshEngine()} disabled={engineBusy}>
                    <RefreshCw size={10} /> Refresh
                  </Button>
                </div>
              </div>
              <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
                {engine?.message ?? 'Checking the local engine…'}
              </p>
              <p className="mt-0.5 text-[10px] leading-relaxed text-slate-600">
                LocaCode launches the engine, waits until it is healthy, and stops it on quit. Starting a process needs
                approval once; auto-start reuses only that approved binary.
              </p>

              {pendingApproval && (
                <Notice tone="warn" title="Approval needed" onDismiss={() => setPendingApproval(null)}>
                  <p className="mb-1.5">{pendingApproval.detail}</p>
                  <div className="flex gap-1.5">
                    <Button size="xs" variant="primary" onClick={() => void approveAndStart()}>
                      <ShieldCheck size={10} /> Approve &amp; start
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setPendingApproval(null)}>
                      Cancel
                    </Button>
                  </div>
                </Notice>
              )}

              {engineMessage && <p className="mt-1 text-[10px] text-slate-400">{engineMessage}</p>}

              {installApproval && (
                <Notice tone="warn" title="Approval needed" onDismiss={() => setInstallApproval(null)}>
                  <p className="mb-1.5">{installApproval.detail}</p>
                  <div className="flex gap-1.5">
                    <Button size="xs" variant="primary" onClick={() => void approveAndInstall()} disabled={installBusy}>
                      <ShieldCheck size={10} /> Approve &amp; download
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setInstallApproval(null)} disabled={installBusy}>
                      Cancel
                    </Button>
                  </div>
                </Notice>
              )}

              {installBusy && installProgress && (
                <div className="mt-2">
                  <div className="h-1 overflow-hidden rounded bg-ink-800">
                    <div
                      className="h-1 rounded bg-accent-500 transition-all"
                      style={{ width: `${installProgress.percent}%` }}
                    />
                  </div>
                  <p className="mt-1 text-[10px] text-slate-500">
                    {installProgress.percent}% · {(installProgress.received / 1024 / 1024).toFixed(1)} MB
                    {installProgress.total > 0 ? ` of ${(installProgress.total / 1024 / 1024).toFixed(1)} MB` : ''}
                  </p>
                </div>
              )}

              {installMessage && (
                <pre className="mono mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded border border-ink-800 bg-ink-950 p-2 text-[9px] leading-relaxed text-slate-400">
                  {installMessage}
                </pre>
              )}

              <p className="mt-1 text-[10px] leading-relaxed text-slate-600">
                Install engine downloads the official llama.cpp CPU build from GitHub (network approval once),
                extracts it under app data, and records the path. No model weights are bundled. Starting the
                engine still asks for a separate exec approval.
              </p>

              <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                <Field label="Model">
                  <select
                    value={String(llama.modelId ?? '')}
                    onChange={(event) => updateLlama({ modelId: event.target.value || undefined })}
                    className={inputClass}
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
                    onChange={(event) => updateLlama({ binaryPath: event.target.value || undefined })}
                    placeholder="auto: runtime folder, then PATH"
                    className={cn(inputClass, 'mono')}
                  />
                </Field>
              </div>
              <div className="mt-2 grid gap-2.5 sm:grid-cols-3">
                <Field label="Context size">
                  <input
                    type="number"
                    min={512}
                    step={512}
                    value={Number(llama.contextSize ?? 8192)}
                    onChange={(event) => updateLlama({ contextSize: Number(event.target.value) })}
                    className={inputClass}
                  />
                </Field>
                <Field label="GPU layers (-1 = all)">
                  <input
                    type="number"
                    min={-1}
                    value={Number(llama.gpuLayers ?? -1)}
                    onChange={(event) => updateLlama({ gpuLayers: Number(event.target.value) })}
                    className={inputClass}
                  />
                </Field>
                <Field label="Threads (optional)">
                  <input
                    type="number"
                    min={1}
                    value={Number(llama.threads ?? 0)}
                    onChange={(event) => updateLlama({ threads: event.target.value ? Number(event.target.value) : undefined })}
                    className={inputClass}
                  />
                </Field>
              </div>
              <label className="mt-2 flex items-center gap-2 text-[10px] text-slate-400">
                <input
                  type="checkbox"
                  checked={Boolean(llama.autoStart)}
                  onChange={(event) => updateLlama({ autoStart: event.target.checked })}
                  className="h-3.5 w-3.5 accent-teal-500"
                />
                Start automatically on launch (approved binary only)
              </label>
              <label className="mt-1.5 flex items-start gap-2 text-[10px] text-slate-400">
                <input
                  type="checkbox"
                  checked={Boolean(settings.visionEnabled)}
                  onChange={(event) => update({ visionEnabled: event.target.checked })}
                  className="mt-0.5 h-3.5 w-3.5 accent-teal-500"
                />
                <span>
                  Send screenshots to the model (vision)
                  <span className="mt-0.5 block text-[9px] leading-relaxed text-slate-600">
                    Requires a vision-capable model: a llama.cpp build loaded with an mmproj projector, or a remote
                    OpenAI-compatible vision model. Off by default because text-only models reject image input.
                  </span>
                </span>
              </label>
              {engine && engine.logs.length > 0 && (
                <pre className="mono mt-2 max-h-32 overflow-auto rounded border border-ink-800 bg-ink-950 p-2 text-[9px] leading-relaxed text-slate-400">
                  {engine.logs.slice(-30).join('\n')}
                </pre>
              )}
            </div>

            <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
              <p className="mb-2 text-[11px] font-semibold text-slate-300">Reasoning</p>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                <Field label="Mode">
                  <select
                    value={String(settings.mode ?? 'balanced')}
                    onChange={(event) => update({ mode: event.target.value })}
                    className={inputClass}
                  >
                    <option value="fast">fast</option>
                    <option value="balanced">balanced</option>
                    <option value="deep">deep</option>
                  </select>
                </Field>
                <Field label="Theme">
                  <select
                    value={String(settings.theme ?? 'dark')}
                    onChange={(event) => update({ theme: event.target.value })}
                    className={inputClass}
                  >
                    <option value="dark">dark</option>
                    <option value="light">light</option>
                  </select>
                </Field>
                <Field label="Max context tokens">
                  <input
                    type="number"
                    min={2048}
                    step={1024}
                    value={Number(settings.maxContextTokens ?? 8192)}
                    onChange={(event) => update({ maxContextTokens: Number(event.target.value) })}
                    className={inputClass}
                  />
                </Field>
                <Field label="Engine">
                  <select
                    value={String(settings.enginePreference ?? 'auto')}
                    onChange={(event) => update({ enginePreference: event.target.value })}
                    className={inputClass}
                  >
                    <option value="auto">auto — local, then remote</option>
                    <option value="llama-server">local llama-server only</option>
                    <option value="remote">remote endpoint only</option>
                    <option value="mock">mock (no inference)</option>
                  </select>
                </Field>
              </div>
            </div>

            <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
              <p className="mb-1 text-[11px] font-semibold text-slate-300">OpenAI-compatible endpoint</p>
              <p className="mb-2 text-[10px] leading-relaxed text-slate-500">
                Point this at a local llama-server (recommended) or a remote provider. Keys are stored under Secrets, never here.
              </p>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <Field label="Base URL">
                  <input
                    value={provider.baseUrl ?? ''}
                    onChange={(event) => update({ remoteProvider: { ...provider, baseUrl: event.target.value } })}
                    placeholder="http://127.0.0.1:8080"
                    className={cn(inputClass, 'mono')}
                  />
                </Field>
                <Field label="Model name">
                  <input
                    value={provider.model ?? ''}
                    onChange={(event) => update({ remoteProvider: { ...provider, model: event.target.value } })}
                    placeholder="qwen3-coder"
                    className={cn(inputClass, 'mono')}
                  />
                </Field>
              </div>
            </div>

            <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
              <p className="mb-2 text-[11px] font-semibold text-slate-300">Safety</p>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <Field label="Terminal timeout (ms)">
                  <input
                    type="number"
                    min={1000}
                    step={1000}
                    value={Number(settings.terminalTimeoutMs ?? 120000)}
                    onChange={(event) => update({ terminalTimeoutMs: Number(event.target.value) })}
                    className={inputClass}
                  />
                </Field>
                <label className="flex items-center gap-2 pt-5 text-[11px] text-slate-400">
                  <input
                    type="checkbox"
                    checked={Boolean(settings.allowNetworkResearch)}
                    onChange={(event) => update({ allowNetworkResearch: event.target.checked })}
                    className="h-3.5 w-3.5 accent-teal-500"
                  />
                  Allow web research (still approval-gated per request)
                </label>
              </div>
            </div>
          </>
        )}

        {tab === 'secrets' && (
          <>
            <Notice tone={secrets?.encryption === 'os-keychain' ? 'good' : 'warn'} title="OS keychain">
              {secrets?.encryption === 'os-keychain'
                ? 'Values are encrypted with Electron safeStorage (DPAPI / Keychain / libsecret). The renderer can never read a value back.'
                : (secrets?.reason ?? 'Checking keychain availability…')}
            </Notice>

            <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-3">
              <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                <KeyRound size={12} /> Store a secret
              </p>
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
                  />
                </Field>
                <Button variant="primary" onClick={() => void storeSecret()} disabled={!secretValue.trim() || !secretName.trim()}>
                  <ShieldCheck size={12} /> Save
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
                      <button
                        onClick={() => void removeSecret(name)}
                        className="flex items-center gap-1 text-[10px] text-rose-300 hover:text-rose-200"
                      >
                        <Trash2 size={10} /> Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}

        {tab === 'connectors' && (
          <div className="grid gap-2 lg:grid-cols-2">
            {connectors.map((connector) => (
              <div key={connector.id} className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Plug size={11} className="text-slate-500" />
                  <p className="text-[11px] font-semibold text-slate-200">{connector.name}</p>
                  <Badge tone={connector.status === 'available' ? 'good' : 'neutral'}>{connector.status}</Badge>
                  <Badge tone={connector.transport === 'local' ? 'accent' : 'info'}>{connector.transport}</Badge>
                  {connector.requiresApproval && <Badge tone="warn">approval</Badge>}
                </div>
                <p className="mt-1 text-[10px] leading-relaxed text-slate-500">{connector.description}</p>
                {connector.notes && <p className="mt-1 text-[10px] leading-relaxed text-slate-600">{connector.notes}</p>}
                {connector.envVars.length > 0 && (
                  <p className="mono mt-1 text-[9px] text-slate-600">{connector.envVars.join(', ')}</p>
                )}
              </div>
            ))}
            {connectors.length === 0 && <p className="text-[11px] text-slate-500">No connectors reported.</p>}
          </div>
        )}

        {tab === 'system' && (
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="space-y-3">
              <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                <p className="mb-1 text-[11px] font-semibold text-slate-300">Environment</p>
                <KeyValue label="Mode" value={<Badge tone={info?.mock ? 'info' : 'good'}>{info?.mock ? 'mock' : 'live'}</Badge>} />
                <KeyValue label="Version" value={`v${info?.version ?? '0.1.0'}`} />
                <KeyValue
                  label="Graphics"
                  value={
                    <span className="flex items-center gap-1">
                      <HardDrive size={10} /> local-only
                    </span>
                  }
                />
                <KeyValue
                  label="Git"
                  value={
                    <span className="flex items-center gap-1">
                      <GitBranch size={10} />
                      {info?.git.available ? (info.git.version ?? 'available') : 'unavailable'}
                    </span>
                  }
                />
                <p className="mono mt-1.5 break-all text-[9px] text-slate-600">{info?.dataRoot}</p>
                {!info?.git.available && <p className="mt-1 text-[10px] text-rose-300/80">{info?.git.reason}</p>}
              </div>

              <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                  <RefreshCw size={11} /> Updates
                </p>
                {updates ? (
                  <>
                    <p className="text-[10px] leading-relaxed text-slate-500">{updates.message}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge tone="neutral">{updates.channel}</Badge>
                      <Badge tone={updates.autoUpdate ? 'good' : 'neutral'}>auto: {updates.autoUpdate ? 'on' : 'off'}</Badge>
                      <Button size="xs" variant="ghost" onClick={() => void checkUpdates()}>
                        Check manually
                      </Button>
                    </div>
                  </>
                ) : (
                  <Spinner />
                )}
              </div>

              <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                <p className="mb-1 text-[11px] font-semibold text-slate-300">Diagnostics</p>
                <p className="text-[10px] leading-relaxed text-slate-500">
                  Generated only when you click export. Hardware, catalog, settings and logs — no telemetry, no network call.
                </p>
                <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => void exportDiagnostics()}>
                  <Download size={12} /> Export diagnostics JSON
                </Button>
                <p className="mt-1.5 flex items-center gap-1 text-[9px] text-slate-600">
                  <FolderCog size={10} /> Data stays under the app-data folder.
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div className="rounded-lg border border-ink-800 bg-ink-950/40 p-2.5">
                <p className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                  <Wrench size={11} /> Tools ({tools.length})
                </p>
                <ul className="space-y-0.5">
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
                  <ul className="max-h-48 space-y-0.5 overflow-auto">
                    {audit.slice(0, 40).map((entry) => (
                      <li key={entry.id} className="mono text-[9px] text-slate-500">
                        <span className={entry.ok ? 'text-emerald-400' : 'text-rose-400'}>{entry.ok ? 'ok' : 'err'}</span> {entry.tool} ·{' '}
                        {entry.durationMs}ms
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}
