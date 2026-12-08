/**
 * Single source of truth for the Claude-Code-style shell.
 *
 * The UI is organised around four anchors (sidebar, Work, Models, right rail) plus a Settings
 * control center. This module is pure data with no React import so unit tests can assert:
 *   - every old screen and control still has a home (no orphaned functionality),
 *   - every feature is reachable within two actions from the default screen,
 *   - the navigation inventory is exactly what the spec allows.
 */

export type RailTab = 'browser' | 'terminal' | 'files' | 'changes' | 'tasks' | 'context';

export type SettingsTab =
  | 'general'
  | 'permissions'
  | 'engine'
  | 'models'
  | 'skills'
  | 'connectors'
  | 'secrets'
  | 'hardware'
  | 'context'
  | 'system';

export interface RailTabSpec {
  id: RailTab;
  label: string;
  shortcut: string;
}

/** Anchor D: the rail always shows exactly these six icons, top to bottom. */
export const RAIL_TABS: RailTabSpec[] = [
  { id: 'browser', label: 'Browser', shortcut: '⌘⇧B' },
  { id: 'terminal', label: 'Terminal', shortcut: '⌘⇧T' },
  { id: 'files', label: 'Files', shortcut: '⌘⇧E' },
  { id: 'changes', label: 'Changes', shortcut: '⌘⇧G' },
  { id: 'tasks', label: 'Tasks', shortcut: '⌘⇧K' },
  { id: 'context', label: 'Context', shortcut: '⌘⇧C' },
];

export interface SettingsTabSpec {
  id: SettingsTab;
  label: string;
}

/** Settings is the control center: every management surface appears here as well. */
export const SETTINGS_TABS: SettingsTabSpec[] = [
  { id: 'general', label: 'General' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'engine', label: 'Engine' },
  { id: 'models', label: 'Models & Downloads' },
  { id: 'skills', label: 'Skills' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'secrets', label: 'Secrets' },
  { id: 'hardware', label: 'Hardware' },
  { id: 'context', label: 'Context & Memory' },
  { id: 'system', label: 'System & About' },
];

/** Top bar: session title + sidebar toggle, palette hint, settings gear. Nothing else. */
export const TOP_BAR_CONTROLS = ['sidebar.toggle', 'palette.hint', 'settings.open'] as const;

export const SIDEBAR_ACTIONS = ['project.open', 'session.new', 'session.search', 'sidebar.models', 'sidebar.approvals'] as const;

export const SHORTCUTS = [
  { keys: '⌘1', action: 'Work' },
  { keys: '⌘2', action: 'Models' },
  { keys: '⌘J', action: 'Toggle the last-opened rail panel' },
  { keys: '⌘K', action: 'Command palette' },
  { keys: '⌘,', action: 'Settings' },
] as const;

/** Claude-Code-style fixed vocabulary. */
export const VOCABULARY = ['Work', 'Models', 'Panels', 'Projects'] as const;

export interface OldScreen {
  id: string;
  label: string;
  home: string;
}

/** REMAP TABLE — SCREENS. Every old screen keeps a home. */
export const OLD_SCREENS: OldScreen[] = [
  { id: 'chat', label: 'Chat', home: 'Work (⌘1)' },
  { id: 'tasks', label: 'Tasks', home: 'Rail → Tasks' },
  { id: 'project', label: 'Project', home: 'Rail → Files' },
  { id: 'terminal', label: 'Terminal', home: 'Rail → Terminal' },
  { id: 'browser', label: 'Browser', home: 'Rail → Browser' },
  { id: 'models', label: 'Models', home: 'Models view (⌘2)' },
  { id: 'downloads', label: 'Downloads', home: 'Models queue + Settings → Models & Downloads' },
  { id: 'hardware', label: 'Hardware', home: 'Settings → Hardware' },
  { id: 'context', label: 'Context', home: 'Composer meter + Rail → Context + Settings → Context & Memory' },
  { id: 'skills', label: 'Skills', home: 'Settings → Skills + conversation' },
  { id: 'approvals', label: 'Approvals', home: 'Inline banners + Rail → Changes + Settings → Permissions' },
  { id: 'settings', label: 'Settings', home: 'Settings modal (⌘,)' },
];

