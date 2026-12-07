import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

/**
 * Read-only xterm surface for streamed command output. It is a viewer, not a shell: input still
 * goes through the approval-gated command runner, so nothing here can execute anything.
 */

const DARK_THEME = {
  background: '#0b0f14',
  foreground: '#cbd5e1',
  cursor: '#2dd4bf',
  selectionBackground: '#14b8a633',
  black: '#0b0f14',
  red: '#f87171',
  green: '#34d399',
  yellow: '#cbd5e1',
  blue: '#38bdf8',
  magenta: '#94a3b8',
  cyan: '#2dd4bf',
  white: '#e2e8f0',
  brightBlack: '#64748b',
  brightRed: '#fca5a5',
  brightGreen: '#6ee7b7',
  brightYellow: '#e2e8f0',
  brightBlue: '#7dd3fc',
  brightMagenta: '#cbd5e1',
  brightCyan: '#5eead4',
  brightWhite: '#f8fafc',
} as const;

export default function TerminalConsole({
  text,
  className,
  onReady,
}: {
  text: string;
  className?: string;
  onReady?: (write: (chunk: string) => void) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const lastLength = useRef(0);

  useEffect(() => {
    if (!hostRef.current) return;
    const term = new Terminal({
      convertEol: true,
      disableStdin: true,
      cursorBlink: false,
      fontSize: 11.5,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      lineHeight: 1.35,
      scrollback: 5000,
      theme: DARK_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    termRef.current = term;
    try {
      fit.fit();
    } catch {
      // Host may not be laid out yet; the observer below will fit it.
    }
    const observer = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // ignore transient layout errors
      }
    });
    observer.observe(hostRef.current);
    onReady?.((chunk) => term.write(chunk));

    return () => {
      observer.disconnect();
      term.dispose();
      termRef.current = null;
      lastLength.current = 0;
    };
    // The terminal instance is created once per mount; text is streamed below.
  }, []);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (text.length < lastLength.current) {
      term.reset();
      lastLength.current = 0;
    }
    const delta = text.slice(lastLength.current);
    if (delta) term.write(delta);
    lastLength.current = text.length;
  }, [text]);

  return <div ref={hostRef} className={`xterm-host min-h-0 overflow-hidden rounded-lg border border-ink-800 bg-[#0b0f14] ${className ?? ''}`} />;
}
