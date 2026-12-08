import { useEffect, useState } from 'react';
import { Eye, FolderOpen, Github, Puzzle, Trash2, Upload } from 'lucide-react';
import type { SkillRecord } from '../../shared/types';
import type { ApprovalRequest } from '../../shared/types';
import type { SkillInstallResponse } from '../../shared/ipc';
import { Badge, Button, Empty, Notice, Panel, Spinner, cn } from '../components';
import { locator } from '../navigation';

export default function SkillsPanel({ onApprovalsChanged }: { onApprovalsChanged: () => void }) {
  const api = window.locacode;
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [url, setUrl] = useState('');
  const [lines, setLines] = useState<string[]>([]);
  const [pendingInstall, setPendingInstall] = useState<{
    kind: 'url' | 'local';
    value: string;
    approval: ApprovalRequest;
  } | null>(null);
  const [pendingRemove, setPendingRemove] = useState<{ skill: SkillRecord; approval: ApprovalRequest } | null>(null);
  const [preview, setPreview] = useState<{ id: string; name: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!api) return;
    setSkills(await api.skills.list());
  };

  useEffect(() => {
    void refresh();
  }, [api]);

  const install = async (kind: 'url' | 'local', value: string, approvalId?: string) => {
    if (!api) return;
    setBusy(true);
    try {
      const response: SkillInstallResponse = await api.skills.install({ kind, value }, approvalId);
      setLines(response.lines);
      setPendingInstall(
        response.approvalRequired && response.approval ? { kind, value, approval: response.approval } : null,
      );
      if (response.approvalRequired) onApprovalsChanged();
      if (response.ok) {
        setUrl('');
        await refresh();
      }
    } catch (error) {
      setLines([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  };

  const approveInstall = async () => {
    if (!api || !pendingInstall) return;
    const current = (await api.permissions.list()).find((item) => item.id === pendingInstall.approval.id);
    if (current && current.status !== 'pending' && current.status !== 'approved') {
      setLines([`Approval is ${current.status}. Nothing was downloaded.`]);
      setPendingInstall(null);
      return;
    }
    if (current?.status === 'pending') {
      await api.permissions.decide(pendingInstall.approval.id, true);
      onApprovalsChanged();
    }
    await install(pendingInstall.kind, pendingInstall.value, pendingInstall.approval.id);
  };

  const pickLocal = async () => {
    if (!api) return;
    const folder = await api.skills.pickFolder();
    if (folder) await install('local', folder);
  };

  const toggle = async (skill: SkillRecord) => {
    if (!api) return;
    const updated = await api.skills.toggle(skill.id, !skill.enabled);
    setSkills((current) => current.map((item) => (item.id === updated.id ? updated : item)));
  };

  const requestRemove = async (skill: SkillRecord) => {
    if (!api) return;
    const response = await api.skills.remove(skill.id);
    if (response.approvalRequired && response.approval) {
      setPendingRemove({ skill, approval: response.approval });
      onApprovalsChanged();
    }
  };

  const approveRemove = async () => {
    if (!api || !pendingRemove) return;
    const current = (await api.permissions.list()).find((item) => item.id === pendingRemove.approval.id);
    if (current && current.status !== 'pending' && current.status !== 'approved') {
      setLines([`Approval is ${current.status}. The skill was kept.`]);
      setPendingRemove(null);
      return;
    }
    if (current?.status === 'pending') {
      await api.permissions.decide(pendingRemove.approval.id, true);
      onApprovalsChanged();
    }
    const response = await api.skills.remove(pendingRemove.skill.id, pendingRemove.approval.id);
    setLines(response.lines);
    if (response.ok) {
      if (preview?.id === pendingRemove.skill.id) setPreview(null);
      setPendingRemove(null);
      await refresh();
    }
  };

  const openPreview = async (skill: SkillRecord) => {
    if (!api) return;
    try {
      setPreview({ id: skill.id, name: skill.name, text: await api.skills.read(skill.id) });
    } catch (error) {
      setLines([(error as Error).message]);
    }
  };

  const enabled = skills.filter((skill) => skill.enabled).length;

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_430px] gap-4">
      <Panel
        title={`Skills (${enabled} enabled / ${skills.length})`}
        subtitle="Install SKILL.md packages from GitHub or a folder. Enabled skills are injected into chat as reference instructions."
        className="min-h-0"
        bodyClassName="flex min-h-0 flex-col gap-3"
      >
        <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Github size={14} className="absolute left-2.5 top-2.5 text-slate-600" />
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && url.trim() && !busy) void install('url', url.trim());
                }}
                placeholder="https://github.com/owner/repo  or  owner/repo/tree/main/skills/my-skill"
                className="mono focus-ring w-full rounded-lg border border-ink-700 bg-ink-950 py-2 pl-8 pr-3 text-[11px]"
              />
            </div>
            <Button variant="primary" onClick={() => void install('url', url.trim())} disabled={busy || !url.trim()} {...locator('settings.skills.install')}>
              {busy ? <Spinner /> : <Upload size={14} />} Install
            </Button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
            <span>Accepts repo URLs, /tree/&lt;branch&gt;/&lt;folder&gt; links, raw SKILL.md links, and owner/repo.</span>
            <Button size="sm" variant="ghost" onClick={() => void pickLocal()} disabled={busy} {...locator('settings.skills.installFolder')}>
              <FolderOpen size={12} /> Install from folder
            </Button>
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
            If a repository holds several skills, LocaCode lists them instead of guessing. Installers never execute skill
            files; commands and writes still require their own approvals.
          </p>
        </div>

        {pendingInstall && (
          <Notice tone="warn" title={`Approval required: ${pendingInstall.kind === 'url' ? 'download' : 'copy'} skill`}>
            <p className="mono break-all">{pendingInstall.value}</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="primary" onClick={() => void approveInstall()} disabled={busy} {...locator('settings.skills.approveInstall')}>
                Approve &amp; install
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPendingInstall(null);
                  setLines(['Request dismissed. Nothing was downloaded or copied.']);
                }}
              >
                Dismiss
              </Button>
            </div>
          </Notice>
        )}

        {pendingRemove && (
          <Notice tone="warn" title={`Approval required: remove ${pendingRemove.skill.name}`}>
            <p>Deleting a skill removes its files from the LocaCode store. Your project files are not touched.</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="danger" onClick={() => void approveRemove()} {...locator('settings.skills.approveRemove')}>
                Approve &amp; remove
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPendingRemove(null)}>
                Cancel
              </Button>
            </div>
          </Notice>
        )}

        <div className="min-h-0 flex-1 space-y-2 overflow-auto">
          {skills.length === 0 ? (
            <Empty
              title="No skills installed"
              body="Paste a GitHub link above, or install a folder that contains SKILL.md. Skills stay off until you enable them."
            />
          ) : (
            skills.map((skill) => (
              <div key={skill.id} className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
                <div className="flex items-start gap-3">
                  <button
                    onClick={() => void toggle(skill)}
                    title={skill.enabled ? 'Disable skill' : 'Enable skill'}
                    {...locator('settings.skills.toggle')}
                    className={cn(
                      'focus-ring mt-0.5 h-4 w-7 shrink-0 rounded-full border transition',
                      skill.enabled ? 'border-accent-500/60 bg-accent-500/30' : 'border-ink-600 bg-ink-800',
                    )}
                  >
                    <span
                      className={cn(
                        'block h-3 w-3 rounded-full transition',
                        skill.enabled ? 'ml-3 bg-accent-300' : 'ml-0.5 bg-slate-500',
                      )}
                    />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-xs font-semibold text-slate-200">{skill.name}</p>
                      <Badge tone={skill.enabled ? 'good' : 'neutral'}>{skill.enabled ? 'enabled' : 'disabled'}</Badge>
                      <Badge tone="neutral">{skill.sourceType}</Badge>
                      {skill.version && <Badge tone="info">v{skill.version}</Badge>}
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{skill.description}</p>
                    <p className="mono mt-1 truncate text-[10px] text-slate-600" title={skill.source}>
                      {skill.source}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                      <span>{skill.files.length} file(s)</span>
                      <span>{Math.max(1, Math.round(skill.bytes / 1024))} KiB</span>
                      {skill.license && <span>{skill.license}</span>}
                      <button
                        className="flex items-center gap-1 text-accent-300 hover:text-accent-200"
                        onClick={() => void openPreview(skill)}
                        title={`View ${skill.name}`}
                        {...locator('settings.skills.view')}
                      >
                        <Eye size={11} /> View
                      </button>
                      <button
                        className="flex items-center gap-1 text-rose-300 hover:text-rose-200"
                        onClick={() => void requestRemove(skill)}
                        title={`Remove ${skill.name}`}
                        {...locator('settings.skills.remove')}
                      >
                        <Trash2 size={11} /> Remove
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {lines.length > 0 && (
          <pre className="mono max-h-40 shrink-0 overflow-auto whitespace-pre-wrap rounded-lg border border-ink-800 bg-ink-950 p-2.5 text-[10px] leading-relaxed text-slate-300">
            {lines.join('\n')}
          </pre>
        )}
      </Panel>

      <Panel
        title={preview ? preview.name : 'SKILL.md preview'}
        subtitle={preview ? preview.id : 'Instruction text only — never executed'}
        className="min-h-0"
        bodyClassName="p-2"
      >
        {preview ? (
          <pre className="mono h-full overflow-auto whitespace-pre-wrap rounded-lg border border-ink-800 bg-ink-950 p-3 text-[10px] leading-relaxed text-slate-300">
            {preview.text}
          </pre>
        ) : (
          <div className="space-y-3 p-2">
            <Notice tone="info" title="What a skill is">
              A folder with a <span className="mono">SKILL.md</span> file: YAML frontmatter with a name and description,
              followed by instructions. Optional supporting text files are installed next to it.
            </Notice>
            <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <Puzzle size={13} /> Minimal example
              </p>
              <pre className="mono mt-2 whitespace-pre-wrap text-[10px] leading-relaxed text-slate-400">{`---
name: release-checklist
description: Verify version bumps, changelog and tests before a release.
---

# Release checklist
1. Read package.json and ProjectState.md.
2. Run the project's test command.
3. Report gaps; never mark work done without passing gates.`}</pre>
            </div>
            <div className="rounded-lg border border-ink-800 bg-ink-950/60 p-3 text-[10px] leading-relaxed text-slate-500">
              Skills are untrusted third-party content. LocaCode labels them in the system prompt and keeps every
              permission check in force, so a skill cannot grant itself terminal or network access.
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
