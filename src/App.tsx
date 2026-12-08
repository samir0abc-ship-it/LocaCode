import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Boxes,
  Command as CommandIcon,
  Cpu,
  Download,
  FolderOpen,
  FolderTree,
  Gauge,
  Globe,
  KanbanSquare,
  MessageSquare,
  Moon,
  Puzzle,
  RefreshCw,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  TerminalSquare,
} from 'lucide-react';
import type { AppInfo, ProjectSummary } from './shared/ipc';
import type { ApprovalRequest, ReasoningMode } from './shared/types';
import { Badge, Button, IconButton, cn } from './ui/components';
import ChatPanel from './ui/panels/ChatPanel';
import ModelsPanel from './ui/panels/ModelsPanel';
import DownloadsPanel from './ui/panels/DownloadsPanel';
import HardwarePanel from './ui/panels/HardwarePanel';
import ProjectPanel from './ui/panels/ProjectPanel';
import ContextPanel from './ui/panels/ContextPanel';
import TerminalPanel from './ui/panels/TerminalPanel';
import ApprovalsPanel from './ui/panels/ApprovalsPanel';
import SettingsPanel from './ui/panels/SettingsPanel';
import SkillsPanel from './ui/panels/SkillsPanel';
import TaskBoardPanel from './ui/panels/TaskBoardPanel';
import BrowserPanel from './ui/panels/BrowserPanel';
import { useChatAttachments } from './ui/chatBridge';
import CommandPalette, { type Command } from './ui/CommandPalette';

type View =
  | 'chat'
  | 'tasks'
  | 'browser'
  | 'models'
  | 'downloads'
  | 'hardware'
  | 'project'
  | 'context'
  | 'terminal'
  | 'skills'
  | 'approvals'
  | 'settings';

const NAV: Array<{ id: View; label: string; icon: typeof MessageSquare; group: string }> = [
  { id: 'chat', label: 'Chat', icon: MessageSquare, group: 'Work' },
  { id: 'tasks', label: 'Tasks', icon: KanbanSquare, group: 'Work' },
  { id: 'project', label: 'Project', icon: FolderTree, group: 'Work' },
  { id: 'terminal', label: 'Terminal', icon: TerminalSquare, group: 'Work' },
  { id: 'browser', label: 'Browser', icon: Globe, group: 'Work' },
  { id: 'models', label: 'Models', icon: Boxes, group: 'Models' },
  { id: 'downloads', label: 'Downloads', icon: Download, group: 'Models' },
  { id: 'hardware', label: 'Hardware', icon: Cpu, group: 'Models' },
  { id: 'context', label: 'Context', icon: Gauge, group: 'System' },
  { id: 'skills', label: 'Skills', icon: Puzzle, group: 'System' },
  { id: 'approvals', label: 'Approvals', icon: ShieldCheck, group: 'System' },
  { id: 'settings', label: 'Settings', icon: SettingsIcon, group: 'System' },
];

const MODES: ReasoningMode[] = ['fast', 'balanced', 'deep'];

