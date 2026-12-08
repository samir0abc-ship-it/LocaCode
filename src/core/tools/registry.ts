import Ajv, { type ValidateFunction } from 'ajv';
import { LocaError } from '../errors';
import { nowIso, redactSecrets, shortId } from '../util';

/**
 * Tool registry. Every tool call goes through the same path: schema validation, a permission
 * gate owned by the caller, a hard timeout, redacted audit logging, and a structured result.
 * Tools never decide their own permissions; the gate can only narrow what a tool may do.
 */

export type ToolPermission = 'read' | 'write' | 'exec' | 'network' | 'destructive';

export interface ToolDescriptor {
  name: string;
  description: string;
  permission: ToolPermission;
  schema: Record<string, unknown>;
  timeoutMs?: number;
}

export interface ToolContext {
  cwd?: string;
  taskId?: string;
  signal?: AbortSignal;
  /** An approval the caller obtained for this specific run. The gate requires it to be approved. */
  approvalId?: string;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  data?: unknown;
  durationMs: number;
  error?: string;
}

export interface ToolAuditEntry {
  id: string;
  tool: string;
  at: string;
  permission: ToolPermission;
  argsPreview: string;
  ok: boolean;
  durationMs: number;
  error?: string;
  taskId?: string;
}

export type ToolHandler = (args: Record<string, unknown>, context: ToolContext) => Promise<{ output: string; data?: unknown }>;

export interface ToolDefinition extends ToolDescriptor {
  handler: ToolHandler;
}

export type PermissionGate = (
  permission: ToolPermission,
  tool: ToolDescriptor,
  context: ToolContext,
) => void | Promise<void>;

export interface ToolRegistryOptions {
  gate?: PermissionGate;
  auditLimit?: number;
  defaultTimeoutMs?: number;
  clock?: () => string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const TOOL_NAME = /^[a-z][a-z0-9_]{1,60}$/;

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly validators = new Map<string, ValidateFunction>();
  private readonly ajv: Ajv;
  private readonly audit: ToolAuditEntry[] = [];
  private readonly gate?: PermissionGate;
  private readonly auditLimit: number;
  private readonly defaultTimeoutMs: number;
  private readonly clock: () => string;

  constructor(options: ToolRegistryOptions = {}) {
    this.ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
    this.gate = options.gate;
    this.auditLimit = options.auditLimit ?? 500;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.clock = options.clock ?? nowIso;
  }

  register(definition: ToolDefinition): void {
    if (!TOOL_NAME.test(definition.name)) {
      throw new LocaError('VALIDATION', `Tool name must be snake_case (a-z, 0-9, _): ${definition.name}`);
    }
    if (this.tools.has(definition.name)) {
      throw new LocaError('VALIDATION', `Tool is already registered: ${definition.name}`);
    }
    let validator: ValidateFunction;
    try {
      validator = this.ajv.compile(definition.schema);
    } catch (error) {
      throw new LocaError('VALIDATION', `Tool ${definition.name} has an invalid JSON schema: ${(error as Error).message}`);
    }
    this.tools.set(definition.name, definition);
    this.validators.set(definition.name, validator);
  }

  registerMany(definitions: ToolDefinition[]): void {
    for (const definition of definitions) this.register(definition);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): ToolDescriptor[] {
    return Array.from(this.tools.values())
      .map(({ handler: _handler, ...descriptor }) => descriptor)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  validate(name: string, args: unknown): Record<string, unknown> {
    const validator = this.validators.get(name);
    if (!validator) throw new LocaError('NOT_FOUND', `Unknown tool: ${name}`);
    const value = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
    if (!validator(value)) {
      const details = (validator.errors ?? [])
        .map((error) => `${error.instancePath || '/'} ${error.message ?? 'invalid'}`)
        .join('; ');
      throw new LocaError('VALIDATION', `Invalid arguments for ${name}: ${details}`, {
        details: { tool: name, errors: validator.errors ?? [] },
      });
    }
    return value;
  }

  auditLog(): ToolAuditEntry[] {
    return [...this.audit];
  }

  async run(name: string, args: Record<string, unknown> = {}, context: ToolContext = {}): Promise<ToolResult> {
    const started = Date.now();
    const definition = this.tools.get(name);
    if (!definition) {
      return this.finish(name, 'read', args, {
        ok: false,
        output: '',
        durationMs: 0,
        error: `Unknown tool: ${name}`,
      });
    }
    try {
      const parsed = this.validate(name, args);
      if (this.gate) await this.gate(definition.permission, definition, context);
      const timeoutMs = Math.max(250, definition.timeoutMs ?? this.defaultTimeoutMs);
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new LocaError('TOOL_TIMEOUT', `Tool ${name} exceeded ${timeoutMs}ms and was stopped.`));
        }, timeoutMs);
      });
      const result = await Promise.race([
        definition.handler(parsed, { ...context, signal: controller.signal }),
        timeout,
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      return this.finish(name, definition.permission, args, {
        ok: true,
        output: result.output,
        ...(result.data !== undefined ? { data: result.data } : {}),
        durationMs: Date.now() - started,
      }, context);
    } catch (error) {
      const message = error instanceof LocaError ? error.message : (error as Error).message;
      return this.finish(name, definition.permission, args, {
        ok: false,
        output: '',
        durationMs: Date.now() - started,
        error: message,
      }, context);
    }
  }

  private finish(
    name: string,
    permission: ToolPermission,
    args: Record<string, unknown>,
    result: ToolResult,
    context: ToolContext = {},
  ): ToolResult {
    const entry: ToolAuditEntry = {
      id: shortId('tool'),
      tool: name,
      at: this.clock(),
      permission,
      argsPreview: redactSecrets(JSON.stringify(args)).slice(0, 600),
      ok: result.ok,
      durationMs: result.durationMs,
      ...(result.error ? { error: redactSecrets(result.error).slice(0, 600) } : {}),
      ...(context.taskId ? { taskId: context.taskId } : {}),
    };
    this.audit.push(entry);
    if (this.audit.length > this.auditLimit) this.audit.splice(0, this.audit.length - this.auditLimit);
    return { ...result, output: redactSecrets(result.output) };
  }
}

