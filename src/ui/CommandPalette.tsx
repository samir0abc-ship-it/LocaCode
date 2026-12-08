import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CornerDownLeft, Search } from 'lucide-react';
import { cn } from './components';

export interface Command {
  id: string;
  label: string;
  hint?: string;
  group: string;
  /** Optional data-locator so coverage tests can prove the command is rendered. */
  locator?: string;
  run: () => void;
}

/**
 * Keyboard-first command palette (Ctrl/Cmd+K). It only navigates and triggers UI actions that the
 * user could click anyway; it never bypasses an approval.
 */
export default function CommandPalette({
  open,
  commands,
  onClose,
}: {
  open: boolean;
  commands: Command[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return commands;
    return commands.filter((command) => `${command.group} ${command.label} ${command.hint ?? ''}`.toLowerCase().includes(needle));
  }, [commands, query]);

  useEffect(() => {
    setIndex((current) => Math.min(current, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  if (!open) return null;

  const grouped = filtered.reduce<Record<string, Command[]>>((accumulator, command) => {
    (accumulator[command.group] ??= []).push(command);
    return accumulator;
  }, {});

  const execute = (command: Command | undefined) => {
    if (!command) return;
    command.run();
    onClose();
  };

  return (
    <div className="scrim fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]" onClick={onClose}>
      <div
        className="w-full max-w-xl overflow-hidden rounded-xl border border-ink-600/80 bg-ink-900 shadow-panel"
        onClick={(event) => event.stopPropagation()}
        data-locator="palette.open"
      >
        <div className="flex items-center gap-2 border-b border-ink-800 px-3">
          <Search size={14} className="text-slate-500" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') onClose();
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setIndex((current) => Math.min(current + 1, filtered.length - 1));
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setIndex((current) => Math.max(current - 1, 0));
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                execute(filtered[index]);
              }
            }}
            placeholder="Jump to a panel, open a project, run a gate…"
            className="h-11 flex-1 bg-transparent text-[13px] text-slate-100 outline-none placeholder:text-slate-600"
          />
          <kbd className="mono rounded border border-ink-700 px-1.5 py-0.5 text-[10px] text-slate-500">esc</kbd>
        </div>

        <div className="max-h-[52vh] overflow-auto p-1.5">
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-[11px] text-slate-500">No matching commands.</p>
          ) : (
            Object.entries(grouped).map(([group, items]) => (
              <div key={group} className="mb-1">
                <p className="px-2 py-1 text-[9px] font-semibold uppercase tracking-[0.1em] text-slate-600">{group}</p>
                {items.map((command) => {
                  const position = filtered.indexOf(command);
                  return (
                    <button
                      key={command.id}
                      onMouseEnter={() => setIndex(position)}
                      onClick={() => execute(command)}
                      data-locator={command.locator}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition',
                        position === index ? 'bg-accent-500/10 text-accent-200' : 'text-slate-300 hover:bg-ink-800/60',
                      )}
                    >
                      <ArrowRight size={11} className={position === index ? 'text-accent-400' : 'text-slate-600'} />
                      <span className="flex-1 truncate">{command.label}</span>
                      {command.hint && <span className="mono truncate text-[10px] text-slate-600">{command.hint}</span>}
                      {position === index && <CornerDownLeft size={10} className="text-slate-500" />}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
