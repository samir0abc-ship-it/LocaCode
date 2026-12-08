import { Command, Menu, Settings as SettingsIcon } from 'lucide-react';
import { IconButton } from '../components';
import { locator } from '../navigation';

/**
 * Top bar: session title + sidebar toggle, palette hint, settings gear. Nothing else lives here;
 * the spec keeps navigation in the sidebar and the rail.
 */
export default function TopBar({
  title,
  subtitle,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenPalette,
  onOpenSettings,
}: {
  title: string;
  subtitle?: string;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-ink-800 px-3">
      <IconButton label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'} onClick={onToggleSidebar} {...locator('sidebar.toggle')}>
        <Menu size={15} />
      </IconButton>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium leading-tight text-slate-100">{title}</p>
        {subtitle && <p className="truncate text-[9.5px] leading-tight text-slate-600">{subtitle}</p>}
      </div>
      <button
        onClick={onOpenPalette}
        className="focus-ring hidden items-center gap-1.5 rounded-md border border-ink-800 px-2 py-1 text-[10px] text-slate-500 transition hover:border-ink-700 hover:text-slate-300 sm:flex"
        title="Open the command palette"
        {...locator('palette.hint')}
      >
        <Command size={10} /> ⌘K
      </button>
      <IconButton label="Settings (⌘,)" onClick={onOpenSettings} {...locator('settings.open')}>
        <SettingsIcon size={15} />
      </IconButton>
    </header>
  );
}