export interface OldControl {
  id: string;
  screen: string;
  label: string;
  home: string;
  /** `data-locator` value rendered by the component that owns this control. */
  locator: string;
}

/**
 * REMAP TABLE — CONTROLS. `locator` must appear in a rendered component; the coverage test
 * greps the source for it, so a control cannot silently disappear.
 */
export const OLD_CONTROLS: OldControl[] = [
  // Shell
  { id: 'nav.rail', screen: 'Shell', label: '12 nav buttons', home: 'Relocated: sidebar + rail + Models + Settings', locator: 'shell.sidebar' },
  { id: 'shell.commandBox', screen: 'Shell', label: 'Command… box', home: 'Palette (⌘K)', locator: 'palette.open' },
  { id: 'shell.openProject', screen: 'Shell', label: 'Open project folder', home: 'Sidebar switcher + palette', locator: 'project.open' },
  { id: 'shell.refresh', screen: 'Shell', label: 'Refresh state', home: 'Palette + auto-refresh', locator: 'palette.refresh' },
  { id: 'shell.theme', screen: 'Shell', label: 'Theme toggle', home: 'Palette + Settings → General', locator: 'settings.general.theme' },
  { id: 'shell.errorDismiss', screen: 'Shell', label: 'Error-bar dismiss', home: 'Inline dismiss ✕', locator: 'notice.dismiss' },
  { id: 'shell.footerApprovals', screen: 'Shell', label: 'Footer approvals', home: 'Sidebar badge', locator: 'sidebar.approvals' },

  // Chat / Work
  { id: 'chat.approve', screen: 'Chat', label: 'Approve & continue / Reject', home: 'Inline banner', locator: 'work.approval.approve' },
  { id: 'chat.send', screen: 'Chat', label: 'Send', home: 'Composer', locator: 'composer.send' },
  { id: 'chat.attachmentRemove', screen: 'Chat', label: 'Attachment ✕', home: 'Attachment chip', locator: 'composer.attachment.remove' },

  // Tasks
  { id: 'tasks.refresh', screen: 'Tasks', label: 'Refresh', home: 'Rail tab header icon', locator: 'tasks.refresh' },
  { id: 'tasks.new', screen: 'Tasks', label: 'New task / Create / Cancel', home: 'Rail tab form', locator: 'tasks.new' },
  { id: 'tasks.gates', screen: 'Tasks', label: 'Run gates', home: 'Drawer Actions menu', locator: 'tasks.actions.gates' },
  { id: 'tasks.ledger', screen: 'Tasks', label: 'Write ledger', home: 'Drawer Actions menu', locator: 'tasks.actions.ledger' },
  { id: 'tasks.delete', screen: 'Tasks', label: 'Delete', home: 'Drawer Actions menu (confirm)', locator: 'tasks.actions.delete' },
  { id: 'tasks.events', screen: 'Tasks', label: '16 event buttons', home: 'Advance state menu', locator: 'tasks.advance.menu' },
  { id: 'tasks.statuses', screen: 'Tasks', label: '8 status buttons', home: 'Status dropdown', locator: 'tasks.status.select' },
  { id: 'tasks.approvals', screen: 'Tasks', label: 'Approval notices', home: 'Inline in drawer', locator: 'tasks.notice.approve' },

  // Project / Files
  { id: 'project.refresh', screen: 'Project', label: 'Refresh tree', home: 'Files header icon', locator: 'files.refresh' },
  { id: 'project.index', screen: 'Project', label: 'Index', home: 'Files footer + Reindex + palette', locator: 'files.footer.reindex' },
  { id: 'project.stateCreate', screen: 'Project', label: 'Create (ProjectState)', home: 'State toolbar', locator: 'files.state.create' },
  { id: 'project.stateSave', screen: 'Project', label: 'Save / Review & save (ProjectState)', home: 'State toolbar', locator: 'files.state.save' },
  { id: 'project.reviewSave', screen: 'Project', label: 'Review & save (editor)', home: 'Editor toolbar', locator: 'files.editor.reviewSave' },
  { id: 'project.approveWrite', screen: 'Project', label: 'Approve & write / Reject / ✕', home: 'Inline diff banner + Changes queue', locator: 'files.approval.approve' },
  { id: 'project.tabs', screen: 'Project', label: 'Editor / ProjectState / Index segmented tabs', home: 'Tree entries + footer', locator: 'files.state.open' },
  { id: 'project.tree', screen: 'Project', label: 'Tree buttons', home: 'Keep in Files', locator: 'files.tree' },

  // Terminal
  { id: 'terminal.clear', screen: 'Terminal', label: 'Clear output', home: 'Rail tab header icon', locator: 'terminal.clear' },
  { id: 'terminal.approval', screen: 'Terminal', label: 'Request / Approve & run / Check approval & run / Dismiss', home: 'Inline banner', locator: 'terminal.approval.approve' },
  { id: 'terminal.history', screen: 'Terminal', label: 'History chips', home: 'Keep', locator: 'terminal.history' },

  // Browser
  { id: 'browser.toolbar', screen: 'Browser', label: 'All toolbar buttons', home: 'Keep inside Browser tab', locator: 'browser.toolbar' },

  // Models
  { id: 'models.quick', screen: 'Models', label: 'Quick commands', home: 'Palette + inline results', locator: 'models.console.quick' },
  { id: 'models.approval', screen: 'Models', label: 'Run / Approve & retry / Dismiss', home: 'Inline notice', locator: 'models.console.approve' },
  { id: 'models.refresh', screen: 'Models', label: 'Refresh catalog', home: 'Header icon', locator: 'models.catalog.refresh' },

  // Downloads
  { id: 'downloads.cancel', screen: 'Downloads', label: 'Cancel ✕', home: 'Queue rows + Settings history rows', locator: 'downloads.cancel' },

  // Hardware
  { id: 'hardware.rescan', screen: 'Hardware', label: 'Rescan / Apply', home: 'Settings → Hardware', locator: 'settings.hardware.rescan' },

  // Context
  { id: 'context.none', screen: 'Context', label: 'No controls (read-only)', home: 'Read-only Context tab; palette Compact now', locator: 'context.readonly' },

  // Skills
  { id: 'skills.installUrl', screen: 'Skills', label: 'Install (URL)', home: 'Settings → Skills header', locator: 'settings.skills.install' },
  { id: 'skills.installFolder', screen: 'Skills', label: 'Install from folder', home: 'Settings → Skills header', locator: 'settings.skills.installFolder' },
  { id: 'skills.approveInstall', screen: 'Skills', label: 'Approve & install / Cancel', home: 'Inline notice', locator: 'settings.skills.approveInstall' },
  { id: 'skills.approveRemove', screen: 'Skills', label: 'Approve & remove / Cancel', home: 'Inline notice', locator: 'settings.skills.approveRemove' },
  { id: 'skills.toggle', screen: 'Skills', label: 'Enable / Disable', home: 'Row toggle', locator: 'settings.skills.toggle' },
  { id: 'skills.view', screen: 'Skills', label: 'View / Remove', home: 'Row menu', locator: 'settings.skills.view' },

  // Approvals
  { id: 'approvals.refresh', screen: 'Approvals', label: 'Refresh', home: 'Auto-refresh (icon removed)', locator: 'changes.autorefresh' },
  { id: 'approvals.decide', screen: 'Approvals', label: 'Approve / Reject', home: 'Inline + queue rows', locator: 'changes.approve' },

  // Settings
  { id: 'settings.engine', screen: 'Settings', label: 'Engine controls', home: 'Settings → Engine', locator: 'settings.engine.start' },
  { id: 'settings.secrets', screen: 'Settings', label: 'Secrets Save / Remove', home: 'Settings → Secrets', locator: 'settings.secrets.save' },
  { id: 'settings.updates', screen: 'Settings', label: 'Check manually / Export diagnostics', home: 'Settings → System & About', locator: 'settings.system.export' },
  { id: 'settings.tabs', screen: 'Settings', label: 'Segmented tabs', home: 'Settings nav tabs', locator: 'settings.nav' },
];

