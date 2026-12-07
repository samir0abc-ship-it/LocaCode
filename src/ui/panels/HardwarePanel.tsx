import { useEffect, useState } from 'react';
import { Cpu, Gauge, RefreshCw } from 'lucide-react';
import type { HardwarePayload } from '../../shared/ipc';
import { Badge, Button, KeyValue, Notice, Panel, Spinner } from '../components';

export default function HardwarePanel() {
  const api = window.locacode;
  const [payload, setPayload] = useState<HardwarePayload | null>(null);
  const [simulation, setSimulation] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (nextSimulation?: string) => {
    if (!api) return;
    setBusy(true);
    try {
      setPayload(await api.hardware.scan(nextSimulation || undefined));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, [api]);

  const profile = payload?.profile;
  const recommendation = payload?.recommendation;

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_400px] gap-4">
      <Panel
        title="Hardware"
        subtitle="The app never overclaims VRAM. If a value cannot be verified, it is reported as 0 and fit checks stay conservative."
        actions={
          <Button size="sm" variant="ghost" onClick={() => void load(simulation)} disabled={busy}>
            {busy ? <Spinner /> : <RefreshCw size={13} />} Rescan
          </Button>
        }
        className="min-h-0"
      >
        {!profile ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-500">Scanning hardware…</div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300"><Cpu size={14} /> CPU</p>
                <p className="mt-1 text-[11px] text-slate-400">{profile.cpuModel ?? 'Unknown CPU'}</p>
                <p className="text-[11px] text-slate-500">{profile.cpuCores} cores</p>
              </div>
              <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300"><Gauge size={14} /> Memory</p>
                <p className="mt-1 text-[11px] text-slate-400">{profile.ramGb} GB RAM</p>
                <p className="text-[11px] text-slate-500">{profile.diskFreeGb} GB free disk</p>
              </div>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-semibold text-slate-300">GPUs</p>
              {profile.gpus.length === 0 ? (
                <Notice tone="warn">No GPU detected. SMALL/NANO on CPU or a remote provider is the supported path.</Notice>
              ) : (
                <div className="space-y-1.5">
                  {profile.gpus.map((gpu) => (
                    <div key={`${gpu.vendor}:${gpu.name}`} className="flex items-center justify-between rounded-lg border border-ink-800 bg-ink-950/60 px-3 py-2">
                      <span className="truncate text-[11px] text-slate-300">{gpu.name}</span>
                      <Badge tone={gpu.vramGb >= 6 ? 'good' : 'neutral'}>
                        {gpu.vramGb > 0 ? `${gpu.vramGb} GB VRAM` : 'VRAM unknown'}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
              <p className="mb-1 text-xs font-semibold text-slate-300">Simulate a machine</p>
              <p className="mb-2 text-[10px] text-slate-500">Useful for development without a GPU. This only changes fit calculations; it does not load a model.</p>
              <div className="flex gap-2">
                <select
                  value={simulation}
                  onChange={(event) => setSimulation(event.target.value)}
                  className="focus-ring flex-1 rounded-lg border border-ink-700 bg-ink-900 px-2 py-1.5 text-[11px]"
                >
                  <option value="">Live hardware</option>
                  {payload?.simulations.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <Button size="sm" onClick={() => void load(simulation)} disabled={busy}>
                  Apply
                </Button>
              </div>
              {profile.simulated && <p className="mt-1 text-[10px] text-rose-300">Showing simulated profile: {profile.source}</p>}
            </div>
          </div>
        )}
      </Panel>

      <Panel title="Recommendation" className="min-h-0">
        {!recommendation ? (
          <p className="text-sm text-slate-500">Waiting for hardware scan…</p>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge tone={recommendation.canRunBig ? 'good' : 'warn'}>{recommendation.tier.toUpperCase()} tier</Badge>
              <Badge tone={recommendation.remoteSuggested ? 'info' : 'neutral'}>
                {recommendation.remoteSuggested ? 'remote recommended' : 'local capable'}
              </Badge>
            </div>

            <div>
              <KeyValue label="Max context" value={recommendation.maxContext.toLocaleString()} />
              <KeyValue label="Suggested quant" value={recommendation.suggestedQuant} />
              <KeyValue label="Keep SMALL resident" value={recommendation.keepSmallResident ? 'yes' : 'no'} />
              <KeyValue label="BIG model" value={recommendation.canRunBig ? 'supported' : 'not recommended'} />
            </div>

            <div>
              <p className="mb-1 text-xs font-semibold text-slate-300">Rationale</p>
              <ul className="space-y-1 text-[11px] text-slate-400">
                {recommendation.rationale.map((line) => (
                  <li key={line}>• {line}</li>
                ))}
              </ul>
            </div>

            {recommendation.warnings.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-semibold text-rose-200">Warnings</p>
                <ul className="space-y-1 text-[11px] text-rose-100/80">
                  {recommendation.warnings.map((line) => (
                    <li key={line}>• {line}</li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <p className="mb-1 text-xs font-semibold text-slate-300">Suggested models</p>
              <div className="space-y-1">
                {recommendation.recommendedModelIds.map((id) => (
                  <p key={id} className="mono rounded bg-ink-800 px-2 py-1 text-[10px] text-slate-300">{id}</p>
                ))}
              </div>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
