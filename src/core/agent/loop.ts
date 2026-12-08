import type {
  EngineAdapter,
  EngineMessage,
  EngineToolCall,
  EngineToolDefinition,
} from '../engine/adapters';
import type { ModelRole, ReasoningMode, Tier } from '../../shared/types';

/**
 * Agent loop. Pure orchestration: the caller owns tool execution, approvals and persistence.
 * The model can only advance the turn by returning tool calls; every result is fed back verbatim
 * (bounded) so the next step is grounded in evidence rather than the model's memory.
 */

export type AgentToolStatus = 'ok' | 'error' | 'approval-required';

export interface AgentToolOutcome {
  status: AgentToolStatus;
  output: string;
  /** Present when status is approval-required. */
  approvalId?: string;
  summary?: string;
}

export interface AgentToolExecutor {
  (name: string, args: Record<string, unknown>): Promise<AgentToolOutcome>;
}

export interface PendingToolCall {
  toolCallId: string;
  name: string;
  args: Record<string, unknown>;
  approvalId: string;
  summary: string;
}

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool-call'; id: string; name: string; args: Record<string, unknown>; summary: string }
  | { type: 'tool-result'; id: string; name: string; ok: boolean; output: string }
  | { type: 'approval-required'; id: string; name: string; approvalId: string; summary: string }
  | { type: 'status'; status: AgentRunStatus; message: string };

export type AgentRunStatus = 'completed' | 'awaiting-approval' | 'step-limit' | 'error';

export interface AgentRunOptions {
  engine: EngineAdapter;
  modelId: string;
  messages: EngineMessage[];
  tools: EngineToolDefinition[];
  executeTool: AgentToolExecutor;
  maxSteps?: number;
  maxToolResultChars?: number;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}

export interface AgentRunResult {
  status: AgentRunStatus;
  text: string;
  messages: EngineMessage[];
  steps: number;
  pending?: PendingToolCall;
  error?: string;
}

export const AGENT_LIMITS = {
  steps: 10,
  toolResultChars: 12_000,
} as const;

export function safeParseToolArguments(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const text = raw?.trim();
  if (!text) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Tool arguments must be a JSON object.' };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (error) {
    return { ok: false, error: `Tool arguments are not valid JSON: ${(error as Error).message}` };
  }
}

export function summarizeToolCall(name: string, args: Record<string, unknown>): string {
  const path = typeof args.path === 'string' ? args.path : '';
  switch (name) {
    case 'write_file':
      return `Write ${path || 'file'} (${String(args.content ?? '').length} chars)`;
    case 'read_file':
      return `Read ${path || 'file'}`;
    case 'list_files':
      return 'List project files';
    case 'search_text':
      return `Search: ${String(args.query ?? '')}`;
    case 'run_command':
      return `Run: ${String(args.command ?? '')}`;
    default:
      return `${name}(${Object.keys(args).join(', ')})`;
  }
}

export function truncateToolOutput(output: string, maxChars: number = AGENT_LIMITS.toolResultChars): string {
  if (output.length <= maxChars) return output;
  const omitted = output.length - maxChars;
  return `${output.slice(0, maxChars)}\n\n[truncated ${omitted} characters from this tool result]`;
}

function emit(options: AgentRunOptions, event: AgentEvent): void {
  options.onEvent?.(event);
}

/**
 * Runs one agent turn until the model stops asking for tools, asks for an approval, or the step
 * budget is exhausted. Messages are returned so the caller can persist and resume exactly.
 */
