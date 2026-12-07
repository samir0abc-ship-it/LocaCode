import { useMemo } from 'react';
import { cn } from './components';

/**
 * Minimal, dependency-free unified diff. It renders the exact hunks the approval shows, so the
 * reviewer approves what will be written. No syntax guessing, no silent normalization.
 */

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'meta';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export function parseUnifiedDiff(diff: string): DiffLine[] {
  const lines = diff.replace(/\r\n/g, '\n').split('\n');
  let oldLine = 0;
  let newLine = 0;
  const out: DiffLine[] = [];
  for (const line of lines) {
    if (line.startsWith('@@')) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      out.push({ kind: 'meta', text: line });
      continue;
    }
    if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('diff ')) {
      out.push({ kind: 'meta', text: line });
      continue;
    }
    if (line.startsWith('+')) {
      out.push({ kind: 'add', text: line.slice(1), newLine });
      newLine += 1;
      continue;
    }
    if (line.startsWith('-')) {
      out.push({ kind: 'del', text: line.slice(1), oldLine });
      oldLine += 1;
      continue;
    }
    out.push({ kind: 'ctx', text: line.replace(/^ /, ''), oldLine, newLine });
    oldLine += 1;
    newLine += 1;
  }
  return out;
}

export function CodeDiff({ diff, className, emptyLabel = 'No changes' }: { diff: string; className?: string; emptyLabel?: string }) {
  const lines = useMemo(() => parseUnifiedDiff(diff ?? ''), [diff]);
  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (line.kind === 'add') added += 1;
      if (line.kind === 'del') removed += 1;
    }
    return { added, removed };
  }, [lines]);

  if (!diff?.trim()) {
    return <div className={cn('rounded-lg border border-ink-800 bg-ink-950/60 p-3 text-[11px] text-slate-500', className)}>{emptyLabel}</div>;
  }

  return (
    <div className={cn('overflow-hidden rounded-lg border border-ink-800 bg-ink-950', className)}>
      <div className="flex items-center justify-between border-b border-ink-800 px-2.5 py-1 text-[10px]">
        <span className="mono text-slate-500">unified diff</span>
        <span className="flex items-center gap-2">
          <span className="text-emerald-400">+{stats.added}</span>
          <span className="text-rose-400">−{stats.removed}</span>
        </span>
      </div>
      <div className="mono max-h-[420px] overflow-auto text-[11px] leading-[1.55]">
        {lines.map((line, index) => (
          <div
            key={index}
            className={cn(
              'flex gap-2 px-2',
              line.kind === 'add' && 'diff-add',
              line.kind === 'del' && 'diff-del',
              line.kind === 'meta' && 'bg-ink-900/70 text-slate-500',
              line.kind === 'ctx' && 'text-slate-400',
            )}
          >
            <span className="w-8 shrink-0 select-none text-right text-slate-600">
              {line.kind === 'add' ? '' : (line.oldLine ?? '')}
            </span>
            <span className="w-8 shrink-0 select-none text-right text-slate-600">
              {line.kind === 'del' ? '' : (line.newLine ?? '')}
            </span>
            <span className="w-3 shrink-0 select-none text-slate-600">
              {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
            </span>
            <span className="min-w-0 whitespace-pre-wrap break-all">{line.text || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Builds a unified diff between two strings for the approval preview. */
export function buildUnifiedDiff(filePath: string, before: string, after: string): string {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  const out = [`--- a/${filePath}`, `+++ b/${filePath}`];
  // Trim common prefix/suffix so the hunk header is meaningful.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const context = 2;
  const from = Math.max(0, start - context);
  const oldCount = Math.min(a.length, endA + context) - from;
  const newCount = Math.min(b.length, endB + context) - from;
  out.push(`@@ -${from + 1},${oldCount} +${from + 1},${newCount} @@`);
  for (let index = from; index < start; index += 1) out.push(` ${a[index] ?? ''}`);
  for (let index = start; index < endA; index += 1) out.push(`-${a[index] ?? ''}`);
  for (let index = start; index < endB; index += 1) out.push(`+${b[index] ?? ''}`);
  const tail = Math.min(a.length, endA + context);
  for (let index = endA; index < tail; index += 1) out.push(` ${a[index] ?? ''}`);
  if (out.length > 4000) {
    return [...out.slice(0, 4000), '… diff truncated for display; the write uses the full content …'].join('\n');
  }
  return out.join('\n');
}
