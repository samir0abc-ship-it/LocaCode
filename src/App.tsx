import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { AppInfo, ProjectSummary } from './shared/ipc';
import type { ApprovalRequest, ModelCatalogEntry, ReasoningMode } from './shared/types';
import { cn } from './ui/components';
import ChatPanel from './ui/panels/ChatPanel';
import ModelsPanel from './ui/panels/ModelsPanel';
import ProjectPanel from './ui/panels/ProjectPanel';
import ContextPanel from './ui/panels/ContextPanel';
import TerminalPanel from './ui/panels/TerminalPanel';
import ApprovalsPanel from './ui/panels/ApprovalsPanel';
import TaskBoardPanel from './ui/panels/TaskBoardPanel';
import BrowserPanel from './ui/panels/BrowserPanel';
import { useChatAttachments } from './ui/chatBridge';
import CommandPalette, { type Command } from './ui/CommandPalette';
import Sidebar from './ui/shell/Sidebar';
import TopBar from './ui/shell/TopBar';
import Rail from './ui/shell/Rail';
import CoachMarks from './ui/shell/CoachMarks';
import SettingsModal from './ui/shell/SettingsModal';
import { RAIL_TABS, locator, type RailTab, type SettingsTab } from './ui/navigation';
import { loadSessions, newSessionId, saveSessions, type SessionMeta } from './ui/sessions';

const MODES: ReasoningMode[] = ['fast', 'balanced', 'deep'];

