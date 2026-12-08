import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { X } from 'lucide-react';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'danger' | 'subtle';
  size?: 'xs' | 'sm' | 'md';
};

export function Button({ variant = 'subtle', size = 'md', className, ...props }: ButtonProps) {
  const base =
    'focus-ring inline-flex select-none items-center justify-center gap-1.5 rounded-lg font-medium transition-all duration-150 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40 disabled:active:translate-y-0';
  const variants = {
    primary:
      'bg-accent-500 text-ink-950 shadow-[0_1px_0_rgb(255_255_255/0.15)_inset,0_6px_16px_-8px_rgb(var(--accent-500))] hover:bg-accent-400',
    ghost: 'border border-ink-700 bg-ink-900/40 text-slate-200 hover:border-ink-600 hover:bg-ink-800/70',
    danger: 'border border-rose-500/35 bg-rose-500/10 text-rose-200 hover:border-rose-500/60 hover:bg-rose-500/20',
    subtle: 'bg-ink-800/80 text-slate-200 hover:bg-ink-700',
  } as const;
  const sizes = { xs: 'h-6 px-2 text-[11px]', sm: 'h-7 px-2.5 text-xs', md: 'h-9 px-3.5 text-sm' } as const;
  return <button className={cn(base, variants[variant], sizes[size], className)} {...props} />;
}

export function IconButton({
  label,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button
      title={label}
      aria-label={label}
      className={cn(
        'focus-ring inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition hover:bg-ink-800 hover:text-slate-100',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
  tone = 'default',
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  tone?: 'default' | 'raised';
}) {
  return (
    <section
      className={cn(
        'flex min-h-0 flex-col overflow-hidden rounded-xl border border-ink-700/80',
        tone === 'raised' ? 'bg-ink-900 shadow-panel' : 'bg-ink-900/55',
        className,
      )}
    >
      {(title || actions) && (
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-ink-800/90 px-3.5 py-2.5">
          <div className="min-w-0">
            {title && <div className="truncate text-[13px] font-semibold tracking-tight text-slate-100">{title}</div>}
            {subtitle && <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-500">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
        </header>
      )}
      <div className={cn('min-h-0 flex-1 overflow-auto p-3.5', bodyClassName)}>{children}</div>
    </section>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  dot = false,
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'info' | 'accent';
  dot?: boolean;
  className?: string;
}) {
  const tones = {
    neutral: 'border-ink-600/70 bg-ink-800/70 text-slate-400',
    good: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
    warn: 'border-rose-500/35 bg-rose-500/10 text-rose-300',
    bad: 'border-red-500/40 bg-red-500/10 text-red-300',
    info: 'border-sky-500/35 bg-sky-500/10 text-sky-300',
    accent: 'border-accent-500/35 bg-accent-500/10 text-accent-300',
  } as const;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-4',
        tones[tone],
        className,
      )}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export function Empty({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full min-h-[140px] flex-col items-center justify-center gap-2 px-4 py-8 text-center">
      <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-lg border border-ink-700 bg-ink-800/60">
        <span className="h-2 w-2 rounded-full bg-accent-500/70" />
      </div>
      <p className="text-[13px] font-medium text-slate-300">{title}</p>
      {body && <p className="max-w-sm text-[11px] leading-relaxed text-slate-500">{body}</p>}
      {action && <div className="mt-1.5">{action}</div>}
    </div>
  );
}

export function Notice({
  tone = 'info',
  title,
  children,
  onDismiss,
}: {
  tone?: 'info' | 'warn' | 'bad' | 'good';
  title?: string;
  children: ReactNode;
  onDismiss?: () => void;
}) {
  const tones = {
    info: 'border-sky-500/30 bg-sky-500/[0.07] text-sky-100',
    good: 'border-emerald-500/30 bg-emerald-500/[0.07] text-emerald-100',
    warn: 'border-rose-500/30 bg-rose-500/[0.07] text-rose-100',
    bad: 'border-red-500/35 bg-red-500/[0.07] text-red-100',
  } as const;
  return (
    <div className={cn('relative rounded-lg border px-3 py-2 pr-8 text-[11px] leading-relaxed', tones[tone])}>
      {title && <p className="mb-0.5 font-semibold">{title}</p>}
      {children}
      {onDismiss && (
        <button
          onClick={onDismiss}
          className="absolute right-1.5 top-1.5 rounded p-0.5 opacity-60 transition hover:opacity-100"
          aria-label="Dismiss"
        >
          <X size={12} />
        </button>
      )}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent opacity-70',
        className,
      )}
    />
  );
}

export function KeyValue({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-ink-800/70 py-1.5 text-[11px] last:border-0">
      <span className="shrink-0 text-slate-500">{label}</span>
      <span className="min-w-0 truncate text-right font-medium text-slate-200">{value}</span>
    </div>
  );
}

export function SectionLabel({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-1.5 flex items-center justify-between gap-2">
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">{children}</p>
      {actions}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-medium text-slate-400">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[10px] leading-relaxed text-slate-600">{hint}</span>}
    </label>
  );
}

export const inputClass =
  'focus-ring w-full rounded-lg border border-ink-700 bg-ink-950/70 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 transition hover:border-ink-600';

export function Meter({
  value,
  max = 1,
  tone = 'accent',
  label,
}: {
  value: number;
  max?: number;
  tone?: 'accent' | 'good' | 'warn' | 'bad' | 'info';
  label?: string;
}) {
  const ratio = Math.max(0, Math.min(1, max === 0 ? 0 : value / max));
  const tones = {
    accent: 'bg-accent-500',
    good: 'bg-emerald-500',
    warn: 'bg-rose-500',
    bad: 'bg-red-500',
    info: 'bg-sky-500',
  } as const;
  return (
    <div className="space-y-1">
      {label && (
        <div className="flex items-center justify-between text-[10px] text-slate-500">
          <span>{label}</span>
          <span className="mono text-slate-400">{Math.round(ratio * 100)}%</span>
        </div>
      )}
      <div className="h-1.5 overflow-hidden rounded-full bg-ink-800">
        <div
          className={cn('h-full rounded-full transition-all duration-300', tones[tone])}
          style={{ width: `${Math.max(2, ratio * 100)}%` }}
        />
      </div>
    </div>
  );
}

export function Toolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-wrap items-center gap-1.5', className)}>{children}</div>;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ id: T; label: string; icon?: ReactNode }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="inline-flex items-center gap-0.5 rounded-lg border border-ink-700/80 bg-ink-900/60 p-0.5">
      {options.map((option) => (
        <button
          key={option.id}
          onClick={() => onChange(option.id)}
          className={cn(
            'focus-ring inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[11px] font-medium transition',
            value === option.id ? 'bg-ink-700 text-slate-100 shadow-sm' : 'text-slate-500 hover:text-slate-300',
          )}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}
