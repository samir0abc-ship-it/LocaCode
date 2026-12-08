import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FEATURES,
  OLD_CONTROLS,
  OLD_SCREENS,
  RAIL_TABS,
  SETTINGS_TABS,
  SHORTCUTS,
  SIDEBAR_ACTIONS,
  TOP_BAR_CONTROLS,
  VOCABULARY,
  actionsToFeature,
} from '../src/ui/navigation';

const SRC = path.resolve(__dirname, '../src');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(tsx|ts)$/.test(entry.name) ? [full] : [];
  });
}

const SOURCE = walk(SRC)
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');

function isRendered(locator: string): boolean {
  return (
    SOURCE.includes(`data-locator="${locator}"`) ||
    SOURCE.includes(`locator('${locator}')`) ||
    // Palette commands carry their locator as a field; the palette renders it as data-locator.
    SOURCE.includes(`locator: '${locator}'`)
  );
}

describe('UI remap coverage', () => {
  it('keeps a home for every old screen', () => {
    expect(OLD_SCREENS).toHaveLength(12);
    for (const screen of OLD_SCREENS) {
      expect(screen.home.trim().length, screen.id).toBeGreaterThan(0);
    }
    expect(new Set(OLD_SCREENS.map((screen) => screen.id)).size).toBe(OLD_SCREENS.length);
  });

  it('renders a locator for every old control (zero orphans)', () => {
    const missing = OLD_CONTROLS.filter((control) => !isRendered(control.locator));
    expect(missing.map((control) => `${control.id} → ${control.locator}`)).toEqual([]);
  });

  it('has no duplicate control ids and every control names a screen', () => {
    const ids = OLD_CONTROLS.map((control) => control.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const control of OLD_CONTROLS) {
      expect(control.home.trim().length, control.id).toBeGreaterThan(0);
    }
  });

  it('exposes exactly six rail tabs in a stable order', () => {
    expect(RAIL_TABS.map((tab) => tab.id)).toEqual(['browser', 'terminal', 'files', 'changes', 'tasks', 'context']);
    const shortcuts = RAIL_TABS.map((tab) => tab.shortcut);
    expect(new Set(shortcuts).size).toBe(shortcuts.length);
    // The rail renders one templated locator per tab id.
    expect(SOURCE).toContain('rail.${tab.id}');
    for (const tab of RAIL_TABS) {
      expect(isRendered(`rail.panel.${tab.id}`) || SOURCE.includes('rail.panel.${active}'), tab.id).toBe(true);
    }
  });

  it('exposes all ten settings tabs and renders each one', () => {
    expect(SETTINGS_TABS).toHaveLength(10);
    expect(SETTINGS_TABS.map((tab) => tab.id)).toEqual([
      'general',
      'permissions',
      'engine',
      'models',
      'skills',
      'connectors',
      'secrets',
      'hardware',
      'context',
      'system',
    ]);
    // Settings renders one templated locator per tab id.
    expect(SOURCE).toContain('settings.tab.${item.id}');
    expect(SETTINGS_TABS.every((tab) => tab.label.trim().length > 0)).toBe(true);
  });

  it('keeps the top bar to three controls and the sidebar to its anchors', () => {
    expect(TOP_BAR_CONTROLS).toHaveLength(3);
    for (const control of TOP_BAR_CONTROLS) {
      expect(isRendered(control), control).toBe(true);
    }
    for (const action of SIDEBAR_ACTIONS) {
      expect(isRendered(action), action).toBe(true);
    }
    expect(VOCABULARY).toEqual(['Work', 'Models', 'Panels', 'Projects']);
  });

  it('keeps every feature within two actions of the default screen', () => {
    for (const feature of FEATURES) {
      expect(feature.actions, feature.id).toBeLessThanOrEqual(2);
      expect(feature.via.trim().length, feature.id).toBeGreaterThan(0);
    }
    expect(actionsToFeature('models')).toBe(1);
    expect(actionsToFeature('settings.skills')).toBe(2);
    expect(actionsToFeature('does-not-exist')).toBeNull();
  });

  it('binds the documented shortcuts', () => {
    const keys = SHORTCUTS.map((shortcut) => shortcut.keys);
    for (const required of ['⌘1', '⌘2', '⌘J', '⌘K', '⌘,']) {
      expect(keys).toContain(required);
    }
  });

  it('moves task transitions and statuses into menus, not button grids', () => {
    const tasks = readFileSync(path.join(SRC, 'ui/panels/TaskBoardPanel.tsx'), 'utf8');
    expect(tasks).toContain('tasks.advance.menu');
    expect(tasks).toContain('tasks.status.select');
    expect(tasks).toContain('tasks.actions.menu');
    expect(/EVENTS\.map\(\(event\)\s*=>\s*\(\s*<Button/.test(tasks)).toBe(false);
    expect(/as TaskStatus\[\]\)\.map\(\(status\)\s*=>\s*\(\s*<button/.test(tasks)).toBe(false);
  });

  it('keeps Models to two category cards plus queue and advanced', () => {
    const models = readFileSync(path.join(SRC, 'ui/panels/ModelsPanel.tsx'), 'utf8');
    expect(models).toContain('models.card.${card.id}');
    expect(models).toContain("locator('downloads.cancel')");
    expect(models).toContain('models.advanced.toggle');
  });

  it('shows coach marks once and lists every shortcut in the palette', () => {
    const coach = readFileSync(path.join(SRC, 'ui/shell/CoachMarks.tsx'), 'utf8');
    expect(coach).toContain('locacode-coach-marks-v2');
    expect(coach).toContain('Everything else lives in Settings');
    const app = readFileSync(path.join(SRC, 'App.tsx'), 'utf8');
    expect(app).toContain("id: 'action:compact'");
    expect(app).toContain('settings:${tab}');
    expect(app).toContain("key === '1'");
    expect(app).toContain("key === '2'");
    expect(app).toContain("toLowerCase() === 'j'");
  });
});
