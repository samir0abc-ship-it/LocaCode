import { describe, expect, it } from 'vitest';
import { ToolRegistry, workspaceToolDefinitions } from '../src/core/tools/registry';

function registry() {
  const writes: string[] = [];
  const tools = new ToolRegistry({
    gate: (permission, tool, context) => {
      if (permission === 'read') return;
      if (!context.approvalId) throw new Error(`Approval required for ${tool.name}`);
    },
  });
  tools.registerMany(
    workspaceToolDefinitions({
      readText: async (path) => `content of ${path}`,
      listFiles: async () => [
        { path: 'src', type: 'dir' },
        { path: 'src/a.ts', type: 'file', bytes: 12 },
      ],
      searchText: async (query, limit) => [{ path: 'src/a.ts', line: 2, text: `const ${query} = 1;` }].slice(0, limit),
      writeText: async (path, content) => {
        writes.push(`${path}:${content}`);
        return { path, bytes: content.length };
      },
      runCommand: async (command) => ({
        exitCode: 0,
        stdout: `ran ${command}`,
        stderr: '',
        durationMs: 1,
        timedOut: false,
      }),
    }),
  );
  return { tools, writes };
}

describe('workspace tool registry', () => {
  it('runs read tools without approval and returns real output', async () => {
    const { tools } = registry();
    const read = await tools.run('read_file', { path: 'src/a.ts' });
    expect(read.ok).toBe(true);
    expect(read.output).toBe('content of src/a.ts');

    const listed = await tools.run('list_files', {});
    expect(listed.output).toContain('f src/a.ts');

    const found = await tools.run('search_text', { query: 'value', limit: 5 });
    expect(found.output).toContain('src/a.ts:2');
  });

  it('refuses writes without an approval id and accepts an approved one', async () => {
    const { tools, writes } = registry();
    const denied = await tools.run('write_file', { path: 'src/b.ts', content: 'export {}' });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('Approval required');
    expect(writes).toEqual([]);

    const allowed = await tools.run('write_file', { path: 'src/b.ts', content: 'export {}' }, { approvalId: 'ap_approved' });
    expect(allowed.ok).toBe(true);
    expect(writes).toEqual(['src/b.ts:export {}']);
  });

  it('validates JSON schema before executing', async () => {
    const { tools, writes } = registry();
    const invalid = await tools.run('write_file', { path: 'src/c.ts' });
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toContain('content');
    expect(writes).toEqual([]);
  });

  it('executes commands only through the gate', async () => {
    const { tools } = registry();
    const denied = await tools.run('run_command', { command: 'npm test' });
    expect(denied.ok).toBe(false);
    const allowed = await tools.run('run_command', { command: 'npm test' }, { approvalId: 'ap_exec' });
    expect(allowed.ok).toBe(true);
    expect(allowed.output).toContain('ran npm test');
  });

  it('records an audit entry per call', async () => {
    const { tools } = registry();
    await tools.run('read_file', { path: 'src/a.ts' });
    const audit = tools.auditLog();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ tool: 'read_file', ok: true, permission: 'read' });
  });
});
