import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SANDBOX_LIMITS, runPluginWorker } from '../electron/main/services/pluginSandbox';

const roots: string[] = [];

async function fixture(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'locacode-sandbox-'));
  roots.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

afterAll(async () => {
  await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('plugin worker sandbox', () => {
  it('runs an exported function in a worker and returns its output', async () => {
    const dir = await fixture({
      'plugin.js': `module.exports = async (input) => 'handled:' + input.n;`,
    });
    const result = await runPluginWorker({ entry: path.join(dir, 'plugin.js'), cwd: dir }, { n: 7 });
    expect(result.ok).toBe(true);
    expect(result.output).toBe('handled:7');
    expect(result.timedOut).toBe(false);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('reports a plugin that throws instead of crashing the app', async () => {
    const dir = await fixture({
      'boom.js': `module.exports = () => { throw new Error('plugin exploded'); };`,
    });
    const result = await runPluginWorker({ entry: path.join(dir, 'boom.js'), cwd: dir }, {});
    expect(result.ok).toBe(false);
    expect(result.error).toContain('plugin exploded');
  });

  it('rejects an entry that escapes the plugin folder', async () => {
    const dir = await fixture({ 'plugin.js': 'module.exports = () => "ok";' });
    await expect(
      runPluginWorker({ entry: path.join(dir, '..', 'outside.js'), cwd: dir }, {}),
    ).rejects.toThrow(/escapes its folder/);
  });

  it('stops a hanging plugin at the timeout', async () => {
    const dir = await fixture({
      // A pending timer keeps the worker alive, so only the sandbox timeout can stop it.
      'hang.js': `module.exports = () => new Promise((resolve) => setTimeout(resolve, 60000));`,
    });
    const started = Date.now();
    const result = await runPluginWorker({ entry: path.join(dir, 'hang.js'), cwd: dir, timeoutMs: 300 }, {});
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('documents generous but bounded defaults', () => {
    expect(SANDBOX_LIMITS.defaultTimeoutMs).toBe(5000);
    expect(SANDBOX_LIMITS.defaultMemoryLimitMb).toBe(128);
  });
});