export async function runAgentTurn(options: AgentRunOptions): Promise<AgentRunResult> {
  const maxSteps = Math.max(1, options.maxSteps ?? AGENT_LIMITS.steps);
  const messages: EngineMessage[] = [...options.messages];
  let text = '';
  let steps = 0;

  while (steps < maxSteps) {
    steps++;
    if (options.signal?.aborted) {
      return { status: 'error', text, messages, steps, error: 'Agent turn was cancelled.' };
    }

    let assistantText = '';
    let toolCalls: EngineToolCall[] = [];
    try {
      for await (const chunk of options.engine.chat({
        modelId: options.modelId,
        messages,
        tools: options.tools,
        ...(options.signal ? { signal: options.signal } : {}),
      })) {
        if (chunk.delta) {
          assistantText += chunk.delta;
          text += chunk.delta;
          emit(options, { type: 'text', delta: chunk.delta });
        }
        if (chunk.toolCalls?.length) toolCalls = chunk.toolCalls;
        if (chunk.done) break;
      }
    } catch (error) {
      const message = (error as Error).message;
      emit(options, { type: 'status', status: 'error', message });
      return { status: 'error', text, messages, steps, error: message };
    }

    if (toolCalls.length === 0) {
      emit(options, { type: 'status', status: 'completed', message: 'Turn complete.' });
      return { status: 'completed', text, messages, steps };
    }

    messages.push({
      role: 'assistant',
      content: assistantText,
      toolCalls,
    });

    for (const call of toolCalls) {
      const parsed = safeParseToolArguments(call.arguments);
      if (!parsed.ok) {
        const output = parsed.error;
        messages.push({ role: 'tool', toolCallId: call.id, content: output });
        emit(options, { type: 'tool-result', id: call.id, name: call.name, ok: false, output });
        continue;
      }

      const summary = summarizeToolCall(call.name, parsed.value);
      emit(options, { type: 'tool-call', id: call.id, name: call.name, args: parsed.value, summary });

      let outcome: AgentToolOutcome;
      try {
        outcome = await options.executeTool(call.name, parsed.value);
      } catch (error) {
        outcome = { status: 'error', output: (error as Error).message };
      }

      if (outcome.status === 'approval-required') {
        const approvalId = outcome.approvalId ?? '';
        const pendingSummary = outcome.summary ?? summary;
        emit(options, {
          type: 'approval-required',
          id: call.id,
          name: call.name,
          approvalId,
          summary: pendingSummary,
        });
        emit(options, { type: 'status', status: 'awaiting-approval', message: `Approval ${approvalId} required.` });
        return {
          status: 'awaiting-approval',
          text,
          messages,
          steps,
          pending: { toolCallId: call.id, name: call.name, args: parsed.value, approvalId, summary: pendingSummary },
        };
      }

      const output = truncateToolOutput(outcome.output || (outcome.status === 'ok' ? '(no output)' : 'Tool failed.'));
      messages.push({ role: 'tool', toolCallId: call.id, content: output });
      emit(options, { type: 'tool-result', id: call.id, name: call.name, ok: outcome.status === 'ok', output });
    }
  }

  const message = `Step limit reached (${maxSteps}). The turn stopped with evidence gathered so far.`;
  emit(options, { type: 'status', status: 'step-limit', message });
  return { status: 'step-limit', text, messages, steps };
}

export interface AgentToolDescriptor {
  name: string;
  description: string;
  permission: 'read' | 'write' | 'exec' | 'network' | 'destructive';
  schema: Record<string, unknown>;
}

/** Converts registry descriptors into the OpenAI-compatible function tool shape. */
export function toEngineTools(descriptors: AgentToolDescriptor[]): EngineToolDefinition[] {
  return descriptors
    .filter((descriptor) => descriptor.permission === 'read' || descriptor.permission === 'write' || descriptor.permission === 'exec')
    .map((descriptor) => ({
      name: descriptor.name,
      description: `${descriptor.description} Permission: ${descriptor.permission}.`,
      parameters: descriptor.schema,
    }));
}

export interface AgentPromptInput {
  projectName?: string;
  projectRoot?: string;
  mode: ReasoningMode;
  modelId: string;
  tier?: Tier;
  role?: ModelRole;
  conventions?: string[];
  toolNames?: string[];
}

/**
 * System prompt for agentic chat. It states the hard rules and the tool protocol; project state and
 * skills are injected separately by the controller so each stays independently budgeted.
 */
export function buildAgentSystemPrompt(input: AgentPromptInput): string {
  const lines: string[] = [
    'You are LocaCode, a local-first desktop software engineer working inside the user\'s project.',
    '',
    'Hard rules:',
    '- Evidence first. Read files and search the project before writing anything. Never invent file contents, test output, command output or citations.',
    '- Work in small, verified steps. Prefer minimal diffs over rewrites.',
    '- Every write and every command needs explicit user approval. Never claim a write or command happened until the tool result confirms it.',
    '- When a tool fails, report the exact error and change approach. Do not retry the identical call blindly.',
    '- Cite files as path:line. State assumptions explicitly.',
    '- Do not call a task done until its verification gates pass. Tests are ground truth.',
    '- Never print secrets, tokens or keys. Never send project data anywhere the user did not configure.',
    '- If information is missing, say so or use a tool. Do not guess.',
    '',
    'Tool protocol:',
    '- Call tools by name with JSON arguments. You may request several tools in one step.',
    '- Read-only tools run immediately. write_file and run_command pause for approval; after approval the result is returned to you.',
    '- Prefer list_files and search_text first, then read only the files you need.',
    '',
    `Mode: ${input.mode}. Model: ${input.modelId}${input.tier ? ` (${input.tier})` : ''}${input.role ? `, role ${input.role}` : ''}.`,
  ];
  if (input.projectName) {
    lines.push(`Project: ${input.projectName}${input.projectRoot ? ` at ${input.projectRoot}` : ''}.`);
  } else {
    lines.push('No project is open. Ask the user to open a folder before doing repository work.');
  }
  if (input.conventions?.length) {
    lines.push('', 'Project conventions:', ...input.conventions.slice(0, 10).map((convention) => `- ${convention}`));
  }
  if (input.toolNames?.length) {
    lines.push('', `Available tools: ${input.toolNames.join(', ')}.`);
  }
  return lines.join('\n');
}

export function highestRoleForMode(mode: ReasoningMode): ModelRole {
  if (mode === 'deep') return 'reviewer';
  if (mode === 'fast') return 'research';
  return 'coder';
}
