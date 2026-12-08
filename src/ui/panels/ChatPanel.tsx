import { useEffect, useMemo, useRef, useState } from 'react';
import { Boxes, Check, ChevronDown, CornerDownLeft, Send, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { ChatAgentEvent, ChatMessageInput, ChatResponse, ProjectSummary } from '../../shared/ipc';
import type { ApprovalRequest, ReasoningMode } from '../../shared/types';
import { Badge, Button, cn } from '../components';
import { clearChatAttachments, removeChatAttachment, useChatAttachments } from '../chatBridge';
import { loadMessages, saveMessages, firstLineTitle, type StoredMessage } from '../sessions';
import { locator } from '../navigation';

interface PendingApproval {
  approvalId: string;
  tool: string;
  summary: string;
}

interface SkillApproval {
  kind: 'install' | 'remove';
  label: string;
  value: string;
  skillId?: string;
  approval: ApprovalRequest;
}

const WELCOME: StoredMessage = {
  role: 'system',
  content:
    'LocaCode is evidence-first and agentic. It reads the project with tools before writing, and every write or command waits for your approval. Open a project, or type /help for commands.',
};

/**
 * Anchor B — the Work screen. Transcript with collapsible tool cards, inline approvals, attachment
 * chips, and a composer with @mentions, slash commands, mode and model selectors plus a read-only
 * context meter. All agent, tool, permission and compaction behaviour is unchanged.
 */
export default function ChatPanel({
  sessionId,
  mode,
  modelLabel,
  project,
  onMode,
  onTitle,
  onOpenModels,
  onOpenSettings,
  onApprovalsChanged,
}: {
  sessionId: string;
  mode: ReasoningMode;
  modelLabel: string;
  project: ProjectSummary | null;
  onMode: (next: ReasoningMode) => void;
  onTitle: (title: string) => void;
  onOpenModels: () => void;
  onOpenSettings: () => void;
  onApprovalsChanged?: () => void;
}) {
  const api = window.locacode;
  const [messages, setMessages] = useState<StoredMessage[]>(() => loadMessages(sessionId) ?? [WELCOME]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [activeSkills, setActiveSkills] = useState<string[]>([]);
  const [visionEnabled, setVisionEnabled] = useState<boolean | null>(null);
  const [pressure, setPressure] = useState<number | null>(null);
  const attachments = useChatAttachments();
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [skillApproval, setSkillApproval] = useState<SkillApproval | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [mention, setMention] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef(false);
  const sawChunksRef = useRef(false);
  const titledRef = useRef(false);

  useEffect(() => {
    saveMessages(sessionId, messages);
  }, [sessionId, messages]);

  useEffect(() => {
    if (!api) return;
    void api.skills.list().then((skills) => {
      setActiveSkills(skills.filter((skill) => skill.enabled).map((skill) => skill.name));
    });
  }, [api, input]);

  useEffect(() => {
    if (!api) return;
    void api.settings
      .get()
      .then((settings) => setVisionEnabled(Boolean(settings.visionEnabled)))
      .catch(() => setVisionEnabled(false));
  }, [api]);

  useEffect(() => {
    if (!api || !project) {
      setFiles([]);
      return;
    }
    void api.project
      .tree()
      .then((tree) => setFiles(tree.filter((item) => item.type === 'file').map((item) => item.path).slice(0, 400)))
      .catch(() => setFiles([]));
  }, [api, project?.root]);

  useEffect(() => {
    if (!api) return;
    return api.chat.onChunk((chunk) => {
      if (!streamRef.current) return;
      sawChunksRef.current = true;
      setMessages((current) => {
        const last = current[current.length - 1];
        if (!last || last.role !== 'assistant') return current;
        return [...current.slice(0, -1), { ...last, content: last.content + chunk.delta }];
      });
    });
  }, [api]);

  useEffect(() => {
    if (!api) return;
    return api.chat.onEvent((event: ChatAgentEvent) => {
      if (event.type === 'tool-call') {
        setMessages((current) => [...current, { role: 'tool', content: `▸ ${event.summary}` }]);
        return;
      }
      if (event.type === 'tool-result') {
        const body = event.output.length > 1200 ? `${event.output.slice(0, 1200)}\n[truncated]` : event.output;
        setMessages((current) => [
          ...current,
          { role: 'tool', content: `${event.ok ? '✓' : '✗'} ${event.name}\n${body}`, tone: event.ok ? 'ok' : 'error' },
          { role: 'assistant', content: '' },
        ]);
        return;
      }
      if (event.type === 'approval-required') {
        setMessages((current) => [...current, { role: 'tool', content: `⏸ Waiting for approval: ${event.summary}`, tone: 'error' }]);
        return;
      }
      if (event.type === 'status' && event.status !== 'completed' && event.status !== 'awaiting-approval') {
        setMessages((current) => [...current, { role: 'system', content: event.message }]);
      }
    });
  }, [api]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, pending, skillApproval, attachments]);

  const pushAssistant = (content: string) => setMessages((current) => [...current, { role: 'assistant', content }]);

  const applyResponse = (response: ChatResponse) => {
    const streamed = sawChunksRef.current;
    setMessages((current) => {
      const index = [...current].reverse().findIndex((message) => message.role === 'assistant');
      if (index === -1) {
        return response.text ? [...current, { role: 'assistant', content: response.text }] : current;
      }
      const target = current.length - 1 - index;
      const updated = [...current];
      const existing = updated[target]!;
      if (!streamed) {
        updated[target] = {
          ...existing,
          content: response.text || existing.content || (response.awaitingApproval ? '' : '(no text returned)'),
        };
        return updated;
      }
      if (!existing.content) updated.splice(target, 1);
      return updated;
    });
    if (typeof response.pressure === 'number') setPressure(response.pressure);
    setPending(response.awaitingApproval ?? null);
    if (response.warning && !response.awaitingApproval) {
      setMessages((current) => [...current, { role: 'system', content: response.warning! }]);
    }
  };

  const skillCommand = async (args: string[]) => {
    if (!api) return;
    const [action, ...rest] = args;
    const value = rest.join(' ').trim();
    if (!action || action === 'list') {
      const skills = await api.skills.list();
      pushAssistant(
        skills.length === 0
          ? 'No skills installed. Use /skill install <github-url-or-folder> to add one. Every install needs approval.'
          : `Skills (${skills.filter((skill) => skill.enabled).length} enabled / ${skills.length}):\n${skills
              .map((skill) => `• ${skill.name} — ${skill.enabled ? 'enabled' : 'disabled'} (${skill.sourceType})`)
              .join('\n')}`,
      );
      return;
    }
    if (action === 'install') {
      if (!value) {
        pushAssistant('Usage: /skill install <github-url | owner/repo | folder path>');
        return;
      }
      const response = await api.skills.install({ kind: 'url', value });
      if (response.approvalRequired && response.approval) {
        setSkillApproval({ kind: 'install', label: `Install skill from ${value}`, value, approval: response.approval });
        onApprovalsChanged?.();
        pushAssistant(`Approval required to install ${value}. Review it below.`);
        return;
      }
      pushAssistant(response.lines.join('\n'));
      onApprovalsChanged?.();
      return;
    }
    if (action === 'enable' || action === 'disable') {
      const skills = await api.skills.list();
      const match = skills.find((skill) => skill.name.toLowerCase() === value.toLowerCase() || skill.id === value);
      if (!match) {
        pushAssistant(`No installed skill named "${value}".`);
        return;
      }
      const updated = await api.skills.toggle(match.id, action === 'enable');
      pushAssistant(`${updated.name} is now ${updated.enabled ? 'enabled' : 'disabled'}.`);
      return;
    }
    if (action === 'view') {
      const skills = await api.skills.list();
      const match = skills.find((skill) => skill.name.toLowerCase() === value.toLowerCase() || skill.id === value);
      if (!match) {
        pushAssistant(`No installed skill named "${value}".`);
        return;
      }
      pushAssistant(await api.skills.read(match.id));
      return;
    }
    if (action === 'remove') {
      const skills = await api.skills.list();
      const match = skills.find((skill) => skill.name.toLowerCase() === value.toLowerCase() || skill.id === value);
      if (!match) {
        pushAssistant(`No installed skill named "${value}".`);
        return;
      }
      const response = await api.skills.remove(match.id);
      if (response.approvalRequired && response.approval) {
        setSkillApproval({
          kind: 'remove',
          label: `Remove skill ${match.name}`,
          value: match.name,
          skillId: match.id,
          approval: response.approval,
        });
        onApprovalsChanged?.();
        pushAssistant(`Approval required to remove ${match.name}. Review it below.`);
        return;
      }
      pushAssistant(response.lines.join('\n'));
      return;
    }
    pushAssistant('Usage: /skill install|list|enable|disable|remove|view …');
  };

  const mcpCommand = async (args: string[]) => {
    if (!api) return;
    const [action, ...rest] = args;
    const connectors = await api.connectors.list();
    if (!action || action === 'list') {
      pushAssistant(
        connectors.length === 0
          ? 'No connectors reported.'
          : `Connectors (${connectors.length}):\n${connectors
              .map((item) => `• ${item.id} — ${item.status}, ${item.transport}, tools: ${item.capabilities.join(', ')}`)
              .join('\n')}`,
      );
      return;
    }
    if (action === 'tools') {
      const id = rest.join(' ').trim();
      const match = connectors.find((item) => item.id === id || item.name.toLowerCase() === id.toLowerCase());
      if (!match) {
        pushAssistant(`No connector named "${id}". Try /mcp list.`);
        return;
      }
      pushAssistant(
        `${match.name} (${match.transport}, ${match.status})\n${match.description}\nTools: ${match.capabilities.join(', ') || 'none'}${
          match.envVars.length ? `\nEnv vars: ${match.envVars.join(', ')}` : ''
        }${match.requiresApproval ? '\nEvery call needs approval.' : ''}`,
      );
      return;
    }
    if (action === 'add' || action === 'enable' || action === 'disable' || action === 'remove') {
      pushAssistant(
        `Connector ${action} is managed in Settings → Connectors. This build ships the bundled connector registry; /mcp list and /mcp tools <id> read the same registry, so both views always agree.`,
      );
      return;
    }
    pushAssistant('Usage: /mcp list|tools <id> …');
  };

  const send = async () => {
    const queued = attachments;
    const text = input.trim() || (queued.length ? 'What do you see in this screenshot?' : '');
    if (!text || busy || !api) return;
    setInput('');
    setMention(null);
    setBusy(true);
    setPending(null);
    if (!titledRef.current) {
      titledRef.current = true;
      onTitle(firstLineTitle(text));
    }
    const images = visionEnabled ? queued.map((attachment) => attachment.dataUrl) : [];
    setMessages((current) => [...current, { role: 'user', content: text, ...(images.length ? { images } : {}) }]);

    try {
      if (text.startsWith('/skill')) {
        await skillCommand(text.replace('/skill', '').trim().split(/\s+/).filter(Boolean));
        return;
      }
      if (text.startsWith('/mcp')) {
        await mcpCommand(text.replace('/mcp', '').trim().split(/\s+/).filter(Boolean));
        return;
      }
      if (text.startsWith('/model') || text === '/help') {
        if (text === '/help') {
          pushAssistant(
            [
              'Commands:',
              '/model recommend | list | doctor | search <query> | pull <owner/repo:file.gguf>',
              '/skill install|list|enable|disable|remove|view …',
              '/mcp list|tools <id>',
              '',
              'Everything else lives in Settings (⌘,) and the palette (⌘K).',
            ].join('\n'),
          );
          return;
        }
        const result = await api.models.execute(text);
        const lines = result.lines.join('\n');
        pushAssistant(
          result.approvalRequired ? `${lines}\n\nApproval #${result.approval?.id ?? ''} is waiting in Changes.` : lines,
        );
        return;
      }
      if (queued.length && !visionEnabled) {
        const saved = queued.map((attachment) => attachment.path ?? attachment.name).join(', ');
        setMessages((current) => [
          ...current,
          {
            role: 'system',
            content: `Screenshot saved locally: ${saved}\nVision is off, so the image was not sent to the model. Enable "Send screenshots to the model" in Settings → Engine and use a vision-capable model.`,
          },
        ]);
      }
      clearChatAttachments();
      setMessages((current) => [...current, { role: 'assistant', content: '' }]);
      streamRef.current = true;
      sawChunksRef.current = false;
      const history: ChatMessageInput[] = messages
        .filter((message) => message.role === 'user' || message.role === 'assistant')
        .map((message) => ({
          role: message.role as 'user' | 'assistant',
          content: message.content,
          ...(message.images?.length ? { images: message.images } : {}),
        }));
      const response = await api.chat.send([...history, { role: 'user', content: text, ...(images.length ? { images } : {}) }], mode);
      streamRef.current = false;
      applyResponse(response);
    } catch (error) {
      streamRef.current = false;
      setMessages((current) => [...current, { role: 'system', content: (error as Error).message }]);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (approved: boolean) => {
    if (!api || !pending || busy) return;
    const current = pending;
    setBusy(true);
    try {
      await api.permissions.decide(current.approvalId, approved);
      onApprovalsChanged?.();
      setPending(null);
      setMessages((list) => [...list, { role: 'assistant', content: '' }]);
      streamRef.current = true;
      sawChunksRef.current = false;
      const response = approved ? await api.chat.resume(current.approvalId) : await api.chat.cancel(current.approvalId);
      streamRef.current = false;
      applyResponse(response);
    } catch (error) {
      streamRef.current = false;
      setMessages((list) => [...list, { role: 'system', content: (error as Error).message }]);
    } finally {
      setBusy(false);
    }
  };

  const decideSkill = async (approved: boolean) => {
    if (!api || !skillApproval) return;
    const current = skillApproval;
    setBusy(true);
    try {
      if (approved) {
        const latest = (await api.permissions.list()).find((item) => item.id === current.approval.id);
        if (latest?.status === 'pending') await api.permissions.decide(current.approval.id, true);
        onApprovalsChanged?.();
        if (current.kind === 'install') {
          const response = await api.skills.install({ kind: 'url', value: current.value }, current.approval.id);
          pushAssistant(response.lines.join('\n'));
        } else if (current.skillId) {
          const response = await api.skills.remove(current.skillId, current.approval.id);
          pushAssistant(response.lines.join('\n'));
        }
      } else {
        await api.permissions.decide(current.approval.id, false);
        onApprovalsChanged?.();
        pushAssistant('Request rejected. Nothing was installed or removed.');
      }
      setSkillApproval(null);
    } catch (error) {
      pushAssistant((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const mentionOptions = useMemo(() => {
    if (mention === null) return [];
    const needle = mention.toLowerCase();
    return files.filter((path) => !needle || path.toLowerCase().includes(needle)).slice(0, 8);
  }, [files, mention]);

  const onInput = (value: string) => {
    setInput(value);
    const match = /(?:^|\s)@([\w./-]*)$/.exec(value);
    setMention(match ? match[1] ?? '' : null);
  };

  const insertMention = (path: string) => {
    setInput((current) => current.replace(/@[\w./-]*$/, `@${path} `));
    setMention(null);
  };

  const skillChips = activeSkills.length;
  const pendingCount = (pending ? 1 : 0) + (skillApproval ? 1 : 0);

  return (
    <div className="flex h-full min-h-0 flex-col" {...locator('work.screen')}>
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-2.5 overflow-auto px-4 py-4">
        {messages.map((message, index) => {
          if (message.role === 'tool') {
            const [summary, ...rest] = message.content.split('\n');
            const body = rest.join('\n').trim();
            return (
              <details
                key={index}
                className={cn(
                  'group rounded-lg border px-2.5 py-1.5 text-[11px]',
                  message.tone === 'error'
                    ? 'border-rose-500/25 bg-rose-500/[0.04] text-rose-200'
                    : 'border-ink-800 bg-ink-900/50 text-slate-400',
                )}
                {...locator('work.toolCard')}
              >
                <summary className="mono flex cursor-pointer list-none items-center gap-1.5">
                  <ChevronDown size={11} className="shrink-0 text-slate-600 transition group-open:rotate-0 -rotate-90" />
                  <span className="min-w-0 flex-1 truncate">{summary}</span>
                  {body && <span className="text-[9px] text-slate-600">tool</span>}
                </summary>
                {body && <pre className="mono mt-1.5 overflow-auto whitespace-pre-wrap border-t border-ink-800 pt-1.5 text-[10px] leading-relaxed">{body}</pre>}
              </details>
            );
          }
          return (
            <div
              key={index}
              className={cn(
                'max-w-[86%] whitespace-pre-wrap rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed',
                message.role === 'user'
                  ? 'ml-auto border-accent-500/30 bg-accent-500/10 text-accent-50'
                  : message.role === 'system'
                    ? 'border-ink-800 bg-ink-800/40 text-slate-500 text-[11.5px]'
                    : 'border-ink-700/80 bg-ink-900 text-slate-200',
              )}
            >
              {message.images?.length ? (
                <div className="mb-2 flex flex-wrap gap-2">
                  {message.images.map((src, imageIndex) => (
                    <img
                      key={imageIndex}
                      src={src}
                      alt={`Screenshot ${imageIndex + 1}`}
                      className="max-h-52 max-w-full rounded-lg border border-ink-700 object-contain"
                    />
                  ))}
                </div>
              ) : null}
              {message.content || <span className="text-slate-500">…</span>}
            </div>
          );
        })}

        {pending && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/[0.05] p-3" {...locator('work.approval')}>
            <p className="flex items-center gap-1.5 text-xs font-medium text-rose-200">
              <ShieldCheck size={13} /> Approval required · {pending.tool}
            </p>
            <p className="mono mt-1 text-[11px] text-slate-400">{pending.summary}</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Review the diff or command in Changes. Approving here continues the same agent turn.
            </p>
            <div className="mt-2 flex gap-2">
              <Button variant="primary" size="sm" onClick={() => void decide(true)} disabled={busy} {...locator('work.approval.approve')}>
                <Check size={13} /> Approve &amp; continue
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void decide(false)} disabled={busy} {...locator('work.approval.reject')}>
                <X size={13} /> Reject
              </Button>
            </div>
          </div>
        )}

        {skillApproval && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/[0.05] p-3" {...locator('work.skillApproval')}>
            <p className="flex items-center gap-1.5 text-xs font-medium text-rose-200">
              <Sparkles size={13} /> {skillApproval.label}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Skills are untrusted instruction text. Installing never executes files and never grants permissions.
            </p>
            <div className="mt-2 flex gap-2">
              <Button variant="primary" size="sm" onClick={() => void decideSkill(true)} disabled={busy} {...locator('work.skillApproval.approve')}>
                <Check size={13} /> {skillApproval.kind === 'install' ? 'Approve & install' : 'Approve & remove'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void decideSkill(false)} disabled={busy}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-ink-800 px-3 pb-2.5 pt-2">
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {attachments.map((attachment) => (
              <div key={attachment.id} className="relative">
                <img src={attachment.dataUrl} alt={attachment.name} className="h-14 w-20 rounded border border-ink-700 object-cover" />
                <button
                  onClick={() => removeChatAttachment(attachment.id)}
                  className="focus-ring absolute -right-1.5 -top-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-ink-600 bg-ink-900 text-slate-300 hover:text-slate-100"
                  aria-label={`Remove ${attachment.name}`}
                  title={`Remove ${attachment.name}`}
                  {...locator('composer.attachment.remove')}
                >
                  <X size={9} />
                </button>
                <p className="mono mt-0.5 max-w-[5rem] truncate text-[9px] text-slate-500" title={attachment.path}>
                  {attachment.name}
                </p>
              </div>
            ))}
            {visionEnabled === false && (
              <p className="w-full text-[10px] text-rose-300/90">
                Vision is off: the PNG stays on disk but is not sent to the model.
              </p>
            )}
          </div>
        )}

        {mention !== null && mentionOptions.length > 0 && (
          <div className="mb-1.5 max-h-40 overflow-auto rounded-lg border border-ink-700 bg-ink-900 p-1" {...locator('composer.mentions')}>
            {mentionOptions.map((path) => (
              <button
                key={path}
                onClick={() => insertMention(path)}
                className="mono flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[10.5px] text-slate-400 hover:bg-ink-800 hover:text-slate-200"
              >
                @{path}
              </button>
            ))}
          </div>
        )}

        <div className="rounded-xl border border-ink-700 bg-ink-950/70 focus-within:border-accent-500/50">
          <textarea
            value={input}
            onChange={(event) => onInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
              if (event.key === 'Escape') setMention(null);
            }}
            rows={2}
            placeholder="Ask for work, @ a file, or type / for commands"
            className="mono min-h-[46px] w-full resize-none bg-transparent px-3 py-2 text-xs text-slate-100 outline-none placeholder:text-slate-600"
            {...locator('composer.input')}
          />
          <div className="flex flex-wrap items-center gap-1.5 border-t border-ink-800/80 px-2 py-1.5">
            <div className="flex items-center gap-0.5 rounded-md border border-ink-800 p-0.5" title="Reasoning mode">
              {[
                { id: 'deep', label: 'Plan', mode: 'deep' as ReasoningMode },
                { id: 'balanced', label: 'Act', mode: 'balanced' as ReasoningMode },
              ].map((option) => (
                <button
                  key={option.id}
                  onClick={() => onMode(option.mode)}
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10px] transition',
                    mode === option.mode ? 'bg-ink-700 text-slate-100' : 'text-slate-500 hover:text-slate-300',
                  )}
                  {...locator(`composer.mode.${option.id}`)}
                >
                  {option.label}
                </button>
              ))}
              <button
                disabled
                title="Auto-accept is blocked by project policy: writes, exec, network and destructive actions always need approval."
                className="cursor-not-allowed rounded px-1.5 py-0.5 text-[10px] text-slate-600"
                {...locator('composer.mode.autoAccept')}
              >
                Auto-accept
              </button>
            </div>

            <button
              onClick={onOpenModels}
              className="focus-ring flex items-center gap-1 rounded-md border border-ink-800 px-1.5 py-0.5 text-[10px] text-slate-400 hover:border-ink-700 hover:text-slate-200"
              title="Open Models"
              {...locator('composer.models')}
            >
              <Boxes size={11} /> {modelLabel}
            </button>

            <button
              onClick={onOpenSettings}
              className="focus-ring rounded-md border border-ink-800 px-1.5 py-0.5 text-[10px] text-slate-500 hover:border-ink-700 hover:text-slate-300"
              title="Settings"
            >
              ⚙
            </button>

            {skillChips > 0 && (
              <Badge tone="accent" className="ml-1">
                {skillChips} skill{skillChips === 1 ? '' : 's'}
              </Badge>
            )}
            {pendingCount > 0 && <Badge tone="warn">{pendingCount} awaiting</Badge>}

            <div className="ml-auto flex items-center gap-2">
              <span className="flex items-center gap-1.5" title="Context pressure (read-only)">
                <span className="text-[9px] text-slate-600">context</span>
                <span className="h-1 w-16 overflow-hidden rounded-full bg-ink-800">
                  <span
                    className={cn(
                      'block h-full rounded-full',
                      (pressure ?? 0) >= 0.8 ? 'bg-rose-500' : (pressure ?? 0) >= 0.7 ? 'bg-sky-500' : 'bg-accent-500',
                    )}
                    style={{ width: `${Math.max(2, Math.round((pressure ?? 0) * 100))}%` }}
                  />
                </span>
                <span className="mono text-[9px] text-slate-500">{Math.round((pressure ?? 0) * 100)}%</span>
              </span>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void send()}
                disabled={busy || (!input.trim() && attachments.length === 0)}
                {...locator('composer.send')}
              >
                <Send size={13} /> Send
              </Button>
            </div>
          </div>
        </div>
        <p className="mt-1 flex items-center gap-1 text-[9.5px] text-slate-600">
          <CornerDownLeft size={9} /> Enter sends · Shift+Enter adds a line · reads run automatically, writes and commands need approval
        </p>
      </div>
    </div>
  );
}
