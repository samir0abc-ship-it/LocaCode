import { describe, expect, it } from 'vitest';
import {
  AGENT_LIMITS,
  buildAgentSystemPrompt,
  runAgentTurn,
  safeParseToolArguments,
  summarizeToolCall,
  toEngineTools,
  truncateToolOutput,
  type AgentEvent,
  type AgentToolOutcome,
} from '../src/core/agent/loop';
import type { ChatChunk, ChatRequest, EngineAdapter, EngineHealth, EngineLoadSpec } from '../src/core/engine/adapters';

class ScriptedEngine implements EngineAdapter {
  readonly kind = 'mock' as const;
  loadedModelId?: string;
  private index = 0;
  constructor(private readonly scripts: Array<{ text?: string; toolCalls?: ChatChunk['toolCalls'] }>) {}
  async load(spec: EngineLoadSpec): Promise<void> {
    this.loadedModelId = spec.modelId;
  }
  async unload(): Promise<void> {
    this.loadedModelId = undefined;
  }
  async *chat(_request: ChatRequest): AsyncGenerator<ChatChunk> {
    const script = this.scripts[this.index++] ?? { text: 'done' };
    for (const word of (script.text ?? '').match(/\S+\s*/g) ?? []) {
      yield { delta: word, done: false };
    }
    yield { delta: '', done: true, ...(script.toolCalls?.length ? { toolCalls: script.toolCalls } : {}) };
  }
  async tokenize(): Promise<number> {
    return 1;
  }
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map(() => [0]);
  }
  async health(): Promise<EngineHealth> {
    return { ok: true, kind: 'mock', message: 'ok' };
  }
}

const tools = toEngineTools([
  {
    name: 'read_file',
    description: 'Read a file.',
    permission: 'read',
    schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
  },
  {
    name: 'write_file',
    description: 'Write a file.',
    permission: 'write',
    schema: { type: 'object', properties: {}, additionalProperties: false },
  },
]);

describe('agent loop', () => {
  it('completes when the model returns no tool calls', async () => {
    const engine = new ScriptedEngine([{ text: 'Hello from the agent.' }]);
    const events: AgentEvent[] = [];
    const result = await runAgentTurn({
      engine,
      modelId: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      tools,
      executeTool: async () => ({ status: 'ok', output: '' }),
      onEvent: (event) => events.push(event),
    });
    expect(result.status).toBe('completed');
    expect(result.text).toContain('Hello');
    expect(result.steps).toBe(1);
    expect(events.some((event) => event.type === 'status' && event.status === 'completed')).toBe(true);
  });

  it('executes a read tool and feeds the result back before answering', async () => {
    const engine = new ScriptedEngine([
      { toolCalls: [{ id: 'c1', name: 'read_file', arguments: '{"path":"a.ts"}' }] },
      { text: 'The file exists.' },
    ]);
    const calls: string[] = [];
    const result = await runAgentTurn({
      engine,
      modelId: 'm',
      messages: [{ role: 'user', content: 'check a.ts' }],
      tools,
      executeTool: async (name, args): Promise<AgentToolOutcome> => {
        calls.push(`${name}:${String(args.path)}`);
        return { status: 'ok', output: 'export const a = 1;' };
      },
    });
    expect(calls).toEqual(['read_file:a.ts']);
    expect(result.status).toBe('completed');
    expect(result.text).toContain('exists');
    expect(result.messages.some((message) => message.role === 'tool' && message.content.includes('export const'))).toBe(true);
    expect(result.messages.find((message) => message.role === 'assistant')?.toolCalls?.[0]?.id).toBe('c1');
  });

  it('pauses with a pending approval and preserves the transcript', async () => {
    const engine = new ScriptedEngine([
      { toolCalls: [{ id: 'c2', name: 'write_file', arguments: '{"path":"b.ts","content":"x"}' }] },
    ]);
    const events: AgentEvent[] = [];
    const result = await runAgentTurn({
      engine,
      modelId: 'm',
      messages: [{ role: 'user', content: 'write b.ts' }],
      tools,
      executeTool: async () => ({ status: 'approval-required', output: '', approvalId: 'ap_1', summary: 'Write b.ts' }),
      onEvent: (event) => events.push(event),
    });
    expect(result.status).toBe('awaiting-approval');
    expect(result.pending).toMatchObject({ name: 'write_file', approvalId: 'ap_1', toolCallId: 'c2' });
    expect(events.some((event) => event.type === 'approval-required')).toBe(true);
    expect(result.messages.at(-1)?.role).toBe('assistant');
  });

  it('feeds invalid JSON back as a tool error instead of crashing', async () => {
    const engine = new ScriptedEngine([
      { toolCalls: [{ id: 'c3', name: 'read_file', arguments: '{bad json' }] },
      { text: 'Recovered.' },
    ]);
    const executed: string[] = [];
    const result = await runAgentTurn({
      engine,
      modelId: 'm',
      messages: [{ role: 'user', content: 'go' }],
      tools,
      executeTool: async (name) => {
        executed.push(name);
        return { status: 'ok', output: '' };
      },
    });
    expect(executed).toEqual([]);
    expect(result.status).toBe('completed');
    expect(result.messages.some((message) => message.content.includes('not valid JSON'))).toBe(true);
  });

  it('stops at the step limit', async () => {
    const engine = new ScriptedEngine(
      Array.from({ length: 5 }, (_, index) => ({
        toolCalls: [{ id: `loop-${index}`, name: 'read_file', arguments: '{"path":"a"}' }],
      })),
    );
    const result = await runAgentTurn({
      engine,
      modelId: 'm',
      messages: [{ role: 'user', content: 'loop' }],
      tools,
      maxSteps: 3,
      executeTool: async () => ({ status: 'ok', output: 'same' }),
    });
    expect(result.status).toBe('step-limit');
    expect(result.steps).toBe(3);
  });
});

