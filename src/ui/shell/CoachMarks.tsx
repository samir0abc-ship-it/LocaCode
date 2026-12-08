import { useEffect, useState } from 'react';
import { ArrowRight, Boxes, Command, FolderTree, Gauge } from 'lucide-react';
import { Button } from '../components';

const KEY = 'locacode-coach-marks-v2';

const STEPS = [
  {
    icon: <Command size={16} />,
    title: 'Work is home',
    body: 'Type what you want. Tool calls appear as collapsible cards, and approvals show up inline before anything runs.',
  },
  {
    icon: <Boxes size={16} />,
    title: 'Models are one click away',
    body: 'Press ⌘2 to pick your big and small models, download new ones, and watch the queue.',
  },
  {
    icon: <FolderTree size={16} />,
    title: 'Panels live on the right',
    body: 'Browser, terminal, files, changes, tasks and context are in the rail. ⌘J reopens the last one.',
  },
  {
    icon: <Gauge size={16} />,
    title: 'Projects and history on the left',
    body: 'Open a project, start a new session, or jump back into an earlier one from the sidebar.',
  },
];

/**
 * First-run coach marks: four skippable steps shown once. The extra line points at the two places
 * that hold everything else (Settings and the palette).
 */
export default function CoachMarks() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);

  useEffect(() => {
    try {
      if (!window.localStorage.getItem(KEY)) setOpen(true);
    } catch {
      setOpen(false);
    }
  }, []);

  const finish = () => {
    try {
      window.localStorage.setItem(KEY, new Date().toISOString());
    } catch {
      // Still close for this run.
    }
    setOpen(false);
  };

  if (!open) return null;
  const current = STEPS[step]!;
  const last = step === STEPS.length - 1;

  return (
    <div className="scrim fixed inset-0 z-50 flex items-end justify-center px-4 pb-16" role="dialog" aria-label="Getting started">
      <div className="w-full max-w-md rounded-xl border border-ink-600/80 bg-ink-900 p-4 shadow-panel" data-locator="coachmarks">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-accent-500/30 bg-accent-500/10 text-accent-300">
            {current.icon}
          </span>
          <p className="flex-1 text-[13px] font-semibold text-slate-100">{current.title}</p>
          <span className="text-[10px] text-slate-600">
            {step + 1}/{STEPS.length}
          </span>
        </div>
        <p className="mt-2 text-[11.5px] leading-relaxed text-slate-400">{current.body}</p>
        {last && (
          <p className="mt-2 rounded-md border border-ink-800 bg-ink-950/60 px-2 py-1.5 text-[10.5px] text-slate-500">
            Everything else lives in Settings (⌘,) and the command palette (⌘K).
          </p>
        )}
        <div className="mt-3 flex items-center justify-between">
          <Button size="sm" variant="ghost" onClick={finish}>
            Skip
          </Button>
          <div className="flex items-center gap-1.5">
            {step > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setStep((value) => value - 1)}>
                Back
              </Button>
            )}
            <Button size="sm" variant="primary" onClick={() => (last ? finish() : setStep((value) => value + 1))}>
              {last ? 'Start working' : 'Next'} {!last && <ArrowRight size={12} />}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export const COACH_MARK_KEY = KEY;
