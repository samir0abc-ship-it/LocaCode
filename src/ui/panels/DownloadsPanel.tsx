import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { DownloadProgress } from '../../shared/types';
import { Badge, Button, Empty, Panel } from '../components';

function bytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function tone(state: DownloadProgress['state']): 'neutral' | 'good' | 'warn' | 'bad' | 'info' {
  if (state === 'done') return 'good';
  if (state === 'error' || state === 'cancelled') return 'bad';
  if (state === 'paused') return 'warn';
  return 'info';
}

export default function DownloadsPanel() {
  const api = window.locacode;
  const [downloads, setDownloads] = useState<DownloadProgress[]>([]);

  useEffect(() => {
    if (!api) return;
    void api.models.downloads().then(setDownloads);
    return api.models.onProgress((progress) => {
      setDownloads((current) => {
        const exists = current.some((item) => item.id === progress.id);
        return exists ? current.map((item) => (item.id === progress.id ? progress : item)) : [progress, ...current];
      });
    });
  }, [api]);

  return (
    <Panel
      title="Downloads"
      subtitle="Resumable, checksum-verified downloads. Partial files survive cancellation."
      className="h-full"
    >
      {downloads.length === 0 ? (
        <Empty
          title="No downloads yet"
          body="Start one from the Model Command Console with /model pull owner/repo:file.gguf. Every download asks for approval first."
        />
      ) : (
        <div className="space-y-2">
          {downloads.map((item) => {
            const percent = item.totalBytes > 0 ? Math.min(100, (item.receivedBytes / item.totalBytes) * 100) : 0;
            return (
              <div key={item.id} className="rounded-lg border border-ink-800 bg-ink-950/60 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="mono truncate text-xs text-slate-200">{item.id}</p>
                  <div className="flex items-center gap-2">
                    <Badge tone={tone(item.state)}>{item.state}</Badge>
                    {['downloading', 'resolving', 'verifying', 'queued', 'paused'].includes(item.state) && (
                      <Button size="sm" variant="ghost" onClick={() => void api?.models.cancel(item.id)} title="Cancel">
                        <X size={12} />
                      </Button>
                    )}
                  </div>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-800">
                  <div
                    className="h-full rounded-full bg-accent-500 transition-all"
                    style={{ width: `${item.totalBytes > 0 ? percent : item.state === 'done' ? 100 : 3}%` }}
                  />
                </div>
                <div className="mt-1.5 flex justify-between text-[10px] text-slate-500">
                  <span>
                    {bytes(item.receivedBytes)} / {item.totalBytes > 0 ? bytes(item.totalBytes) : 'unknown'}
                  </span>
                  <span>
                    {item.bytesPerSecond > 0 ? `${bytes(item.bytesPerSecond)}/s` : ''}
                    {item.attempts > 1 ? ` · attempt ${item.attempts}` : ''}
                  </span>
                </div>
                {item.error && <p className="mt-1 text-[10px] text-red-300">{item.error}</p>}
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