describe('agent helpers', () => {
  it('parses and rejects tool arguments', () => {
    expect(safeParseToolArguments('')).toEqual({ ok: true, value: {} });
    expect(safeParseToolArguments('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(safeParseToolArguments('[1]').ok).toBe(false);
    expect(safeParseToolArguments('nope').ok).toBe(false);
  });

  it('summarizes tool calls for approvals', () => {
    expect(summarizeToolCall('write_file', { path: 'src/a.ts', content: 'abc' })).toBe('Write src/a.ts (3 chars)');
    expect(summarizeToolCall('run_command', { command: 'npm test' })).toBe('Run: npm test');
    expect(summarizeToolCall('unknown_tool', { a: 1 })).toBe('unknown_tool(a)');
  });

  it('truncates oversized tool output explicitly', () => {
    const output = 'x'.repeat(AGENT_LIMITS.toolResultChars + 25);
    const truncated = truncateToolOutput(output);
    expect(truncated).toContain('[truncated 25 characters');
    expect(truncated.length).toBeLessThan(output.length + 100);
  });

  it('exposes only read/write/exec tools to the engine', () => {
    const converted = toEngineTools([
      { name: 'a', description: '', permission: 'read', schema: {} },
      { name: 'b', description: '', permission: 'network', schema: {} },
      { name: 'c', description: '', permission: 'exec', schema: {} },
    ]);
    expect(converted.map((tool) => tool.name)).toEqual(['a', 'c']);
  });

  it('writes a grounded agent prompt with the hard rules', () => {
    const prompt = buildAgentSystemPrompt({
      mode: 'balanced',
      modelId: 'qwen',
      projectName: 'demo',
      projectRoot: 'C:/demo',
      toolNames: ['read_file', 'write_file'],
    });
    expect(prompt).toContain('Evidence first');
    expect(prompt).toContain('Every write and every command needs explicit user approval');
    expect(prompt).toContain('Project: demo');
    expect(prompt).toContain('Available tools: read_file, write_file');
  });
});
