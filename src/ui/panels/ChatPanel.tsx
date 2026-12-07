import { useEffect, useRef, useState } from 'react';
import { CornerDownLeft, MessageSquare, Send, ShieldCheck, Sparkles } from 'lucide-react';
import type { ChatMessageInput } from '../../shared/ipc';
import type { ReasoningMode } from '../../shared/types';
import { Badge, Button, Panel, cn } from '../components';

interface DisplayMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  at: string;
}

const SUGGESTIONS = [
  'Read the open project and describe its architecture with file citations.',
  'Write a failing test for the next unchecked item, then implement it.',
  '/model recommend',
];

export default function ChatPanel({ mode }: { mode: ReasoningMode }) {
  const api = window.locacode;
  const [messages, setMessages] = useState<DisplayMessage[]>([
    {
      role: 'system',
      content:
        'LocaCode is evidence-first. It reads before it writes, cites files, and never claims a test result it did not see. Open a project to ground the work; use /model for the model console.',
      at: '',
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [activeSkills, setActiveSkills] = useState<string[]>([]);
  const [pressure, setPressure] = useState<{ value: number; compacted: boolean } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef(false);

  useEffect(() => {
    if (!api) return;
    void api.skills.list().then((skills) => {
      setActiveSkills(skills.filter((skill) => skill.enabled).map((skill) => skill.name));
    });
  }, [api]);

  useEffect(() => {
    if (!api) return;
    return api.chat.onChunk((chunk) => {
      if (!streamRef.current) return;
      setMessages((current) => {
        const last = current[current.length - 1];
        if (!last || last.role !== 'assistant') return current;
        return [...current.slice(0, -1), { ...last, content: last.content + chunk.delta }];
      });
    });
  }, [api]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const send = async () => {
    const text = input.trim();
    if (!text || busy || !api) return;
    setInput('');
    setBusy(true);
    const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setMessages((current) => [...current, { role: 'user', content: text, at }]);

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
            at,
          },
        ]);
        return;
      }
      setMessages((current) => [...current, { role: 'assistant', content: '', at }]);
      streamRef.current = true;
      const history: ChatMessageInput[] = messages
        .filter((message) => message.role !== 'system')
        .map((message) => ({ role: message.role, content: message.content }));
      const response = await api.chat.send([...history, { role: 'user', content: text }], mode);
      streamRef.current = false;
      if (typeof response.pressure === 'number') {
        setPressure({ value: response.pressure, compacted: Boolean(response.compacted) });
      }
      setMessages((current) => {
        const last = current[current.length - 1];
        if (last?.role !== 'assistant') return current;
        return [...current.slice(0, -1), { ...last, content: response.text || last.content }];
      });
    } catch (error) {
      streamRef.current = false;
      setMessages((current) => [...current, { role: 'system', content: (error as Error).message, at }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      className="h-full"
      title={
        <span className="flex items-center gap-1.5">
          <MessageSquare size={13} className="text-accent-400" /> Chat
        </span>
      }
      subtitle={
        activeSkills.length > 0
          ? `Skills active: ${activeSkills.join(', ')} · configure an engine in Settings for live inference`
          : 'Mock mode is deterministic · configure an engine in Settings for real inference'
      }
      actions={
        <div className="flex items-center gap-1.5">
          {pressure && (
            <Badge tone={pressure.value >= 0.8 ? 'bad' : pressure.value >= 0.7 ? 'warn' : 'good'}>
              ctx {Math.round(pressure.value * 100)}%{pressure.compacted ? ' · compacted' : ''}
            </Badge>
          )}
          <Badge tone="neutral">{mode}</Badge>
        </div>
      }
      bodyClassName="flex min-h-0 flex-col p-0"
    >
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-auto px-3.5 py-3">
        {messages.map((message, index) => (
          <div key={index} className={cn('flex gap-2', message.role === 'user' ? 'flex-row-reverse' : 'flex-row')}>
            <div
              className={cn(
                'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[10px]',
                message.role === 'user'
                  ? 'border-accent-500/30 bg-accent-500/10 text-accent-300'
                  : message.role === 'system'
                    ? 'border-ink-700 bg-ink-800/60 text-slate-500'
                    : 'border-ink-700 bg-ink-800/60 text-sky-300',
              )}
            >
              {message.role === 'user' ? 'YOU' : message.role === 'system' ? 'SYS' : <Sparkles size={11} />}
            </div>
            <div className={cn('max-w-[80%] min-w-0', message.role === 'user' && 'items-end text-right')}>
              <div
                className={cn(
                  'whitespace-pre-wrap break-words rounded-lg border px-3 py-2 text-[12px] leading-relaxed',
                  message.role === 'user'
                    ? 'border-accent-500/25 bg-accent-500/[0.08] text-slate-100'
                    : message.role === 'system'
                      ? 'border-ink-700/70 bg-ink-800/40 text-slate-400'
                      : 'border-ink-700/70 bg-ink-900 text-slate-200',
                )}
              >
                {message.content || <span className="text-slate-500">…</span>}
              </div>
              {message.at && <p className="mt-0.5 text-[9px] text-slate-600">{message.at}</p>}
            </div>
          </div>
        ))}

        {messages.length === 1 && (
          <div className="mt-2 space-y-1.5">
            <p className="text-[10px] uppercase tracking-[0.1em] text-slate-600">Try</p>
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                onClick={() => setInput(suggestion)}
                className="block w-full rounded-lg border border-ink-800 bg-ink-950/40 px-2.5 py-1.5 text-left text-[11px] text-slate-400 transition hover:border-ink-700 hover:text-slate-200"
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-ink-800 p-2.5">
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
            className="focus-ring mono min-h-[42px] flex-1 resize-none rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-[11px] leading-relaxed text-slate-100 placeholder:text-slate-600"
          />
          <Button variant="primary" onClick={() => void send()} disabled={busy || !input.trim()}>
            <Send size={13} /> Send
          </Button>
        </div>
        <p className="mt-1 flex items-center gap-1 text-[9px] text-slate-600">
          <CornerDownLeft size={10} /> Enter sends · Shift+Enter adds a line
          <span className="mx-1 text-slate-700">|</span>
          <ShieldCheck size={10} /> writes and commands still need approval
        </p>
      </div>
    </Panel>
  );
}
