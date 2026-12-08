import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocaError } from '../../../src/core/errors';

const execFileAsync = promisify(execFile);

export interface GitAvailability {
  available: boolean;
  version?: string;
  reason?: string;
  /** Absolute path of the resolved binary when it was not found on PATH. */
  path?: string;
  /** Directory to prepend to PATH so `git` also works in the integrated terminal. */
  binDir?: string;
}

export interface GitStatusSummary {
  branch?: string;
  clean: boolean;
  changed: string[];
  raw: string;
}

/**
 * Standard Windows install locations. Git for Windows does not always add itself to PATH, and
 * "install Git, then reopen the app" is a bad first-run experience.
 */
export function gitCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform !== 'win32') return [];
  const localAppData = env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const programW6432 = env.ProgramW6432 ?? programFiles;
  return [
    path.join(programFiles, 'Git', 'cmd', 'git.exe'),
    path.join(programFilesX86, 'Git', 'cmd', 'git.exe'),
    path.join(programW6432, 'Git', 'cmd', 'git.exe'),
    path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'),
    'C:\\Git\\cmd\\git.exe',
  ];
}

/**
 * Git is a soft gate. When the binary is missing we return an explicit GIT_UNAVAILABLE result and
 * never claim a checkpoint was created. The UI must show the warning.
 */
export class GitService {
  private cached?: Promise<GitAvailability>;
  private resolved?: { command: string; binDir?: string };
  private resolvedBinDir?: string;

  get binDir(): string | undefined {
    return this.resolvedBinDir;
  }

  detect(): Promise<GitAvailability> {
    this.cached ??= this.probe();
    return this.cached;
  }

  private async probe(): Promise<GitAvailability> {
    const attempts = ['git', ...gitCandidates().filter((candidate) => fs.existsSync(candidate))];
    let missing = true;
    let lastMessage = 'Git binary is not installed or not on PATH.';
    for (const command of attempts) {
      try {
        const { stdout } = await execFileAsync(command, ['--version'], { timeout: 5000, windowsHide: true });
        const fromPath = command === 'git';
        const binDir = fromPath ? undefined : path.dirname(command);
        this.resolved = { command, ...(binDir ? { binDir } : {}) };
        this.resolvedBinDir = binDir;
        return {
          available: true,
          version: stdout.trim(),
          ...(fromPath ? {} : { path: command, binDir }),
        };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') {
          missing = false;
          lastMessage = (error as Error).message;
        }
      }
    }
    return {
      available: false,
      reason: missing
        ? 'Git is not installed or not on PATH. Install Git for Windows, then refresh; LocaCode also checks the standard install folders.'
        : lastMessage,
    };
  }

  private async command(): Promise<string> {
    await this.detect();
    return this.resolved?.command ?? 'git';
  }

  private async requireGit(): Promise<void> {
    const status = await this.detect();
    if (!status.available) {
      throw new LocaError('GIT_UNAVAILABLE', status.reason ?? 'Git is unavailable.');
    }
  }

  async isRepo(cwd: string): Promise<boolean> {
    const status = await this.detect();
    if (!status.available) return false;
    try {
      const { stdout } = await execFileAsync(await this.command(), ['rev-parse', '--is-inside-work-tree'], {
        cwd,
        timeout: 5000,
        windowsHide: true,
      });
      return stdout.trim() === 'true';
    } catch {
      return false;
    }
  }

  async status(cwd: string): Promise<GitStatusSummary> {
    await this.requireGit();
    if (!(await this.isRepo(cwd))) {
      throw new LocaError('GIT_UNAVAILABLE', 'The opened folder is not a Git repository.');
    }
    const { stdout } = await execFileAsync(await this.command(), ['status', '--porcelain=v1', '--branch'], {
      cwd,
      timeout: 10000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    const lines = stdout.split(/\r?\n/).filter(Boolean);
    const branchLine = lines.find((line) => line.startsWith('## '));
    const branch = branchLine?.replace(/^##\s+/, '').split('...')[0]?.trim();
    const changed = lines.filter((line) => !line.startsWith('## ')).map((line) => line.slice(3));
    return {
      ...(branch ? { branch } : {}),
      clean: changed.length === 0,
      changed,
      raw: stdout,
    };
  }

  async checkpoint(cwd: string, message: string): Promise<{ ok: true; commit: string }> {
    await this.requireGit();
    if (!(await this.isRepo(cwd))) {
      throw new LocaError('GIT_UNAVAILABLE', 'The opened folder is not a Git repository; no checkpoint was created.');
    }
    if (!message.trim()) throw new LocaError('VALIDATION', 'Checkpoint message is required.');
    const git = await this.command();
    await execFileAsync(git, ['add', '-A'], { cwd, timeout: 30000, windowsHide: true });
    const { stdout } = await execFileAsync(git, ['commit', '-m', message], { cwd, timeout: 30000, windowsHide: true });
    const { stdout: head } = await execFileAsync(git, ['rev-parse', 'HEAD'], { cwd, timeout: 5000, windowsHide: true });
    return { ok: true, commit: head.trim() || stdout.trim() };
  }
}
