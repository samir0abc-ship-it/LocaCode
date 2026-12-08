import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { gitCandidates } from '../electron/main/services/git';
import { TerminalService } from '../electron/main/services/terminal';

describe('git discovery', () => {
  it('checks the standard Git for Windows folders without touching PATH', () => {
    const candidates = gitCandidates('win32', {
      ProgramFiles: 'C:\\PF',
      'ProgramFiles(x86)': 'C:\\PF86',
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    });
    expect(candidates).toContain(path.join('C:\\PF', 'Git', 'cmd', 'git.exe'));
    expect(candidates).toContain(path.join('C:\\PF86', 'Git', 'cmd', 'git.exe'));
    expect(candidates).toContain(path.join('C:\\Users\\dev\\AppData\\Local', 'Programs', 'Git', 'cmd', 'git.exe'));
    expect(candidates).toContain('C:\\Git\\cmd\\git.exe');
  });

  it('does not guess Windows paths on other platforms', () => {
    expect(gitCandidates('darwin', {})).toEqual([]);
    expect(gitCandidates('linux', {})).toEqual([]);
  });
});

describe('terminal PATH injection', () => {
  it('prepends a discovered binary folder for child shells, keeping the rest of PATH', async () => {
    const extra = path.join(os.tmpdir(), 'locacode-fake-git');
    const terminal = new TerminalService(() => extra);
    const result = await terminal.run('node -p "process.env.PATH"', { cwd: os.tmpdir(), timeoutMs: 30_000 });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim().startsWith(extra)).toBe(true);
    expect(result.stdout.length).toBeGreaterThan(extra.length + 4);
  });

  it('leaves the environment alone when no folder was discovered', async () => {
    const terminal = new TerminalService(() => undefined);
    const result = await terminal.run('node -p "process.env.PATH"', { cwd: os.tmpdir(), timeoutMs: 30_000 });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim().length).toBeGreaterThan(0);
  });
});
