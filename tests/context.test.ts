import { describe, expect, it } from 'vitest';
import {
  ContextManager,
  DeterministicSummarizer,
  extractCriticalState,
  validateCriticalState,
  type CompactionInput,
  type ContextMessage,
} from '../src/core/context/compaction';
import { MemoryArtifactSink, MemoryMemorySink } from '../src/core/context/artifacts';
import { FixedTokenCounter, effectiveWindow, measurePressure } from '../src/core/context/tokens';
import type { CompactionConfig } from '../src/shared/types';
import { createProjectState } from '../src/core/project/projectState';
import { isLocaError } from '../src/core/errors';
import { makeTask } from './helpers';

function messages(count = 6, size = 400): ContextMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `m${index}`,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `message ${index} ${'x'.repeat(size)}`,
    createdAt: '2026-12-07T00:00:00.000Z',
  }));
}

function baseInput(overrides: Partial<CompactionInput> = {}): CompactionInput {
  const task = makeTask();
  return {
    reason: 'test',
    messages: messages(),
    task,
    projectState: createProjectState('demo'),
    approvals: [
      {
        id: 'ap1',
        tier: 'write',
        title: 'Apply diff',
        detail: 'src/server.ts',
        risk: 'low',
        status: 'pending',
        createdAt: '2026-12-07T00:00:00.000Z',
      },
    ],
    lastErrors: ['TypeError: x is not a function'],
    testResults: ['vitest: 3 passed'],
    decisions: ['Keep the public contract stable'],
    assumptions: ['Node 22 is the runtime'],
    openQuestions: ['Should the route be versioned?'],
    nextActions: ['Implement the handler', 'Run tests'],
    routing: 'balanced · BIG coder',
    safety: 'Sandbox active; writes gated',
    ...overrides,
  };
}

function manager(config: Partial<CompactionConfig> = {}) {
  const artifacts = new MemoryArtifactSink();
  const memory = new MemoryMemorySink();
  const instance = new ContextManager({
    counter: new FixedTokenCounter(0.25),
    artifacts,
    memory,
    config: { contextWindow: 8192, ...config },
    clock: () => '2026-12-07T00:00:00.000Z',
  });
  return { instance, artifacts, memory };
}

describe('token accounting', () => {
  it('computes effective window and pressure levels at 0.70/0.80/0.90', () => {
    const config: CompactionConfig = {
      contextWindow: 1000,
      reservedOutputTokens: 100,
      toolSchemaTokens: 100,
      safetyMarginTokens: 100,
      warnThreshold: 0.7,
      compactThreshold: 0.8,
      hardThreshold: 0.9,
    };
    expect(effectiveWindow(config).effectiveWindow).toBe(700);
    expect(measurePressure(400, config).level).toBe('ok');
    expect(measurePressure(500, config).level).toBe('warn');
    expect(measurePressure(560, config).level).toBe('compact');
    expect(measurePressure(630, config).level).toBe('hard');
    expect(measurePressure(630, config).mustCompactBeforeCall).toBe(true);
  });

  it('refuses an impossible window instead of overflowing', () => {
    expect(() =>
      effectiveWindow({
        contextWindow: 2048,
        reservedOutputTokens: 1536,
        toolSchemaTokens: 900,
        safetyMarginTokens: 512,
        warnThreshold: 0.7,
        compactThreshold: 0.8,
        hardThreshold: 0.9,
      }),
    ).toThrow(/too small/);
  });
});

describe('deterministic critical extraction', () => {
  it('keeps required state and detects missing fields', () => {
    const critical = extractCriticalState(baseInput());
    expect(critical.activeTask).toBe('Add a health endpoint');
    expect(critical.acceptanceCriteria.length).toBe(2);
    expect(critical.files.some((file) => file.path === 'src/server.ts')).toBe(true);
    expect(validateCriticalState(critical).passed).toBe(true);
    const { activeTask: _drop, ...rest } = critical;
    const broken = { ...rest, activeTask: '', acceptanceCriteria: [] };
    const result = validateCriticalState(broken);
    expect(result.passed).toBe(false);
    expect(result.missing).toEqual(expect.arrayContaining(['active task', 'acceptance criteria']));
  });
});