/** Every new locator this shell renders, grouped by home, so the inventory test can assert it. */
export const REQUIRED_LOCATORS: string[] = Array.from(new Set(OLD_CONTROLS.map((control) => control.locator)));

export interface Feature {
  id: string;
  label: string;
  /** Number of actions (click, shortcut or command) from the default Work screen. */
  actions: number;
  via: string;
}

/** Reachability map: nothing may exceed two actions from the default screen. */
export const FEATURES: Feature[] = [
  { id: 'work', label: 'Work transcript and composer', actions: 0, via: 'Default screen' },
  { id: 'models', label: 'Models view', actions: 1, via: '⌘2 / sidebar Models / composer selector' },
  { id: 'browser', label: 'Browser panel', actions: 1, via: 'Rail → Browser' },
  { id: 'terminal', label: 'Terminal panel', actions: 1, via: 'Rail → Terminal' },
  { id: 'files', label: 'Files panel', actions: 1, via: 'Rail → Files' },
  { id: 'changes', label: 'Changes queue', actions: 1, via: 'Rail → Changes / sidebar badge' },
  { id: 'tasks', label: 'Tasks panel', actions: 1, via: 'Rail → Tasks' },
  { id: 'context', label: 'Context panel', actions: 1, via: 'Rail → Context' },
  { id: 'palette', label: 'Command palette', actions: 1, via: '⌘K' },
  { id: 'settings', label: 'Settings', actions: 1, via: '⌘, / gear' },
  { id: 'settings.permissions', label: 'Permissions and approval history', actions: 2, via: '⌘, then Permissions' },
  { id: 'settings.engine', label: 'Engine controls', actions: 2, via: '⌘, then Engine' },
  { id: 'settings.models', label: 'Model storage and download history', actions: 2, via: '⌘, then Models & Downloads' },
  { id: 'settings.skills', label: 'Skills management', actions: 2, via: '⌘, then Skills' },
  { id: 'settings.connectors', label: 'Connectors (MCP)', actions: 2, via: '⌘, then Connectors' },
  { id: 'settings.secrets', label: 'Secrets', actions: 2, via: '⌘, then Secrets' },
  { id: 'settings.hardware', label: 'Hardware and simulations', actions: 2, via: '⌘, then Hardware' },
  { id: 'settings.context', label: 'Context and memory policy', actions: 2, via: '⌘, then Context & Memory' },
  { id: 'settings.system', label: 'Updates, diagnostics, about', actions: 2, via: '⌘, then System & About' },
  { id: 'skill.chat', label: 'Skills via conversation', actions: 1, via: '/skill …' },
  { id: 'mcp.chat', label: 'Connectors via conversation', actions: 1, via: '/mcp …' },
  { id: 'project.open', label: 'Open a project', actions: 1, via: 'Sidebar switcher / palette' },
  { id: 'session.new', label: 'New session', actions: 1, via: 'Sidebar New session' },
  { id: 'compact', label: 'Compact now', actions: 1, via: 'Palette / Context tab' },
];

/** Returns a `data-locator` attribute so coverage tests can grep for a rendered control. */
export function locator(id: string): { 'data-locator': string } {
  return { 'data-locator': id };
}

export function railTab(id: RailTab): RailTabSpec {
  const spec = RAIL_TABS.find((tab) => tab.id === id);
  if (!spec) throw new Error(`Unknown rail tab: ${id}`);
  return spec;
}

export function actionsToFeature(id: string): number | null {
  const feature = FEATURES.find((item) => item.id === id);
  return feature ? feature.actions : null;
}
