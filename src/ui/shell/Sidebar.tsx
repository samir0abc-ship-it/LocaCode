import { Boxes, Command, FolderOpen, Menu, Plus, Search, ShieldCheck } from 'lucide-react';
import type { ProjectSummary } from '../../shared/ipc';
import { IconButton, cn } from '../components';
import BrandMark from '../BrandMark';
import { locator } from '../navigation';
import { groupSessionsByProject, type SessionMeta } from '../sessions';

/**
 * Anchor A — Projects and session history. Every session is a real local transcript; the list is
 * grouped by project and filtered by the search box. The footer keeps Models and the approvals
 * badge within one click of the default screen.
 */
export default function Sidebar({
  project,
  sessions,
  activeSessionId,
  collapsed,
  pendingCount,
  query,
  onQuery,
  onNewSession,
  onSelectSession,
  onOpenProject,
  onOpenModels,
  onOpenChanges,
  onToggle,
}: {
  project: ProjectSummary | null;
  sessions: SessionMeta[];
  activeSessionId: string;
  collapsed: boolean;
  pendingCount: number;
  query: string;
  onQuery: (next: string) => void;
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onOpenProject: () => void;
  onOpenModels: () => void;
  onOpenChanges: () => void;
  onToggle: () => void;
}) {
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? sessions.filter((session) => `${session.title} ${session.projectName}`.toLowerCase().includes(needle))
    : sessions;
  const groups = groupSessionsByProject(visible);

  if (collapsed) {
    return (
      <aside
        className="flex w-12 shrink-0 flex-col items-center gap-1.5 border-r border-ink-800 bg-ink-900/40 py-2"
        {...locator('shell.sidebar')}
      >
        <span className="mb-0.5 flex h-6 w-6 items-center justify-center rounded-md bg-ink-950 text-slate-100" title="LocaCode">
          <BrandMark size={14} />
        </span>
        <IconButton label="Expand sidebar" onClick={onToggle}>
          <Menu size={15} />
        </IconButton>
        <IconButton label="New session" onClick={onNewSession}>
          <Plus size={15} />
        </IconButton>
        <IconButton label="Open project…" onClick={onOpenProject}>
          <FolderOpen size={15} />
        </IconButton>
        <IconButton label="Models" onClick={onOpenModels}>
          <Boxes size={15} />
        </IconButton>
        <IconButton label={`${pendingCount} pending approval${pendingCount === 1 ? '' : 's'}`} onClick={onOpenChanges}>
          <span className="relative">
            <ShieldCheck size={15} />
            {pendingCount > 0 && (
              <span className="absolute -right-1.5 -top-1.5 h-1.5 w-1.5 rounded-full bg-rose-400" />
            )}
          </span>
        </IconButton>
      </aside>
    );
  }

  return (
    <aside
      className="flex w-[248px] shrink-0 flex-col border-r border-ink-800 bg-ink-900/40"
      {...locator('shell.sidebar')}
    >
      <div className="flex items-center gap-1.5 px-3 pb-1 pt-2.5">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-ink-950 text-slate-100" title="LocaCode">
          <BrandMark size={14} />
        </span>
        <p className="flex-1 text-[12px] font-semibold tracking-tight text-slate-100">LocaCode</p>
      </div>

      <div className="flex items-center gap-2 px-3 py-2">
        <button
          onClick={onOpenProject}
          className="focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-ink-700/70 bg-ink-950/40 px-2 py-1.5 text-left transition hover:border-ink-600"
          title={project ? `Open project — currently ${project.root}` : 'Open project…'}
          {...locator('project.open')}
        >
          <FolderOpen size={13} className="shrink-0 text-accent-300" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12px] font-medium text-slate-100">{project?.name ?? 'Open project…'}</span>
            <span className="block truncate text-[9px] text-slate-600">{project ? project.root : 'no folder yet'}</span>
          </span>
        </button>
        <IconButton label="Collapse sidebar" onClick={onToggle}>
          <Menu size={14} />
        </IconButton>
      </div>

      <div className="px-2.5">
        <button
          onClick={onNewSession}
          className="focus-ring flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-slate-300 transition hover:bg-ink-800/70"
          {...locator('session.new')}
        >
          <Plus size={13} className="text-accent-300" /> New session
        </button>
        <label className="mt-1 flex items-center gap-1.5 rounded-md border border-ink-800 bg-ink-950/50 px-2 py-1">
          <Search size={11} className="text-slate-600" />
          <input
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="Search sessions"
            className="w-full bg-transparent text-[11px] text-slate-200 outline-none placeholder:text-slate-600"
            {...locator('session.search')}
          />
        </label>
      </div>

      <div className="mt-2 min-h-0 flex-1 overflow-auto px-2 pb-2">
        {groups.length === 0 && (
          <p className="px-2 py-6 text-center text-[11px] text-slate-600">
            {needle ? 'No sessions match.' : 'No sessions yet.'}
          </p>
        )}
        {groups.map((group) => (
          <div key={group.project} className="mb-2">
            <p className="px-1.5 py-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-600">{group.project}</p>
            <div className="space-y-px">
              {group.sessions.map((session) => (
                <button
                  key={session.id}
                  onClick={() => onSelectSession(session.id)}
                  className={cn(
                    'focus-ring flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] transition',
                    session.id === activeSessionId
                      ? 'bg-ink-800 text-slate-100'
                      : 'text-slate-400 hover:bg-ink-800/60 hover:text-slate-200',
                  )}
                  title={`${session.title} · ${new Date(session.updatedAt).toLocaleString()}`}
                >
                  <Command size={10} className="shrink-0 text-slate-600" />
                  <span className="min-w-0 flex-1 truncate">{session.title}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-ink-800 p-2">
        <button
          onClick={onOpenModels}
          className="focus-ring flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-slate-300 transition hover:bg-ink-800/70"
          {...locator('sidebar.models')}
        >
          <Boxes size={13} className="text-accent-300" /> Models
        </button>
        <button
          onClick={onOpenChanges}
          className="focus-ring mt-0.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition hover:bg-ink-800/70"
          {...locator('sidebar.approvals')}
        >
          <ShieldCheck size={13} className={pendingCount > 0 ? 'text-rose-300' : 'text-slate-500'} />
          <span className={pendingCount > 0 ? 'text-rose-200' : 'text-slate-400'}>
            {pendingCount} pending approval{pendingCount === 1 ? '' : 's'}
          </span>
        </button>
      </div>
    </aside>
  );
}
