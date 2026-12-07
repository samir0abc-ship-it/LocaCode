import { describe, expect, it } from 'vitest';
import { ToolRegistry, workspaceToolDefinitions } from '../src/core/tools/registry';
import { assertNoSecrets, isBlocking, scanSecrets, scrubForDisplay, summarizeFindings } from '../src/core/security/secrets';
import { isLocaError } from '../src/core/errors';

describe('tool registry', () => {
  it('validates JSON schema arguments and rejects unknown tools', async () => {
    const registry = new ToolRegistry({ clock: () => '2026-12-07T00:00:00.000Z' });
    registry.register({
      name: 'echo',
      description: 'Echo a message',
      permission: 'read',
      schema: {
        type: 'object',
        properties: { message: { type: 'string', minLength: 1 } },
        required: ['message'],
        additionalProperties: false,
      },
      handler: async (args) => ({ output: String(args.message) }),
    });

    const ok = await registry.run('echo', { message: 'hi' });
    expect(ok.ok).toBe(true);
    expect(ok.output).toBe('hi');

    const invalid = await registry.run('echo', { message: '' });
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toMatch(/Invalid arguments/);

    const unknown = await registry.run('nope', {});
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toMatch(/Unknown tool/);
  });

  it('runs the permission gate and records a redacted audit trail', async () => {
    const registry = new ToolRegistry();
    const denied: string[] = [];
    const gated = new ToolRegistry({
      gate: (permission) => {
        denied.push(permission);
        if (permission === 'write') throw new Error('write needs approval');
      },
    });
    const tool = {
      name: 'set_value',
      description: 'Set a value',
      permission: 'write' as const,
      schema: { type: 'object', properties: { token: { type: 'string' } }, additionalProperties: false },
      handler: async () => ({ output: 'done' }),
    };
    gated.register(tool);
    const result = await gated.run('set_value', { token: 'sk-super-secret-value-1234567890' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/approval/);
    expect(denied).toEqual(['write']);

    registry.register({ ...tool, permission: 'read' });
    await registry.run('set_value', { token: 'sk-super-secret-value-1234567890' });
    const entry = registry.auditLog()[0]!;
    expect(entry.tool).toBe('set_value');
    expect(entry.ok).toBe(true);
    expect(entry.argsPreview).not.toContain('sk-super-secret-value-1234567890');
  });

  it('stops a tool that exceeds its timeout', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'hang',
      description: 'Never resolves',
      permission: 'read',
      timeoutMs: 250,
      schema: { type: 'object', properties: {}, additionalProperties: false },
      handler: () => new Promise(() => undefined),
    });
    const started = Date.now();
    const result = await registry.run('hang', {});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/exceeded/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('registers workspace tools with bounded schemas', async () => {
    const registry = new ToolRegistry();
    registry.registerMany(
      workspaceToolDefinitions({
        readText: async (path) => `content of ${path}`,
        listFiles: async () => [{ path: 'src/index.ts', type: 'file' }],
        searchText: async () => [{ path: 'src/index.ts', line: 3, text: 'needle' }],
        writeText: async (path) => ({ path, bytes: 1 }),
        runCommand: async () => ({ exitCode: 0, stdout: 'ok', stderr: '', durationMs: 1, timedOut: false }),
      }),
    );
    expect(registry.list().map((tool) => tool.name)).toEqual([
      'list_files',
      'read_file',
      'run_command',
      'search_text',
      'write_file',
    ]);
    const read = await registry.run('read_file', { path: 'README.md' });
    expect(read.output).toBe('content of README.md');
    const search = await registry.run('search_text', { query: 'needle' });
    expect(search.output).toContain('src/index.ts:3');
    const traversal = await registry.run('read_file', { path: '' });
    expect(traversal.ok).toBe(false);
  });
});

describe('secret scanner', () => {
  const sample = [
    'const config = {',
    "  apiKey: 'sk-abcdefghijklmnopqrstuvwxyz012345',",
    "  aws: 'AKIAIOSFODNN7EXAMPLE',",
    '};',
    'const url = "postgres://user:supersecret@db.local:5432/app";',
  ].join('\n');

  it('finds credentials with line numbers and masks the value', () => {
    const findings = scanSecrets(sample);
    expect(findings.length).toBeGreaterThanOrEqual(3);
    expect(findings.every((finding) => finding.line >= 1)).toBe(true);
    expect(findings.some((finding) => finding.rule === 'openai-key')).toBe(true);
    expect(findings.some((finding) => finding.rule === 'aws-access-key')).toBe(true);
    expect(findings.some((finding) => finding.rule === 'connection-string')).toBe(true);
    expect(findings.every((finding) => !finding.preview.includes('abcdefghijklmnopqrstuvwxyz012345'))).toBe(true);
    expect(findings.filter(isBlocking).length).toBeGreaterThan(0);
  });

  it('blocks a write without echoing the secret', () => {
    try {
      assertNoSecrets(`+ token = 'ghp_${'a'.repeat(36)}'`, 'write file');
      throw new Error('should have thrown');
    } catch (error) {
      expect(isLocaError(error)).toBe(true);
      if (isLocaError(error)) {
        expect(error.code).toBe('SECRET_DETECTED');
        expect(error.message).toContain('Refusing to write file');
        expect(error.message).not.toContain('a'.repeat(36));
      }
    }
  });

  it('only reports added diff lines when asked and summarizes safely', () => {
    const diff = [
      '--- a/.env',
      '+++ b/.env',
      '-OLD_TOKEN=ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      '+NEW_TOKEN=ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    ].join('\n');
    const findings = scanSecrets(diff, { includeContextLines: true });
    expect(findings.length).toBeGreaterThanOrEqual(1);
    expect(findings.every((finding) => finding.line === 4)).toBe(true);
    expect(summarizeFindings(findings)).toMatch(/finding/);
    expect(scrubForDisplay('sk-abcdefghijklmnopqrstuvwxyz012345').text).not.toContain('abcdefghijklmnop');
  });
});
