import { useEffect, useState } from 'react';
import { AlertTriangle, Archive, Gauge, Layers, ShieldCheck } from 'lucide-react';
import type { ProjectSummary } from '../../shared/ipc';
import { Badge, Empty, Notice, Panel } from '../components';
import { locator } from '../navigation';

const THRESHOLDS = [
  { level: '0.70', action: 'Warn', detail: 'Show the pressure gauge and start extraction planning.' },
  { level: '0.80', action: 'Compact', detail: 'Deterministic extraction, then summarise with SMALL, then verify integrity.' },
  { level: '0.90', action: 'Hard stop', detail: 'Refuse new large tool output until compaction completes or the user intervenes.' },
];

export default function ContextPanel({ project }: { project: ProjectSummary | null }) {
  const api = window.locacode;
  const [state, setState] = useState<string | null>(null);

  useEffect(() => {
    if (!api || !project) {
      setState(null);
      return;
    }
    void api.projectState.read().then(setState);
  }, [api, project?.root]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto" {...locator('context.readonly')}>
      <Panel
        title="Context & compaction (read-only)"
        subtitle="Token pressure is measured before every large read, tool output and model switch. No silent truncation."
        className="min-h-0 shrink-0"
      >
        <div className="space-y-3">
          <div className="grid gap-2">
            {THRESHOLDS.map((item) => (
              <div key={item.level} className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
                <div className="flex items-center justify-between">
                  <span className="mono text-sm font-semibold text-accent-300">{item.level}</span>
                  <Badge tone={item.level === '0.90' ? 'bad' : item.level === '0.80' ? 'warn' : 'info'}>{item.action}</Badge>
                </div>
                <p className="mt-1 text-[10px] leading-relaxed text-slate-500">{item.detail}</p>
              </div>
            ))}
          </div>

          <Notice tone="info" title="What survives compaction">
            <ul className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1">
              {[
                'Active task and acceptance criteria',
                'Constraints and decided architecture',
                'Approvals and their status',
                'Changed files with hashes',
                'Last exact errors and test results',
                'Open assumptions and questions',
                'Routing and safety state',
                'Next actions',
              ].map((item) => (
                <li key={item}>• {item}</li>
              ))}
            </ul>
          </Notice>

          <div className="grid gap-2">
            <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300"><Gauge size={14} /> Token accounting</p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Reserved output tokens, tool schema tokens and a safety margin are subtracted from the model window before the gauge is computed.
              </p>
            </div>
            <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300"><ShieldCheck size={14} /> Integrity check</p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                A compacted pack is rejected if any required field is missing. The previous pack stays resumable; nothing is silently dropped.
              </p>
            </div>
            <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300"><Archive size={14} /> Artifacts</p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Full tool output, diffs, logs and research pages are written to the artifact store and referenced by hash.
              </p>
            </div>
            <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300"><Layers size={14} /> Context Pack</p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Sections are priority-ordered. ProjectState.md is injected at priority 88 so local models see verified task state, not chat noise.
              </p>
            </div>
          </div>

          <Notice tone="warn" title="Current limitation">
            <span className="flex items-start gap-1.5">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              The renderer shows the policy and the project ledger. Live compaction events are emitted by the orchestrator once a real engine is
              configured; mock mode exercises the same deterministic pipeline in tests.
            </span>
          </Notice>
        </div>
      </Panel>

      <Panel title="ProjectState.md" subtitle={project?.root} className="min-h-[160px] flex-1">
        {!project ? (
          <Empty title="No project open" body="Open a folder to view its verified work ledger." />
        ) : state ? (
          <pre className="mono whitespace-pre-wrap text-[10px] leading-relaxed text-slate-300">{state}</pre>
        ) : (
          <Empty
            title="No ledger yet"
            body="Create ProjectState.md from the Project panel. It becomes the ground truth for done/active/pending work."
          />
        )}
      </Panel>
    </div>
  );
}
