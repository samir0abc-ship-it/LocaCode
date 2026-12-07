import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { LocaError } from '../../../src/core/errors';

const execFileAsync = promisify(execFile);

export interface GitAvailability {
  available: boolean;
  version?: string;
  reason?: string;
}

export interface GitStatusSummary {
  branch?: string;
  clean: boolean;
  changed: string[];
  raw: string;
}

/**
 * Git is a soft gate. When the binary is missing we return an explicit GIT_UNAVAILABLE result and
 * never claim a checkpoint was created. The UI must show the warning.
 */
export class GitService {
  private cached?: Promise<GitAvailability>;

  detect(): Promise<GitAvailability> {
    this.cached ??= this.probe();
    return this.cached;
  }

  private async probe(): Promise<GitAvailability> {
    try {
      const { stdout } = await execFileAsync('git', ['--version'], { timeout: 5000, windowsHide: true });
      return { available: true, version: stdout.trim() };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return {
        available: false,
        reason: code === 'ENOENT' ? 'Git binary is not installed or not on PATH.' : (error as Error).message,
      };
    }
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
      const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, timeout: 5000, windowsHide: true });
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
    const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1', '--branch'], {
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
    await execFileAsync('git', ['add', '-A'], { cwd, timeout: 30000, windowsHide: true });
    const { stdout } = await execFileAsync('git', ['commit', '-m', message], { cwd, timeout: 30000, windowsHide: true });
    const { stdout: head } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd, timeout: 5000, windowsHide: true });
    return { ok: true, commit: head.trim() || stdout.trim() };
  }
}
