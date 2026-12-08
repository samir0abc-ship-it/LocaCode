import { useEffect, useRef, useState } from 'react';
import { Check, Send, ShieldCheck, SquareTerminal, X } from 'lucide-react';
import type { ChatAgentEvent, ChatMessageInput, ChatResponse } from '../../shared/ipc';
import type { ReasoningMode } from '../../shared/types';
import { Button, Panel, cn } from '../components';
import { clearChatAttachments, removeChatAttachment, useChatAttachments } from '../chatBridge';

interface DisplayMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  tone?: 'ok' | 'error';
  images?: string[];
}

interface PendingApproval {
  approvalId: string;
  tool: string;
  summary: string;
}

export default function ChatPanel({
  mode,
  onApprovalsChanged,
}: {
  mode: ReasoningMode;
  onApprovalsChanged?: () => void;
}) {
  const api = window.locacode;
  const [messages, setMessages] = useState<DisplayMessage[]>([
    {
      role: 'system',
      content:
        'LocaCode is evidence-first and agentic. It reads the project with tools before writing, and every write or command waits for your approval. Open a project to begin, or use /model commands for the model console.',
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [activeSkills, setActiveSkills] = useState<string[]>([]);
  const [visionEnabled, setVisionEnabled] = useState<boolean | null>(null);
  const attachments = useChatAttachments();
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef(false);
  const sawChunksRef = useRef(false);

  useEffect(() => {
    if (!api) return;
    void api.skills.list().then((skills) => {
      setActiveSkills(skills.filter((skill) => skill.enabled).map((skill) => skill.name));
    });
  }, [api]);

  useEffect(() => {
    if (!api) return;
    void api.settings
      .get()
      .then((settings) => setVisionEnabled(Boolean(settings.visionEnabled)))
      .catch(() => setVisionEnabled(false));
  }, [api]);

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
        setMessages((current) => [
          ...current,
          { role: 'tool', content: `▸ ${event.summary}` },
        ]);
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
        setMessages((current) => [
          ...current,
          { role: 'tool', content: `⏸ Waiting for approval: ${event.summary}`, tone: 'error' },
        ]);
        return;
      }
      if (event.type === 'status' && event.status !== 'completed' && event.status !== 'awaiting-approval') {
        setMessages((current) => [...current, { role: 'system', content: event.message }]);
      }
    });
  }, [api]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, pending, attachments]);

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
      if (!existing.content) {
        // The last step produced no text; drop the empty placeholder instead of duplicating earlier text.
        updated.splice(target, 1);
      }
      return updated;
    });
    setPending(response.awaitingApproval ?? null);
    if (response.warning && !response.awaitingApproval) {
      setMessages((current) => [...current, { role: 'system', content: response.warning! }]);
    }
  };

  const send = async () => {
    const queued = attachments;
    const text = input.trim() || (queued.length ? 'What do you see in this screenshot?' : '');
    if (!text || busy || !api) return;
    setInput('');
    setBusy(true);
    setPending(null);
    const images = visionEnabled ? queued.map((attachment) => attachment.dataUrl) : [];
    setMessages((current) => [
      ...current,
      { role: 'user', content: text, ...(images.length ? { images } : {}) },
    ]);

    try {
      if (text.startsWith('/model') || text === '/help') {
        const result = await api.models.execute(text);
        const lines = result.lines.join('\n');
        setMessages((current) => [
          ...current,
          {
            role: 'assistant',
            content: result.approvalRequired
              ? `${lines}\n\nApproval #${result.approval?.id ?? ''} is waiting in the Approvals panel.`
              : lines,
          },
        ]);
        return;
      }
      if (queued.length && !visionEnabled) {
        const saved = queued.map((attachment) => attachment.path ?? attachment.name).join(', ');
        setMessages((current) => [
          ...current,
          {
            role: 'system',
            content: `Screenshot saved locally: ${saved}\nVision is off, so the image was not sent to the model. Enable "Send screenshots to the model" in Settings → Engine and use a vision-capable model to let it see the image.`,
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
          role: message.role,
          content: message.content,
          ...(message.images?.length ? { images: message.images } : {}),
        }));
      const response = await api.chat.send(
        [...history, { role: 'user', content: text, ...(images.length ? { images } : {}) }],
        mode,
      );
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
      const response = approved
        ? await api.chat.resume(current.approvalId)
        : await api.chat.cancel(current.approvalId);
      streamRef.current = false;
      applyResponse(response);
    } catch (error) {
      streamRef.current = false;
      setMessages((list) => [...list, { role: 'system', content: (error as Error).message }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      className="h-full"
      title="Chat"
      subtitle={
        activeSkills.length > 0
          ? `Agentic · Skills active: ${activeSkills.join(', ')} · writes and commands need approval`
          : 'Agentic · reads run automatically; writes and commands need approval'
      }
      bodyClassName="flex flex-col gap-3 overflow-hidden p-0"
    >
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
        {messages.map((message, index) => (
          <div
            key={index}
            className={cn(
              'max-w-[84%] whitespace-pre-wrap rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed',
              message.role === 'user'
                ? 'ml-auto border-accent-500/30 bg-accent-500/10 text-accent-50'
                : message.role === 'system'
                  ? 'border-ink-700 bg-ink-800/50 text-slate-400'
                  : message.role === 'tool'
                    ? cn(
                        'mono max-w-full text-[11px]',
                        message.tone === 'error'
                          ? 'border-rose-500/30 bg-rose-500/5 text-rose-200'
                          : 'border-emerald-500/20 bg-emerald-500/5 text-emerald-200',
                      )
                    : 'border-ink-700 bg-ink-900 text-slate-200',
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
        ))}

        {pending && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-rose-200">
              <ShieldCheck size={13} /> Approval required · {pending.tool}
            </p>
            <p className="mono mt-1 text-[11px] text-slate-400">{pending.summary}</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Review the diff or command in the Approvals panel. Approving here continues the same agent turn.
            </p>
            <div className="mt-2 flex gap-2">
              <Button variant="primary" size="sm" onClick={() => void decide(true)} disabled={busy}>
                <Check size={13} /> Approve &amp; continue
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void decide(false)} disabled={busy}>
                <X size={13} /> Reject
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-ink-800 p-3">
        {attachments.length > 0 && (
          <div className="mb-2">
            <div className="flex flex-wrap gap-2">
              {attachments.map((attachment) => (
                <div key={attachment.id} className="relative">
                  <img
                    src={attachment.dataUrl}
                    alt={attachment.name}
                    className="h-16 w-24 rounded border border-ink-700 object-cover"
                  />
                  <button
                    onClick={() => removeChatAttachment(attachment.id)}
                    className="focus-ring absolute -right-1.5 -top-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-ink-600 bg-ink-900 text-slate-300 hover:text-slate-100"
                    aria-label={`Remove ${attachment.name}`}
                    title={`Remove ${attachment.name}`}
                  >
                    <X size={9} />
                  </button>
                  <p className="mono mt-0.5 max-w-[6rem] truncate text-[9px] text-slate-500" title={attachment.path}>
                    {attachment.name}
                  </p>
                </div>
              ))}
            </div>
            {visionEnabled === false && (
              <p className="mt-1 text-[10px] text-rose-300/90">
                Vision is off: the PNG stays on disk but is not sent to the model. Enable “Send screenshots to the
                model” in Settings → Engine.
              </p>
            )}
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            rows={2}
            placeholder="Ask for work, or type /model recommend"
            className="focus-ring mono min-h-[42px] flex-1 resize-none rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600"
          />
          <Button variant="primary" onClick={() => void send()} disabled={busy || (!input.trim() && attachments.length === 0)}>
            <Send size={14} /> Send
          </Button>
        </div>
        <p className="mt-1.5 flex items-center gap-1 text-[10px] text-slate-600">
          <SquareTerminal size={11} /> Enter sends · Shift+Enter adds a line · tool calls appear inline
        </p>
      </div>
    </Panel>
  );
}
