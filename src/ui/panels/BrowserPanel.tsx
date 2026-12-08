import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  RotateCw,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { BrowserCapture } from '../../shared/ipc';
import { displayUrl, normalizeBrowserUrl } from '../../core/browser/url';
import { Badge, Button, Panel, Spinner, cn, inputClass } from '../components';
import { addChatAttachment } from '../chatBridge';
import type { FailLoadEvent, LocaCodeWebviewElement, NavigateEvent, TitleEvent } from '../webview';

const START_LINKS = [
  { label: 'localhost:5173', url: 'http://localhost:5173' },
  { label: 'localhost:3000', url: 'http://localhost:3000' },
  { label: 'localhost:8080', url: 'http://localhost:8080' },
  { label: 'DuckDuckGo', url: 'https://duckduckgo.com' },
];

/**
 * A single sandboxed browser tab inside LocaCode. Page state survives switching panels because the
 * webview element is created imperatively and only removed when the panel unmounts.
 */
export default function BrowserPanel({ onSendToChat }: { onSendToChat?: () => void }) {
  const api = window.locacode;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<LocaCodeWebviewElement | null>(null);
  const [address, setAddress] = useState('');
  const [currentUrl, setCurrentUrl] = useState('');
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [shot, setShot] = useState<BrowserCapture | null>(null);
  const [shotBusy, setShotBusy] = useState<'viewport' | 'full' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = document.createElement('webview') as unknown as LocaCodeWebviewElement;
    view.setAttribute('partition', 'persist:locacode-browser');
    view.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,sandbox=yes');
    view.setAttribute('src', 'about:blank');
    view.style.flex = '1 1 auto';
    view.style.width = '100%';
    view.style.height = '100%';
    view.style.border = '0';
    host.appendChild(view);
    viewRef.current = view;

    const sync = () => {
      try {
        setCanBack(view.canGoBack());
        setCanForward(view.canGoForward());
      } catch {
        setCanBack(false);
        setCanForward(false);
      }
    };
    const onStart = () => {
      setLoading(true);
      sync();
    };
    const onStop = () => {
      setLoading(false);
      sync();
      try {
        const url = view.getURL();
        if (url && url !== 'about:blank') {
          setCurrentUrl(url);
          setAddress(url);
          setStarted(true);
        }
      } catch {
        // The guest can detach while the window closes; ignore.
      }
    };
    const onNavigate = (event: Event) => {
      const detail = event as NavigateEvent;
      if (detail.url && detail.url !== 'about:blank') {
        setCurrentUrl(detail.url);
        setAddress(detail.url);
        setStarted(true);
        setError(null);
      }
      sync();
    };
    const onTitle = (event: Event) => setTitle((event as TitleEvent).title || '');
    const onFail = (event: Event) => {
      const detail = event as FailLoadEvent;
      if (detail.errorCode === -3) return; // aborted by a newer navigation
      setLoading(false);
      setError(`${detail.errorDescription || 'Load failed'} (${detail.errorCode}) — ${detail.validatedURL || 'unknown URL'}`);
    };

    view.addEventListener('did-start-loading', onStart);
    view.addEventListener('did-stop-loading', onStop);
    view.addEventListener('did-navigate', onNavigate);
    view.addEventListener('did-navigate-in-page', onNavigate);
    view.addEventListener('page-title-updated', onTitle);
    view.addEventListener('did-fail-load', onFail);

    return () => {
      view.removeEventListener('did-start-loading', onStart);
      view.removeEventListener('did-stop-loading', onStop);
      view.removeEventListener('did-navigate', onNavigate);
      view.removeEventListener('did-navigate-in-page', onNavigate);
      view.removeEventListener('page-title-updated', onTitle);
      view.removeEventListener('did-fail-load', onFail);
      view.remove();
      viewRef.current = null;
    };
  }, []);

  const navigate = (raw: string) => {
    const url = normalizeBrowserUrl(raw);
    if (!url) {
      setNotice('Enter an http(s) URL. Local addresses such as localhost:5173 default to http.');
      return;
    }
    setNotice(null);
    setError(null);
    setStarted(true);
    setAddress(url);
    const view = viewRef.current;
    if (!view) return;
    void view.loadURL(url).catch((cause: unknown) => {
      setError((cause as Error).message);
      setLoading(false);
    });
  };

  const capture = async (fullPage: boolean) => {
    if (!api) return;
    setShotBusy(fullPage ? 'full' : 'viewport');
    setNotice(null);
    try {
      const result = await api.browser.capture({ fullPage });
      setShot(result);
      if (result.note) setNotice(result.note);
    } catch (cause) {
      setNotice((cause as Error).message);
    } finally {
      setShotBusy(null);
    }
  };

  const sendToChat = () => {
    if (!shot) return;
    addChatAttachment({
      name: shot.name,
      dataUrl: shot.dataUrl,
      width: shot.width,
      height: shot.height,
      fullPage: shot.fullPage,
      ...(shot.path ? { path: shot.path } : {}),
    });
    setShot(null);
    setNotice(`Attached ${shot.name} to chat.`);
    onSendToChat?.();
  };

  return (
    <Panel
      className="h-full"
      title="Browser"
      subtitle={
        started
          ? title || displayUrl(currentUrl) || 'Loading…'
          : 'Run your dev server, then preview and screenshot it — only http(s) is allowed'
      }
      bodyClassName="flex flex-col overflow-hidden p-0"
    >
      <div className="flex flex-wrap items-center gap-1.5 border-b border-ink-800 px-2.5 py-2" data-locator="browser.toolbar">
        <Button
          size="xs"
          variant="ghost"
          onClick={() => viewRef.current?.goBack()}
          disabled={!canBack}
          title="Back"
        >
          <ArrowLeft size={12} />
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => viewRef.current?.goForward()}
          disabled={!canForward}
          title="Forward"
        >
          <ArrowRight size={12} />
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => (loading ? viewRef.current?.stop() : viewRef.current?.reload())}
          title={loading ? 'Stop' : 'Reload'}
        >
          <RotateCw size={12} className={cn(loading && 'animate-spin')} />
        </Button>
        <form
          className="flex min-w-0 flex-1 items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            navigate(address);
          }}
        >
          <div className="relative min-w-0 flex-1">
            <Globe size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="localhost:5173 or https://example.com"
              spellCheck={false}
              className={cn(inputClass, 'mono h-7 w-full pl-7 text-[11px]')}
            />
          </div>
          <Button size="xs" variant="ghost" type="submit" disabled={!address.trim()} title="Navigate">
            Go
          </Button>
        </form>
        <Badge tone={started ? 'info' : 'neutral'}>{started ? 'live' : 'idle'}</Badge>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => currentUrl && api?.browser.openExternal(currentUrl)}
          disabled={!currentUrl}
          title="Open in the system browser"
        >
          <ExternalLink size={12} />
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => void capture(false)}
          disabled={!started || shotBusy !== null}
          title="Capture the visible viewport and save it under .locacode/screenshots"
        >
          {shotBusy === 'viewport' ? <Spinner /> : <Camera size={12} />} Shot
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => void capture(true)}
          disabled={!started || shotBusy !== null}
          title="Capture the whole scrollable page"
        >
          {shotBusy === 'full' ? <Spinner /> : <ImageIcon size={12} />} Full page
        </Button>
      </div>

      <div className="relative min-h-0 flex-1 bg-white">
        <div ref={hostRef} className="flex h-full w-full" />

        {!started && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-ink-950 p-6 text-center">
            <Globe size={26} className="text-accent-400" />
            <div>
              <p className="text-sm font-semibold text-slate-200">Preview the app you are building</p>
              <p className="mx-auto mt-1 max-w-md text-[11px] leading-relaxed text-slate-500">
                Start your dev server, open it here, then take a screenshot and attach it to chat. Captures are saved
                under <span className="mono">.locacode/screenshots</span> and never leave the machine.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5">
              {START_LINKS.map((link) => (
                <Button key={link.url} size="xs" variant="ghost" onClick={() => navigate(link.url)}>
                  {link.label}
                </Button>
              ))}
            </div>
          </div>
        )}

        {loading && (
          <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-ink-800">
            <div className="h-0.5 w-1/3 animate-pulse rounded bg-accent-500" />
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 border-t border-rose-500/30 bg-rose-500/5 px-2.5 py-1.5 text-[10px] text-rose-200">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button className="underline" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 border-t border-ink-800 px-2.5 py-1.5 text-[10px] text-slate-400">
          <span className="min-w-0 flex-1 break-words">{notice}</span>
          <button className="underline" onClick={() => setNotice(null)}>
            dismiss
          </button>
        </div>
      )}

      {shot && (
        <div className="flex items-center gap-2.5 border-t border-ink-800 bg-ink-900/60 px-2.5 py-2">
          <img
            src={shot.dataUrl}
            alt={`Screenshot ${shot.name}`}
            className="h-16 w-24 shrink-0 rounded border border-ink-700 object-cover"
          />
          <div className="min-w-0 flex-1">
            <p className="mono truncate text-[10px] text-slate-300">
              {shot.name} · {shot.width}×{shot.height} · {(shot.bytes / 1024).toFixed(0)} KB
            </p>
            <p className="mono truncate text-[9px] text-slate-600" title={shot.path}>
              {shot.path ?? 'saved in app data'}
            </p>
            <p className="mt-0.5 flex items-center gap-1 text-[9px] text-slate-500">
              <ShieldCheck size={9} /> Local file only. Attaching sends it to the model only if vision is enabled.
            </p>
          </div>
          <Button size="xs" variant="primary" onClick={sendToChat}>
            <Send size={10} /> Send to chat
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setShot(null)} title="Discard preview">
            <X size={10} />
          </Button>
        </div>
      )}
    </Panel>
  );
}
