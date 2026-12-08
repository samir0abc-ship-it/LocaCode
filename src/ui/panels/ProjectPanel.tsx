import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  File as FileIcon,
  FolderOpen,
  GitBranch,
  ListTree,
  RefreshCw,
  Save,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { ProjectSummary, RepoSummary } from '../../shared/ipc';
import type { ApprovalRequest } from '../../shared/types';
import { Badge, Button, Empty, IconButton, Notice, Panel, Spinner, cn } from '../components';
import { locator } from '../navigation';
import { MonacoDiff } from '../CodeEditor';
import { CodeEditor } from '../CodeEditor';
import { buildUnifiedDiff } from '../CodeDiff';

type Tab = 'files' | 'state' | 'index';

export default function ProjectPanel({
  project,
  onProjectChanged,
  onApprovalsChanged,
}: {
  project: ProjectSummary | null;
  onProjectChanged: (project: ProjectSummary | null) => void;
  onApprovalsChanged: () => void;
}) {
  const api = window.locacode;
  const [tab, setTab] = useState<Tab>('files');
  const [tree, setTree] = useState<Array<{ path: string; type: 'file' | 'dir'; bytes?: number }>>([]);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [original, setOriginal] = useState('');
  const [index, setIndex] = useState<RepoSummary | null>(null);
  const [stateContent, setStateContent] = useState('');
  const [stateOriginal, setStateOriginal] = useState('');
  const [pending, setPending] = useState<{ kind: 'file' | 'state'; path: string; content: string; approval: ApprovalRequest } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const loadTree = async () => {
    if (!api || !project) return;
    setTree(await api.project.tree());
  };

  const loadState = async () => {
    if (!api || !project) return;
    const text = await api.projectState.read();
    setStateContent(text ?? '');
    setStateOriginal(text ?? '');
  };

  const loadGit = async () => {
    if (!api || !project) return;
    const next = await api.project.current();
    if (next) onProjectChanged(next);
  };

  useEffect(() => {
    void loadTree();
    void loadState();
    void loadGit();
  }, [api, project?.root]);

  const visibleFiles = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return tree
      .filter((item) => item.type === 'file')
      .filter((item) => !needle || item.path.toLowerCase().includes(needle))
      .slice(0, 800);
  }, [tree, filter]);

  const dirs = useMemo(() => tree.filter((item) => item.type === 'dir').slice(0, 120), [tree]);

  const openFile = async (path: string) => {
    if (!api) return;
    setBusy(true);
    try {
      const text = await api.project.readFile(path);
      setSelected(path);
      setContent(text);
      setOriginal(text);
      setPending(null);
      setTab('files');
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const requestFileSave = async () => {
    if (!api || !selected) return;
    const approval = await api.permissions.request({
      tier: 'write',
      title: `Write ${selected}`,
      detail: 'Review the diff. Only the shown content will be written.',
      diff: buildUnifiedDiff(selected, original, content),
    });
    setPending({ kind: 'file', path: selected, content, approval });
    onApprovalsChanged();
  };

  const approvePending = async () => {
    if (!api || !pending) return;
    setBusy(true);
    try {
      const current = (await api.permissions.list()).find((item) => item.id === pending.approval.id);
      if (current && current.status !== 'pending' && current.status !== 'approved') {
        setMessage(`Approval is ${current.status}. Nothing was written.`);
        return;
      }
      if (current?.status === 'pending') {
        await api.permissions.decide(pending.approval.id, true);
        onApprovalsChanged();
      }
      if (pending.kind === 'file') {
        await api.project.writeFile(pending.path, pending.content, pending.approval.id);
        setOriginal(pending.content);
        setMessage(`Saved ${pending.path}`);
      } else {
        await api.projectState.save(pending.approval.id, pending.content);
        setStateOriginal(pending.content);
        setMessage('ProjectState.md updated from reviewed content.');
      }
      setPending(null);
      await loadTree();
      await loadState();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const initState = async () => {
    if (!api) return;
    const { content: next, approval } = await api.projectState.init();
    setStateContent(next);
    setPending({ kind: 'state', path: 'ProjectState.md', content: next, approval });
    onApprovalsChanged();
  };

  const requestStateSave = async () => {
    if (!api) return;
    const approval = await api.permissions.request({
      tier: 'write',
      title: 'Update ProjectState.md',
      detail: 'Review the ledger before writing. Done items must stay backed by passing gates.',
      diff: buildUnifiedDiff('ProjectState.md', stateOriginal, stateContent),
    });
    setPending({ kind: 'state', path: 'ProjectState.md', content: stateContent, approval });
    onApprovalsChanged();
  };

  const runIndex = async () => {
    if (!api) return;
    setBusy(true);
    try {
      setIndex(await api.project.index());
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!project) {
    return (
      <Panel title="Files" className="h-full">
        <Empty
          title="No project open"
          body="Open a folder from the sidebar. LocaCode indexes files locally, detects the stack, and can maintain a verified ProjectState.md."
        />
      </Panel>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex min-h-0 flex-col gap-2">
        <Panel title={project.name} subtitle={project.root} className="shrink-0" bodyClassName="p-2">
          <div className="flex flex-wrap gap-1">
            <Badge tone={project.git.available ? (project.git.isRepo ? 'good' : 'warn') : 'neutral'}>
              <GitBranch size={10} /> {project.git.available ? (project.git.isRepo ? 'git repo' : 'not a repo') : 'no git'}
            </Badge>
            <Badge tone={project.hasProjectState ? 'good' : 'neutral'}>
              {project.hasProjectState ? 'ProjectState.md' : 'no ledger'}
            </Badge>
          </div>
          {!project.git.available && (
            <p className="mt-1.5 text-[10px] leading-relaxed text-rose-300/80">
              Git is unavailable. Checkpoints are skipped with an explicit warning; LocaCode never claims a checkpoint it did not create.
            </p>
          )}
        </Panel>

        <Panel
          title="Explorer"
          className="min-h-[180px] flex-1"
          bodyClassName="flex min-h-0 flex-col gap-1.5 p-2"
          actions={<IconButton label="Refresh tree" onClick={() => void loadTree()} {...locator('files.refresh')}><RefreshCw size={12} /></IconButton>}
        >
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter files…"
            className="focus-ring w-full rounded-md border border-ink-700 bg-ink-950/70 px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600"
          />
          <div className="flex flex-wrap gap-1" {...locator('files.tree')}>
            <button
              onClick={() => setTab('files')}
              className={cn(
                'rounded border px-1.5 py-0.5 text-[9.5px] transition',
                tab === 'files' ? 'border-accent-500/50 text-accent-200' : 'border-ink-800 text-slate-500 hover:text-slate-300',
              )}
            >
              Editor
            </button>
            <button
              onClick={() => setTab('state')}
              className={cn(
                'rounded border px-1.5 py-0.5 text-[9.5px] transition',
                tab === 'state' ? 'border-accent-500/50 text-accent-200' : 'border-ink-800 text-slate-500 hover:text-slate-300',
              )}
              {...locator('files.state.open')}
            >
              ProjectState.md
            </button>
            <button
              onClick={() => {
                setTab('index');
                if (!index) void runIndex();
              }}
              className={cn(
                'rounded border px-1.5 py-0.5 text-[9.5px] transition',
                tab === 'index' ? 'border-accent-500/50 text-accent-200' : 'border-ink-800 text-slate-500 hover:text-slate-300',
              )}
            >
              Index
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {dirs.map((dir) => (
              <div key={dir.path} className="flex items-center gap-1 px-1 py-[1px] text-[10px] text-slate-600">
                <ChevronRight size={10} />
                <span className="truncate">{dir.path}</span>
              </div>
            ))}
            {visibleFiles.map((file) => (
              <button
                key={file.path}
                onClick={() => void openFile(file.path)}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded px-1.5 py-[3px] text-left text-[11px] transition',
                  selected === file.path ? 'bg-accent-500/10 text-accent-200' : 'text-slate-400 hover:bg-ink-800/60',
                )}
              >
                <FileIcon size={11} className="shrink-0 text-slate-600" />
                <span className="truncate">{file.path}</span>
              </button>
            ))}
            {visibleFiles.length === 0 && <p className="p-2 text-[11px] text-slate-500">No matching text files.</p>}
          </div>
          <div className="flex items-center gap-1.5 border-t border-ink-800 pt-1.5">
            <button
              onClick={() => {
                setTab('index');
                void runIndex();
              }}
              disabled={busy}
              className="focus-ring flex items-center gap-1 rounded px-1 py-0.5 text-[9.5px] text-slate-500 hover:text-slate-300"
              title="Reindex this project"
              {...locator('files.footer.reindex')}
            >
              <ListTree size={10} /> {index ? `Indexed ${index.files} files` : 'Index project'} · Reindex
            </button>
          </div>
        </Panel>
      </div>

      <Panel
        className="min-h-0 flex-1"
        title={tab === 'state' ? 'ProjectState.md' : tab === 'index' ? 'Index' : selected ?? 'Editor'}
        actions={
          tab === 'index' ? (
            <Button size="sm" variant="ghost" onClick={() => void runIndex()} disabled={busy}>
              {busy ? <Spinner /> : <ListTree size={12} />} Index
            </Button>
          ) : tab === 'state' ? (
            stateContent ? (
              <Button size="sm" variant="ghost" onClick={() => void requestStateSave()} disabled={stateContent === stateOriginal} {...locator('files.state.save')}>
                <Save size={12} /> Save
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={() => void initState()} {...locator('files.state.create')}>
                <FolderOpen size={12} /> Create
              </Button>
            )
          ) : (
            <Button size="sm" variant="ghost" onClick={() => void requestFileSave()} disabled={!selected || content === original} {...locator('files.editor.reviewSave')}>
              <Save size={12} /> Review & save
            </Button>
          )
        }
        bodyClassName="flex min-h-0 flex-col gap-2 p-2"
      >
        {message && (
          <Notice tone="info" onDismiss={() => setMessage(null)}>
            {message}
          </Notice>
        )}

        {pending && (
          <div className="shrink-0 rounded-lg border border-rose-500/30 bg-rose-500/[0.05] p-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-100">
                  <ShieldCheck size={12} /> Approval required: {pending.approval.title}
                </p>
                <p className="mt-0.5 text-[10px] text-rose-200/70">{pending.approval.detail}</p>
              </div>
              <button onClick={() => setPending(null)} className="rounded p-0.5 text-rose-200/60 hover:text-rose-100">
                <X size={12} />
              </button>
            </div>
            <MonacoDiff
              original={pending.kind === 'file' ? original : stateOriginal}
              modified={pending.content}
              className="mt-2 h-44"
            />
            <div className="mt-2 flex gap-1.5">
              <Button size="sm" variant="primary" onClick={() => void approvePending()} disabled={busy} {...locator('files.approval.approve')}>
                <ShieldCheck size={12} /> Approve &amp; write
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPending(null)} {...locator('files.approval.reject')}>
                Reject
              </Button>
            </div>
          </div>
        )}

        {tab === 'files' ? (
          selected ? (
            <CodeEditor value={content} onChange={setContent} className="flex-1" />
          ) : (
            <Empty title="Select a file" body="Files are read locally. Writes require a reviewed diff." />
          )
        ) : tab === 'state' ? (
          stateContent ? (
            <CodeEditor value={stateContent} onChange={setStateContent} className="flex-1" />
          ) : (
            <Empty
              title="No ProjectState.md"
              body="Create a deterministic work ledger at the project root. It is injected into context and only marked done when verification passes."
            />
          )
        ) : index ? (
          <div className="space-y-3 overflow-auto p-1">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                ['Files', index.files],
                ['Symbols', index.symbols],
                ['Tests', index.tests],
                ['Truncated', index.truncated ? 'yes' : 'no'],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-lg border border-ink-800 bg-ink-950/60 p-2">
                  <p className="text-[10px] text-slate-500">{label}</p>
                  <p className="text-sm font-semibold text-slate-200">{value}</p>
                </div>
              ))}
            </div>
            <div>
              <p className="mb-1 text-[11px] font-semibold text-slate-300">Languages</p>
              <div className="flex flex-wrap gap-1">
                {Object.entries(index.languages).map(([language, count]) => (
                  <Badge key={language} tone="neutral">
                    {language}: {count}
                  </Badge>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-1 text-[11px] font-semibold text-slate-300">Conventions</p>
              <ul className="space-y-1 text-[11px] text-slate-400">
                {index.conventions.map((line) => (
                  <li key={line} className="flex items-start gap-1.5">
                    <Check size={11} className="mt-0.5 shrink-0 text-accent-400" /> {line}
                  </li>
                ))}
                {index.conventions.length === 0 && <li className="text-slate-500">No conventions detected.</li>}
              </ul>
            </div>
            <p className="mono text-[10px] text-slate-600">fingerprint {index.fingerprint}</p>
          </div>
        ) : (
          <Empty title="Repository not indexed" body="Index the project to build the file map, symbol table, test map and blast-radius data." />
        )}
      </Panel>
    </div>
  );
}