export default function App() {
  const api = window.locacode;
  const [view, setView] = useState<'work' | 'models'>('work');
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [mode, setMode] = useState<ReasoningMode>('balanced');
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [railTab, setRailTab] = useState<RailTab | null>(null);
  const [railOpen, setRailOpen] = useState(false);
  const lastRailRef = useRef<RailTab>('changes');
  const [sessions, setSessions] = useState<SessionMeta[]>(() => loadSessions());
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [sessionQuery, setSessionQuery] = useState('');
  const [models, setModels] = useState<ModelCatalogEntry[]>([]);
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const attachments = useChatAttachments();

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const [appInfo, current, pending, storedSettings, catalog] = await Promise.all([
        api.app.info(),
        api.project.current(),
        api.permissions.list(),
        api.settings.get(),
        api.models.list().catch(() => []),
      ]);
      setInfo(appInfo);
      setProject(current);
      setApprovals(pending);
      setModels(catalog);
      setSettings(storedSettings);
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
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => {
      offApproval();
      window.clearInterval(timer);
    };
  }, [api, refresh]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('locacode-theme', theme);
    } catch {
      // The setting still applies for this run.
    }
  }, [theme]);

  // First session: keep an empty history honest by creating one for the current project.
  useEffect(() => {
    if (sessions.length > 0) {
      if (!activeSessionId || !sessions.some((session) => session.id === activeSessionId)) {
        setActiveSessionId(sessions[0]!.id);
      }
      return;
    }
    const created: SessionMeta = {
      id: newSessionId(),
      title: 'New session',
      projectRoot: project?.root ?? null,
      projectName: project?.name ?? 'No project',
      updatedAt: new Date().toISOString(),
    };
    setSessions([created]);
    setActiveSessionId(created.id);
  }, [sessions, activeSessionId, project?.root, project?.name]);

  useEffect(() => {
    saveSessions(sessions);
  }, [sessions]);

  // Adopt the opened project into the active session so history is grouped correctly.
  useEffect(() => {
    if (!project || !activeSessionId) return;
    setSessions((current) =>
      current.map((session) =>
        session.id === activeSessionId ? { ...session, projectRoot: project.root, projectName: project.name } : session,
      ),
    );
  }, [project?.root, project?.name, activeSessionId]);

  const pendingCount = useMemo(() => approvals.filter((approval) => approval.status === 'pending').length, [approvals]);
  const activeSession = sessions.find((session) => session.id === activeSessionId) ?? null;
  const selectedModelId = useMemo(() => {
    const llama = (settings.llamaServer as { modelId?: string } | undefined) ?? {};
    return llama.modelId ?? '';
  }, [settings]);
  const modelLabel = useMemo(() => {
    const installed = models.filter((model) => model.installed);
    const current = installed.find((model) => model.id === selectedModelId);
    return current?.displayName ?? installed[0]?.displayName ?? 'Models';
  }, [models, selectedModelId]);

  const toggleRail = useCallback(
    (tab: RailTab) => {
      if (railOpen && railTab === tab) {
        setRailOpen(false);
        return;
      }
      setRailTab(tab);
      setRailOpen(true);
      lastRailRef.current = tab;
    },
    [railOpen, railTab],
  );

  const toggleLastRail = useCallback(() => {
    if (railOpen) {
      setRailOpen(false);
      return;
    }
    setRailTab(lastRailRef.current);
    setRailOpen(true);
  }, [railOpen]);

  const openRail = useCallback((tab: RailTab) => {
    setRailTab(tab);
    setRailOpen(true);
    lastRailRef.current = tab;
  }, []);

  const openSettings = useCallback((tab: SettingsTab = 'general') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const openProject = useCallback(async () => {
    if (!api) return;
    const next = await api.project.open();
    if (next) {
      setProject(next);
      setSessions((current) =>
        current.map((session) =>
          session.id === activeSessionId ? { ...session, projectRoot: next.root, projectName: next.name } : session,
        ),
      );
    }
  }, [api, activeSessionId]);

  const startSession = useCallback(() => {
    const created: SessionMeta = {
      id: newSessionId(),
      title: 'New session',
      projectRoot: project?.root ?? null,
      projectName: project?.name ?? 'No project',
      updatedAt: new Date().toISOString(),
    };
    setSessions((current) => [created, ...current]);
    setActiveSessionId(created.id);
    setView('work');
  }, [project?.root, project?.name]);

  const nameSession = useCallback(
    (title: string) => {
      setSessions((current) =>
        current.map((session) =>
          session.id === activeSessionId ? { ...session, title, updatedAt: new Date().toISOString() } : session,
        ),
      );
    },
    [activeSessionId],
  );

  const changeMode = useCallback(
    async (next: ReasoningMode) => {
      setMode(next);
      await api?.settings.update({ mode: next });
    },
    [api],
  );

  const changeTheme = useCallback(
    async (next: 'light' | 'dark') => {
      setTheme(next);
      await api?.settings.update({ theme: next });
    },
    [api],
  );

  const decide = useCallback(
    async (id: string, approved: boolean) => {
      if (!api) return;
      const updated = await api.permissions.decide(id, approved);
      setApprovals((current) => current.map((item) => (item.id === id ? updated : item)));
    },
    [api],
  );

  const exportDiagnostics = useCallback(async () => {
    if (!api) return;
    const bundle = await api.app.diagnostics();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `locacode-diagnostics-${Date.now()}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice('Diagnostics exported locally. Nothing was uploaded.');
  }, [api]);

  const compactNow = useCallback(() => {
    openRail('context');
    setNotice('Compaction runs automatically at 0.80 pressure with an integrity check. The Context panel shows the policy and the ledger.');
  }, [openRail]);

  const runModelCommand = useCallback(
    async (command: string) => {
      if (!api) return;
      setView('models');
      try {
        const result = await api.models.execute(command);
        setNotice(result.lines.slice(0, 4).join(' · ') || 'Model command finished.');
        if (result.approvalRequired) openRail('changes');
      } catch (next) {
        setNotice((next as Error).message);
      }
    },
    [api, openRail],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const meta = event.ctrlKey || event.metaKey;
      if (meta && event.key === ',') {
        event.preventDefault();
        setSettingsOpen((open) => !open);
        return;
      }
      if (meta && event.key.toLowerCase() === 'k' && !event.shiftKey) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (meta && event.key === '1') {
        event.preventDefault();
        setView('work');
        return;
      }
      if (meta && event.key === '2') {
        event.preventDefault();
        setView('models');
        return;
      }
      if (meta && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        toggleLastRail();
        return;
      }
      if (meta && event.shiftKey) {
        const key = event.key.toLowerCase();
        const match = RAIL_TABS.find((tab) => tab.shortcut.toLowerCase().endsWith(key) && tab.shortcut.includes('⇧'));
        if (match) {
          event.preventDefault();
          toggleRail(match.id);
          return;
        }
      }
      if (event.key === 'Escape') {
        setPaletteOpen(false);
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleLastRail, toggleRail]);

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [
      { id: 'view:work', label: 'Go to Work', group: 'Navigate', hint: '⌘1', run: () => setView('work') },
      { id: 'view:models', label: 'Go to Models', group: 'Navigate', hint: '⌘2', run: () => setView('models') },
      { id: 'session:new', label: 'New session', group: 'Navigate', run: startSession },
      { id: 'action:open', label: 'Open project…', group: 'Actions', run: () => void openProject() },
      { id: 'action:refresh', label: 'Refresh state', group: 'Actions', locator: 'palette.refresh', run: () => void refresh() },
      {
        id: 'action:theme',
        label: `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`,
        group: 'Actions',
        run: () => void changeTheme(theme === 'dark' ? 'light' : 'dark'),
      },
      { id: 'action:compact', label: 'Compact now', group: 'Actions', run: compactNow },
      {
        id: 'action:hardware',
        label: 'Rescan hardware',
        group: 'Actions',
        run: () => {
          void api?.hardware.scan().then((payload) =>
            setNotice(`${payload.recommendation.tier.toUpperCase()} tier · ${payload.profile.cpuCores} cores · ${payload.profile.ramGb} GB RAM`),
          );
          openSettings('hardware');
        },
      },
      { id: 'action:diagnostics', label: 'Export diagnostics', group: 'Actions', run: () => void exportDiagnostics() },
      {
        id: 'action:updates',
        label: 'Check for updates',
        group: 'Actions',
        run: () => {
          void api?.updates.check().then((status) => setNotice(status.message));
          openSettings('system');
        },
      },
      ...RAIL_TABS.map((tab) => ({
        id: `rail:${tab.id}`,
        label: `Open ${tab.label}`,
        group: 'Panels',
        hint: tab.shortcut,
        run: () => openRail(tab.id),
      })),
      ...(['general', 'permissions', 'engine', 'models', 'skills', 'connectors', 'secrets', 'hardware', 'context', 'system'] as SettingsTab[]).map(
        (tab) => ({
          id: `settings:${tab}`,
          label: `Open Settings › ${tab === 'models' ? 'Models & Downloads' : tab === 'context' ? 'Context & Memory' : tab === 'system' ? 'System & About' : tab[0]!.toUpperCase() + tab.slice(1)}`,
          group: 'Settings',
          run: () => openSettings(tab),
        }),
      ),
      ...MODES.map((candidate) => ({
        id: `mode:${candidate}`,
        label: `Reasoning mode: ${candidate}`,
        group: 'Mode',
        run: () => void changeMode(candidate),
      })),
      { id: 'model:recommend', label: '/model recommend', group: 'Model', run: () => void runModelCommand('/model recommend') },
      { id: 'model:list', label: '/model list', group: 'Model', run: () => void runModelCommand('/model list') },
      { id: 'model:doctor', label: '/model doctor', group: 'Model', run: () => void runModelCommand('/model doctor') },
      { id: 'skill:install', label: '/skill install … (Settings › Skills)', group: 'Skills', run: () => openSettings('skills') },
      { id: 'mcp:list', label: '/mcp list (Settings › Connectors)', group: 'Connectors', run: () => openSettings('connectors') },
    ];
    return list;
  }, [api, changeMode, changeTheme, compactNow, exportDiagnostics, openProject, openRail, openSettings, refresh, runModelCommand, startSession, theme]);

  if (!api) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="max-w-lg text-center">
          <h1 className="text-lg font-semibold text-slate-100">LocaCode desktop APIs are unavailable</h1>
          <p className="mt-2 text-sm text-slate-400">
            This page must run inside the Electron shell. Start it with <code className="mono text-accent-300">npm run dev -- --mock</code>.
          </p>
        </div>
      </div>
    );
  }

  const railContent = (() => {
    if (!railOpen || !railTab) return null;
    if (railTab === 'browser') return <BrowserPanel onSendToChat={() => setView('work')} />;
    if (railTab === 'terminal') return <TerminalPanel project={project} onApprovalsChanged={() => void refresh()} />;
    if (railTab === 'files') {
      return <ProjectPanel project={project} onProjectChanged={setProject} onApprovalsChanged={() => void refresh()} />;
    }
    if (railTab === 'changes') {
      return <ApprovalsPanel approvals={approvals} onDecide={decide} onRefresh={() => void refresh()} />;
    }
    if (railTab === 'tasks') return <TaskBoardPanel mode={mode} onApprovalsChanged={() => void refresh()} />;
    return <ContextPanel project={project} />;
  })();

  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-950 text-slate-100">
      {error && (
        <div className="flex items-center gap-2 border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200">
          <span className="min-w-0 flex-1 truncate">{error}</span>
          <button className="rounded p-0.5 opacity-70 hover:opacity-100" onClick={() => setError(null)} aria-label="Dismiss error" {...locator('notice.dismiss')}>
            <X size={12} />
          </button>
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 border-b border-ink-800 bg-ink-900/70 px-3 py-1.5 text-[11px] text-slate-300">
          <span className="min-w-0 flex-1">{notice}</span>
          <button className="rounded p-0.5 text-slate-500 hover:text-slate-200" onClick={() => setNotice(null)} aria-label="Dismiss notice">
            <X size={12} />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <Sidebar
          project={project}
          sessions={sessions}
          activeSessionId={activeSessionId}
          collapsed={sidebarCollapsed}
          pendingCount={pendingCount}
          query={sessionQuery}
          onQuery={setSessionQuery}
          onNewSession={startSession}
          onSelectSession={(id) => {
            setActiveSessionId(id);
            setView('work');
          }}
          onOpenProject={() => void openProject()}
          onOpenModels={() => setView('models')}
          onOpenChanges={() => openRail('changes')}
          onToggle={() => setSidebarCollapsed((value) => !value)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar
            title={activeSession?.title ?? 'Work'}
            subtitle={project ? `${project.name} · ${project.root}` : 'No project open'}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed((value) => !value)}
            onOpenPalette={() => setPaletteOpen(true)}
            onOpenSettings={() => openSettings('general')}
          />

          <div className="flex min-h-0 flex-1">
            <main className="min-w-0 flex-1 overflow-hidden" {...locator('shell.work')}>
              <div className={cn('h-full', view === 'work' ? 'block' : 'hidden')}>
                <ChatPanel
                  key={activeSessionId}
                  sessionId={activeSessionId}
                  mode={mode}
                  modelLabel={modelLabel}
                  project={project}
                  onMode={(next) => void changeMode(next)}
                  onTitle={nameSession}
                  onOpenModels={() => setView('models')}
                  onOpenSettings={() => openSettings('general')}
                  onApprovalsChanged={() => void refresh()}
                />
              </div>
              {view === 'models' && (
                <div className="h-full">
                  <ModelsPanel
                    onApprovalsChanged={() => void refresh()}
                    onSelectModel={(modelId) => {
                      void api.settings.update({ llamaServer: { modelId } });
                      setNotice(`Engines will use ${modelId} on the next start.`);
                    }}
                    selectedModelId={selectedModelId}
                  />
                </div>
              )}
            </main>

            <Rail
              active={railTab}
              open={railOpen}
              pendingCount={pendingCount}
              tasksNeedingAttention={false}
              onSelect={toggleRail}
              onToggleLast={toggleLastRail}
            >
              {railContent}
            </Rail>
          </div>
        </div>
      </div>

      <footer className="flex h-6 shrink-0 items-center gap-2 border-t border-ink-800 bg-ink-900/50 px-3 text-[9.5px] text-slate-600">
        <span className="flex items-center gap-1">
          <span className={cn('h-1.5 w-1.5 rounded-full', info?.mock ? 'bg-sky-400' : 'bg-emerald-400')} />
          {info?.mock ? 'mock engine' : 'live engine'}
        </span>
        <span>·</span>
        <span className="truncate">{project ? project.name : 'no project'}</span>
        <span>·</span>
        <span className="capitalize">{mode}</span>
        <span>·</span>
        <span>
          {attachments.length} attachment{attachments.length === 1 ? '' : 's'}
        </span>
        <span className="ml-auto flex items-center gap-2">
          <button onClick={() => openRail('changes')} className="hover:text-slate-300">
            {pendingCount} pending
          </button>
          <span>·</span>
          <span className="mono">v{info?.version ?? '0.1.0'}</span>
          {loading && <span className="text-slate-500">loading…</span>}
        </span>
        <span className="ml-2 hidden items-center gap-1 text-slate-700 sm:flex" />
      </footer>

      <CommandPalette open={paletteOpen} commands={commands} onClose={() => setPaletteOpen(false)} />
      <CoachMarks />
      {settingsOpen && (
        <SettingsModal
          info={info}
          initialTab={settingsTab}
          theme={theme}
          approvals={approvals}
          onClose={() => setSettingsOpen(false)}
          onTheme={(next) => void changeTheme(next)}
          onInfoChanged={() => void refresh()}
          onDecide={decide}
          onCompact={compactNow}
        />
      )}
    </div>
  );
}
