import type { ReactNode } from 'react';
import { FolderTree, Gauge, Globe, KanbanSquare, ShieldCheck, SquareTerminal, X } from 'lucide-react';
import { IconButton, cn } from '../components';
import { RAIL_TABS, locator, type RailTab } from '../navigation';

const ICONS: Record<RailTab, ReactNode> = {
  browser: <Globe size={16} />,
  terminal: <SquareTerminal size={16} />,
  files: <FolderTree size={16} />,
  changes: <ShieldCheck size={16} />,
  tasks: <KanbanSquare size={16} />,
  context: <Gauge size={16} />,
};

/**
 * Anchor D — the right toggle rail. Six icons, always visible, tooltips on every one. Clicking the
 * active icon collapses the panel; the panel remembers the last opened tab for ⌘J.
 */
export default function Rail({
  active,
  open,
  pendingCount,
  tasksNeedingAttention,
  children,
  onSelect,
  onToggleLast,
}: {
  active: RailTab | null;
  open: boolean;
  pendingCount: number;
  tasksNeedingAttention: boolean;
  children: ReactNode;
  onSelect: (tab: RailTab) => void;
  onToggleLast: () => void;
}) {
  const label = active ? RAIL_TABS.find((tab) => tab.id === active)?.label : 'panel';
  return (
    <div className="flex min-h-0 shrink-0" {...locator('shell.rail')}>
      {open && active && (
        <section
          className="flex w-[400px] min-w-0 flex-col border-l border-ink-800 bg-ink-900/60"
          {...locator(`rail.panel.${active}`)}
        >
          <header className="flex h-9 shrink-0 items-center gap-2 border-b border-ink-800 px-2.5">
            <span className="text-slate-500">{ICONS[active]}</span>
            <p className="flex-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-400">{label}</p>
            <IconButton label="Collapse panel (⌘J)" onClick={onToggleLast}>
              <X size={13} />
            </IconButton>
          </header>
          <div className="min-h-0 flex-1 overflow-hidden p-2">{children}</div>
        </section>
      )}

      <nav className="flex w-11 shrink-0 flex-col items-center gap-1 border-l border-ink-800 bg-ink-900/40 py-2">
        {RAIL_TABS.map((tab) => {
          const isActive = open && active === tab.id;
          const badge =
            tab.id === 'changes' && pendingCount > 0
              ? pendingCount
              : tab.id === 'tasks' && tasksNeedingAttention
                ? 1
                : 0;
          return (
            <button
              key={tab.id}
              onClick={() => onSelect(tab.id)}
              title={`${tab.label} (${tab.shortcut})`}
              aria-label={tab.label}
              aria-pressed={isActive}
              className={cn(
                'focus-ring relative flex h-8 w-8 items-center justify-center rounded-md transition',
                isActive ? 'bg-ink-700 text-accent-200' : 'text-slate-500 hover:bg-ink-800 hover:text-slate-200',
              )}
              {...locator(`rail.${tab.id}`)}
            >
              {ICONS[tab.id]}
              {badge > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-rose-500 px-0.5 text-[8px] font-semibold text-white">
                  {badge > 9 ? '9+' : badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
