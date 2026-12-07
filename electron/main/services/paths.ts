import path from 'node:path';
import os from 'node:os';

/**
 * All LocaCode state lives under one app-data root. Nothing is written outside it (or the user's
 * explicitly opened project folder). Tests pass a temporary root.
 */
export interface AppPaths {
  root: string;
  models: string;
  artifacts: string;
  logs: string;
  settingsFile: string;
  catalogFile: string;
  sessions: string;
  projects: string;
  skills: string;
  terminalLogs: string;
  memory: string;
  secretsFile: string;
  projectStates: string;
  runtime: string;
}

export function resolveAppPaths(root: string): AppPaths {
  const base = path.resolve(root);
  return {
    root: base,
    models: path.join(base, 'models'),
    artifacts: path.join(base, 'artifacts'),
    logs: path.join(base, 'logs'),
    settingsFile: path.join(base, 'settings.json'),
    catalogFile: path.join(base, 'catalog.json'),
    sessions: path.join(base, 'sessions'),
    projects: path.join(base, 'projects'),
    skills: path.join(base, 'skills'),
    terminalLogs: path.join(base, 'logs', 'terminal'),
    memory: path.join(base, 'memory'),
    secretsFile: path.join(base, 'secrets.bin'),
    projectStates: path.join(base, 'projects'),
    runtime: path.join(base, 'runtime'),
  };
}

export function defaultDataRoot(): string {
  if (process.env.LOCACODE_DATA_DIR) return path.resolve(process.env.LOCACODE_DATA_DIR);
  if (process.env.APPDATA) return path.join(process.env.APPDATA, 'LocaCode');
  return path.join(os.homedir(), '.locacode');
}