export interface WorkspaceToolDeps {
  readText(path: string): Promise<string>;
  listFiles(): Promise<Array<{ path: string; type: 'file' | 'dir'; bytes?: number }>>;
  searchText(query: string, limit: number): Promise<Array<{ path: string; line: number; text: string }>>;
  writeText(path: string, content: string): Promise<{ path: string; bytes: number }>;
  runCommand(command: string, options: { timeoutMs: number }): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number; timedOut: boolean }>;
}

/** Built-in tools backed by the workspace. Reads are free; writes and exec still hit the gate. */
export function workspaceToolDefinitions(deps: WorkspaceToolDeps): ToolDefinition[] {
  return [
    {
      name: 'read_file',
      description: 'Read a UTF-8 text file inside the opened project.',
      permission: 'read',
      schema: {
        type: 'object',
        properties: { path: { type: 'string', minLength: 1, maxLength: 400 } },
        required: ['path'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const path = String(args.path);
        return { output: await deps.readText(path), data: { path } };
      },
    },
    {
      name: 'list_files',
      description: 'List text files and folders in the opened project (bounded, ignore rules applied).',
      permission: 'read',
      schema: { type: 'object', properties: {}, additionalProperties: false },
      handler: async () => {
        const entries = await deps.listFiles();
        return {
          output: entries.slice(0, 500).map((entry) => `${entry.type === 'dir' ? 'd' : 'f'} ${entry.path}`).join('\n'),
          data: { count: entries.length },
        };
      },
    },
    {
      name: 'search_text',
      description: 'Case-insensitive literal search across project text files.',
      permission: 'read',
      schema: {
        type: 'object',
        properties: {
          query: { type: 'string', minLength: 1, maxLength: 200 },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
        },
        required: ['query'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const limit = Number(args.limit ?? 30);
        const hits = await deps.searchText(String(args.query), limit);
        return {
          output: hits.map((hit) => `${hit.path}:${hit.line}: ${hit.text.trim()}`).join('\n'),
          data: { count: hits.length },
        };
      },
    },
    {
      name: 'write_file',
      description: 'Write a text file inside the opened project. Requires an approved diff.',
      permission: 'write',
      timeoutMs: 15_000,
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string', minLength: 1, maxLength: 400 },
          content: { type: 'string', maxLength: 2_000_000 },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const result = await deps.writeText(String(args.path), String(args.content));
        return { output: `Wrote ${result.path} (${result.bytes} bytes)`, data: result };
      },
    },
    {
      name: 'run_command',
      description: 'Run a project command after approval. Output is redacted and bounded.',
      permission: 'exec',
      timeoutMs: 180_000,
      schema: {
        type: 'object',
        properties: {
          command: { type: 'string', minLength: 1, maxLength: 400 },
          timeoutMs: { type: 'integer', minimum: 1000, maximum: 600_000 },
        },
        required: ['command'],
        additionalProperties: false,
      },
      handler: async (args) => {
        const result = await deps.runCommand(String(args.command), { timeoutMs: Number(args.timeoutMs ?? 180_000) });
        return {
          output: [result.stdout, result.stderr].filter(Boolean).join('\n'),
          data: result,
        };
      },
    },
  ];
}
