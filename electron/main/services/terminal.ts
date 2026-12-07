import { spawn } from 'node:child_process';
import type { CommandExecutor, CommandResult } from '../../../src/core/verification/gates';
import { redactSecrets } from '../../../src/core/util';
import { LocaError } from '../../../src/core/errors';

const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;

export interface TerminalRunOptions {
  cwd: string;
  timeoutMs: number;
  onData?: (chunk: string) => void;
  env?: Record<string, string>;
}

/**
 * Approval-gated command runner. This service never approves anything itself: every call must be
 * preceded by PermissionManager.requestCommand / assertApproved in the caller. Output is redacted
 * before it reaches the UI or logs.
 */
export class TerminalService implements CommandExecutor {
  async run(command: string, options: TerminalRunOptions): Promise<CommandResult> {
    const trimmed = command.trim();
    if (!trimmed) throw new LocaError('VALIDATION', 'Command is empty.');
    const started = Date.now();
    return new Promise<CommandResult>((resolve) => {
      const child = spawn(trimmed, {
        cwd: options.cwd,
        shell: true,
        windowsHide: true,
        env: { ...process.env, ...options.env, NO_COLOR: '1', CI: '1' },
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;

      const append = (current: string, chunk: Buffer): string => {
        const next = current + chunk.toString('utf8');
        return next.length > MAX_CAPTURE_BYTES ? `${next.slice(0, MAX_CAPTURE_BYTES)}\n…[output truncated]` : next;
      };

      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          command: trimmed,
          exitCode,
          stdout: redactSecrets(stdout),
          stderr: redactSecrets(stderr),
          durationMs: Date.now() - started,
          timedOut,
        });
      };

      const timer = setTimeout(() => {
        timedOut = true;
        stderr += `\nCommand exceeded ${options.timeoutMs}ms and was stopped.`;
        killTree(child.pid);
        setTimeout(() => finish(124), 500);
      }, Math.max(1000, options.timeoutMs));

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = append(stdout, chunk);
        options.onData?.(redactSecrets(chunk.toString('utf8')));
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = append(stderr, chunk);
        options.onData?.(redactSecrets(chunk.toString('utf8')));
      });
      child.on('error', (error) => {
        stderr += `\n${error.message}`;
        finish(127);
      });
      child.on('close', (code) => finish(code ?? 1));
    });
  }
}

function killTree(pid?: number): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}