export default function App() {
  const api = window.locacode;
  const [view, setView] = useState<View>('chat');
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [mode, setMode] = useState<ReasoningMode>('balanced');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const attachments = useChatAttachments();

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const [appInfo, current, pending, settings] = await Promise.all([
        api.app.info(),
        api.project.current(),
        api.permissions.list(),
        api.settings.get(),
      ]);
      setInfo(appInfo);
      setProject(current);
      setApprovals(pending);
      const storedMode = settings.mode;
      if (storedMode === 'fast' || storedMode === 'balanced' || storedMode === 'deep') setMode(storedMode);
      const storedTheme = settings.theme;
      if (storedTheme === 'light' || storedTheme === 'dark') setTheme(storedTheme);
    } catch (next) {
      setError((next as Error).message);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    if (!api) return;
    const offApproval = api.permissions.onRequest((approval) => {
      setApprovals((current) => {
        const exists = current.some((item) => item.id === approval.id);
        return exists ? current.map((item) => (item.id === approval.id ? approval : item)) : [approval, ...current];
      });
    });
    return offApproval;
  }, [api, refresh]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('locacode-theme', theme);
    } catch {
      // localStorage may be unavailable in hardened environments; the setting still applies.
    }
  }, [theme]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
      if (event.key === 'Escape') setPaletteOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pendingCount = useMemo(() => approvals.filter((approval) => approval.status === 'pending').length, [approvals]);

  const openProject = async () => {
    if (!api) return;
    const next = await api.project.open();
    if (next) setProject(next);
  };

  const changeMode = async (next: ReasoningMode) => {
    setMode(next);
    await api?.settings.update({ mode: next });
  };

  const toggleTheme = async () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    await api?.settings.update({ theme: next });
  };

  const decide = async (id: string, approved: boolean) => {
    if (!api) return;
    const updated = await api.permissions.decide(id, approved);
    setApprovals((current) => current.map((item) => (item.id === id ? updated : item)));
  };

  const commands = useMemo<Command[]>(
    () => [
      ...NAV.map((item) => ({
        id: `nav:${item.id}`,
        label: `Go to ${item.label}`,
        group: 'Navigate',
        hint: item.group,
        run: () => setView(item.id),
      })),
      {
        id: 'action:open',
        label: 'Open project folder…',
        group: 'Actions',
        run: () => void openProject(),
      },
      {
        id: 'action:refresh',
        label: 'Refresh application state',
        group: 'Actions',
        run: () => void refresh(),
      },
      {
        id: 'action:theme',
        label: `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`,
        group: 'Actions',
        run: () => void toggleTheme(),
      },
      ...MODES.map((candidate) => ({
        id: `mode:${candidate}`,
        label: `Reasoning mode: ${candidate}`,
        group: 'Mode',
        run: () => void changeMode(candidate),
      })),
    ],
    [theme],
  );

  if (!api) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-lg text-center">
          <h1 className="text-lg font-semibold text-slate-100">LocaCode desktop APIs are unavailable</h1>
          <p className="mt-2 text-sm text-slate-400">
            This page must run inside the Electron shell. Start it with{' '}
            <code className="mono text-accent-300">npm run dev -- --mock</code>.
          </p>
        </div>
      </div>
    );
  }

  const groups = Array.from(new Set(NAV.map((item) => item.group)));

  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-950 text-slate-100">
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[204px] shrink-0 flex-col border-r border-ink-800 bg-ink-900/50">
          <div className="flex items-center gap-2 px-3.5 py-3.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-accent-500/30 bg-accent-500/10 text-accent-300">
              <Boxes size={15} />
            </div>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold leading-tight tracking-tight">LocaCode</p>
              <p className="truncate text-[10px] text-slate-500">local-first engineer</p>
            </div>
          </div>

          <button
            onClick={() => setPaletteOpen(true)}
            className="focus-ring mx-2.5 mb-2 flex items-center gap-2 rounded-lg border border-ink-700/80 bg-ink-950/60 px-2 py-1.5 text-[11px] text-slate-500 transition hover:border-ink-600 hover:text-slate-300"
          >
            <CommandIcon size={12} />
            <span className="flex-1 text-left">Command…</span>
            <kbd className="mono rounded border border-ink-700 px-1 text-[9px]">⌘K</kbd>
          </button>

          <nav className="min-h-0 flex-1 overflow-auto px-2 pb-2">
            {groups.map((group) => (
              <div key={group} className="mb-2">
                <p className="px-1.5 py-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-600">{group}</p>
                <div className="space-y-0.5">
                  {NAV.filter((item) => item.group === group).map((item) => {
                    const Icon = item.icon;
                    const active = view === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => setView(item.id)}
                        className={cn(
                          'focus-ring relative flex w-full items-center gap-2 rounded-md px-2 py-[7px] text-left text-[12px] transition',
                          active
                            ? 'bg-ink-800 text-slate-100'
                            : 'text-slate-400 hover:bg-ink-800/50 hover:text-slate-200',
                        )}
                      >
                        {active && <span className="absolute inset-y-1 left-0 w-[2px] rounded-full bg-accent-400" />}
                        <Icon size={14} className={active ? 'text-accent-300' : 'text-slate-500'} />
                        <span className="flex-1">{item.label}</span>
                        {item.id === 'approvals' && pendingCount > 0 && (
                          <span className="rounded-full bg-rose-500/20 px-1.5 text-[9px] font-semibold text-rose-200">{pendingCount}</span>
                        )}
                        {item.id === 'chat' && attachments.length > 0 && (
                          <span className="rounded-full bg-accent-500/20 px-1.5 text-[9px] font-semibold text-accent-100">{attachments.length}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          <div className="border-t border-ink-800 px-3 py-2.5">
            <div className="flex flex-wrap gap-1">
              <Badge tone={info?.mock ? 'info' : 'good'} dot>
                {info?.mock ? 'MOCK' : 'LIVE'}
              </Badge>
              <Badge tone={info?.git.available ? 'accent' : 'neutral'}>{info?.git.available ? 'GIT' : 'NO GIT'}</Badge>
            </div>
            <p className="mt-1.5 truncate text-[9px] text-slate-600" title={info?.dataRoot}>
              {info?.dataRoot ?? 'Loading…'}
            </p>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-ink-800 px-3.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold leading-tight">{project?.name ?? 'No project open'}</p>
              <p className="truncate text-[10px] text-slate-500">
                {project ? project.root : 'Open a folder to index files, run gates, and maintain ProjectState.md'}
              </p>
            </div>
            <select
              value={mode}
              onChange={(event) => void changeMode(event.target.value as ReasoningMode)}
              className="focus-ring h-7 rounded-md border border-ink-700 bg-ink-900 px-1.5 text-[11px] capitalize text-slate-300"
              title="Reasoning mode"
            >
              {MODES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
            <IconButton label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'} onClick={() => void toggleTheme()}>
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            </IconButton>
            <Button variant="ghost" size="sm" onClick={() => void openProject()}>
              <FolderOpen size={13} /> Open
            </Button>
            <IconButton label="Refresh state" onClick={() => void refresh()}>
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </IconButton>
          </header>

          {error && (
            <div className="flex items-center justify-between border-b border-red-500/30 bg-red-500/10 px-3.5 py-1.5 text-[11px] text-red-200">
              <span className="truncate">{error}</span>
              <button className="underline" onClick={() => setError(null)}>
                dismiss
              </button>
            </div>
          )}

          <main className="min-h-0 flex-1 overflow-hidden p-3">
            <div className={view === 'chat' ? 'h-full' : 'hidden'}>
              <ChatPanel mode={mode} onApprovalsChanged={() => void refresh()} />
            </div>
            {view === 'tasks' && <TaskBoardPanel mode={mode} onApprovalsChanged={() => void refresh()} />}
            {view === 'models' && <ModelsPanel onApprovalsChanged={() => void refresh()} />}
            {view === 'downloads' && <DownloadsPanel />}
            {view === 'hardware' && <HardwarePanel />}
            {view === 'project' && (
              <ProjectPanel
                project={project}
                onProjectChanged={(next) => setProject(next)}
                onApprovalsChanged={() => void refresh()}
              />
            )}
            {view === 'context' && <ContextPanel project={project} />}
            {view === 'terminal' && <TerminalPanel project={project} onApprovalsChanged={() => void refresh()} />}
            <div className={view === 'browser' ? 'h-full' : 'hidden'}>
              <BrowserPanel onSendToChat={() => setView('chat')} />
            </div>
            {view === 'skills' && <SkillsPanel onApprovalsChanged={() => void refresh()} />}
            {view === 'approvals' && (
              <ApprovalsPanel approvals={approvals} onDecide={decide} onRefresh={() => void refresh()} />
            )}
            {view === 'settings' && <SettingsPanel info={info} onInfoChanged={() => void refresh()} />}
          </main>
        </div>
      </div>

      <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-ink-800 bg-ink-900/60 px-3 text-[10px] text-slate-500">
        <span className="flex items-center gap-1">
          <span className={cn('h-1.5 w-1.5 rounded-full', info?.mock ? 'bg-sky-400' : 'bg-emerald-400')} />
          {info?.mock ? 'mock engine' : 'live engine'}
        </span>
        <span className="text-slate-700">|</span>
        <span className="truncate">{project ? project.name : 'no project'}</span>
        <span className="text-slate-700">|</span>
        <span className="capitalize">{mode}</span>
        <span className="ml-auto flex items-center gap-3">
          <button onClick={() => setView('approvals')} className="hover:text-slate-300">
            {pendingCount} pending approval{pendingCount === 1 ? '' : 's'}
          </button>
          <span className="text-slate-700">|</span>
          <span className="mono">v{info?.version ?? '0.1.0'}</span>
        </span>
      </footer>

      <CommandPalette open={paletteOpen} commands={commands} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