describe('compaction pipeline', () => {
  it('compacts with artifacts, project state, integrity and memory persistence', async () => {
    const { instance, artifacts, memory } = manager();
    const longOutput = `npm test output ${'y'.repeat(8000)}`;
    const input = baseInput({
      messages: [...messages(), { id: 'tool1', role: 'tool', content: longOutput, createdAt: '2026-12-07T00:00:00.000Z' }],
      nextActions: ['Implement the handler'],
    });
    const result = await instance.compact(input);
    expect(result.pack.sections.some((section) => section.key === 'project-state')).toBe(true);
    expect(result.pack.sections.some((section) => section.key === 'safety')).toBe(true);
    expect(result.pack.tokenCount).toBeLessThanOrEqual(result.pack.budget);
    expect(result.record.integrity.passed).toBe(true);
    expect(result.artifactRefs.length).toBeGreaterThan(0);
    expect(artifacts.artifacts.size).toBeGreaterThan(0);
    expect(memory.files.size).toBe(1);
    const memoryText = Array.from(memory.files.values())[0]!;
    expect(memoryText).toContain('Add a health endpoint');
    expect(memoryText).toContain('Critical state');
    expect(instance.getMessages().some((message) => message.content.includes('Active task'))).toBe(true);
  });

  it('is idempotent for identical source state', async () => {
    const { instance, memory } = manager();
    const input = baseInput();
    const first = await instance.compact(input);
    const second = await instance.compact(input);
    expect(second.record.id).toBe(first.record.id);
    expect(second.summarizedMessages).toBe(0);
    expect(memory.files.size).toBe(1);
  });

  it('stops with COMPACTION_INTEGRITY instead of silently dropping critical state', async () => {
    const { instance } = manager();
    const broken = new ContextManager({
      counter: new FixedTokenCounter(0.25),
      artifacts: new MemoryArtifactSink(),
      memory: new MemoryMemorySink(),
      config: { contextWindow: 8192 },
      extractCritical: (input) => ({
        ...extractCriticalState(input),
        activeTask: '',
        acceptanceCriteria: [],
        routing: '',
        safety: '',
      }),
      clock: () => '2026-12-07T00:00:00.000Z',
    });
    expect(instance).toBeDefined();
    try {
      await broken.compact(baseInput());
      throw new Error('should fail');
    } catch (error) {
      expect(isLocaError(error)).toBe(true);
      if (isLocaError(error)) {
        expect(error.code).toBe('COMPACTION_INTEGRITY');
        expect(error.details?.missing).toBeTruthy();
      }
    }
  });

  it('resumes a valid pack and rejects a corrupted one', async () => {
    const { instance } = manager();
    const { pack } = await instance.compact(baseInput());
    const fresh = manager().instance;
    const resumed = fresh.resume(pack);
    expect(resumed.ok).toBe(true);
    expect(resumed.messages.length).toBeGreaterThan(0);
    const corrupted = { ...pack, critical: { ...pack.critical, activeTask: '' } };
    const rejected = fresh.resume(corrupted);
    expect(rejected.ok).toBe(false);
    expect(rejected.missing).toContain('active task');
  });

  it('triggers auto-compaction before a call at high pressure and leaves headroom', async () => {
    const { instance } = manager({
      contextWindow: 2000,
      reservedOutputTokens: 100,
      toolSchemaTokens: 100,
      safetyMarginTokens: 100,
    });
    instance.setMessages(messages(8, 700));
    const before = instance.pressure();
    expect(before.shouldCompact).toBe(true);
    const result = await instance.preflight('pre-call', baseInput());
    expect(result.action).toBe('compacted');
    expect(result.pack!.tokenCount).toBeLessThanOrEqual(result.pack!.budget);
    expect(instance.pressure().pressure).toBeLessThan(before.pressure);
  });

  it('stores large tool output as an artifact with a preview', async () => {
    const { instance, artifacts } = manager();
    const output = 'z'.repeat(9000);
    const result = await instance.beforeLargeOutput(output, 'gate output');
    expect(result.preview.length).toBeLessThan(output.length);
    expect(result.preview).toContain(result.artifactId);
    expect(artifacts.artifacts.get(result.artifactId)).toBe(output);
  });

  it('refuses to silently overflow when critical sections do not fit', () => {
    const { instance } = manager({
      contextWindow: 1200,
      reservedOutputTokens: 100,
      toolSchemaTokens: 100,
      safetyMarginTokens: 100,
    });
    const task = makeTask({
      acceptanceCriteria: Array.from({ length: 200 }, (_, index) => `criterion ${index} must be verified carefully`),
    });
    expect(() => instance.buildImmediatePack({ reason: 'first', messages: messages(), task })).toThrow(/does not fit|budget/i);
  });

  it('uses a BIG-style summarizer validation hook but preserves critical state', async () => {
    const artifacts = new MemoryArtifactSink();
    const memory = new MemoryMemorySink();
    const summarizer = new DeterministicSummarizer();
    const validating = {
      draft: summarizer.draft.bind(summarizer),
      validate: async () => ({ approved: false, notes: ['ambiguous summary'] }),
    };
    const instance = new ContextManager({
      counter: new FixedTokenCounter(0.25),
      artifacts,
      memory,
      config: { contextWindow: 8192 },
      summarizer: validating,
      clock: () => '2026-12-07T00:00:00.000Z',
    });
    const result = await instance.compact(baseInput());
    expect(result.pack.critical.activeTask).toBe('Add a health endpoint');
    expect(result.record.summary).toMatch(/validator notes: ambiguous summary/);
    expect(validateCriticalState(result.pack.critical).passed).toBe(true);
  });
});
