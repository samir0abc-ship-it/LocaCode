import { describe, expect, it } from 'vitest';
import { parsePluginManifest, PluginPolicy } from '../src/core/plugins/manifest';
import { MockEngineAdapter, EngineManager, type EngineAdapter } from '../src/core/engine/adapters';

const goodManifest = `
name: researcher
version: 1.0.0
type: skill
description: Research helper
prompt: prompt.md
permissions:
  - network
tools:
  - name: web_search
    description: Search the web
    schema:
      type: object
      properties:
        query:
          type: string
      required: [query]
`;

describe('plugin manifests & permissions', () => {
  it('parses a valid skill manifest', () => {
    const result = parsePluginManifest(goodManifest, { source: 'local' });
    expect(result.ok).toBe(true);
    expect(result.manifest?.name).toBe('researcher');
    expect(result.manifest?.tools[0]?.name).toBe('web_search');
    expect(result.manifest?.hash).toHaveLength(16);
  });

  it('rejects traversal entries, unknown permissions and bad names', () => {
    const traversal = parsePluginManifest(goodManifest.replace('prompt: prompt.md', 'entry: ../../evil.js'));
    expect(traversal.ok).toBe(false);
    expect(traversal.errors.join(' ')).toMatch(/relative path/);
    const unknown = parsePluginManifest(goodManifest.replace('  - network', '  - root'));
    expect(unknown.errors.join(' ')).toMatch(/Unknown permission/);
    const badName = parsePluginManifest(goodManifest.replace('name: researcher', 'name: "../evil"'));
    expect(badName.errors.join(' ')).toMatch(/name must/);
  });

  it('requires a prompt for skills and an entry for tools', () => {
    expect(parsePluginManifest(goodManifest.replace('prompt: prompt.md', '')).errors.join(' ')).toMatch(/prompt file/);
    expect(parsePluginManifest(goodManifest.replace('type: skill', 'type: tool')).errors.join(' ')).toMatch(/entry file/);
  });

  it('denies permissions until explicitly granted and invalidates on manifest change', () => {
    const result = parsePluginManifest(goodManifest);
    const manifest = result.manifest!;
    const policy = new PluginPolicy();
    expect(() => policy.authorize(manifest, 'network')).toThrow(/not granted/);
    const grant = policy.grant(manifest, ['network'], '2026-12-07T00:00:00.000Z');
    expect(grant.permissions).toEqual(['network']);
    expect(() => policy.authorize(manifest, 'network')).not.toThrow();
    expect(() => policy.authorize(manifest, 'exec')).toThrow(/not granted/);
    const changed = parsePluginManifest(goodManifest.replace('description: Research helper', 'description: Changed')).manifest!;
    expect(policy.getGrant(changed)).toBeUndefined();
  });

  it('refuses to grant permissions the plugin did not request', () => {
    const manifest = parsePluginManifest(goodManifest).manifest!;
    const policy = new PluginPolicy();
    expect(() => policy.grant(manifest, ['exec'])).toThrow(/did not request/);
  });

  it('requires confirmation for remote archives and blocks ungranted secrets', () => {
    const manifest = parsePluginManifest(goodManifest.replace('  - network', '  - network\n  - secrets')).manifest!;
    const policy = new PluginPolicy();
    expect(() => policy.assertLoadable({ ...manifest, source: 'git' })).toThrow(/explicit user confirmation/);
    expect(() => policy.assertLoadable(manifest)).toThrow(/Secrets access is not granted/);
    policy.grant(manifest, ['network', 'secrets']);
    expect(() => policy.assertLoadable(manifest)).not.toThrow();
  });
});

describe('engine adapters', () => {
  it('mock engine streams deterministically and never invents file contents', async () => {
    const mock = new MockEngineAdapter([{ text: 'hello world' }]);
    await mock.load({ modelId: 'mock-1', tier: 'nano', contextWindow: 4096, offload: { gpuLayers: 0, kvCacheType: 'q8_0', moeExpertOffload: false, mmap: true, mlock: false, flashAttention: false, batchSize: 256, threads: 4 } });
    const chunks: string[] = [];
    for await (const chunk of mock.chat({ modelId: 'mock-1', messages: [{ role: 'user', content: 'hi' }] })) {
      if (chunk.delta) chunks.push(chunk.delta);
      if (chunk.done) break;
    }
    expect(chunks.join('')).toContain('hello world');
    expect((await mock.health()).ok).toBe(true);
    expect(await mock.tokenize('abcd')).toBeGreaterThan(0);
    expect(await mock.embed(['a'])).toHaveLength(1);
  });

  it('enforces one BIG resident and keeps SMALL separate', async () => {
    const events: string[] = [];
    function adapter(kind: EngineAdapter['kind']): EngineAdapter {
      let loadedModelId: string | undefined;
      return {
        kind,
        get loadedModelId() {
          return loadedModelId;
        },
        async load(spec) {
          loadedModelId = spec.modelId;
          events.push(`load:${kind}:${spec.modelId}`);
        },
        async unload() {
          events.push(`unload:${kind}:${loadedModelId}`);
          loadedModelId = undefined;
        },
        async *chat() {
          yield { delta: '', done: true };
        },
        async tokenize() {
          return 1;
        },
        async embed() {
          return [];
        },
        async health() {
          return { ok: true, kind, message: 'ok' };
        },
      };
    }
    const server = adapter('llama-server');
    const embedded = adapter('embedded');
    const manager = new EngineManager({ server, embedded });
    const offload = { gpuLayers: 'auto' as const, kvCacheType: 'q8_0' as const, moeExpertOffload: true, mmap: true, mlock: false, flashAttention: true, batchSize: 512, threads: 8 };
    await manager.load({ modelId: 'big1', tier: 'big', contextWindow: 8192, offload });
    await manager.load({ modelId: 'small1', tier: 'small', contextWindow: 8192, offload: { ...offload, gpuLayers: 0 } });
    expect(manager.resident()).toEqual({ big: 'big1', small: 'small1' });
    const second = await manager.load({ modelId: 'big2', tier: 'big', contextWindow: 8192, offload });
    expect(second.unloaded).toBe('big1');
    expect(events).toContain('unload:llama-server:big1');
    expect(manager.resident()).toEqual({ big: 'big2', small: 'small1' });
  });
});
