import type { EngineAdapter, ChatChunk, ChatRequest, EngineHealth, EngineLoadSpec } from '../../../src/core/engine/adapters';
import { LocaError } from '../../../src/core/errors';
import { HeuristicTokenCounter } from '../../../src/core/context/tokens';

export interface RemoteEngineConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

/**
 * OpenAI-compatible adapter. This is the same wire protocol used by llama-server, so it serves both
 * a user-managed local sidecar and a remote provider. Nothing is sent anywhere unless the user
 * configured this endpoint.
 */
export class OpenAICompatibleAdapter implements EngineAdapter {
  readonly kind: 'remote' | 'llama-server';
  loadedModelId?: string;
  private readonly counter = new HeuristicTokenCounter();
  private readonly config: RemoteEngineConfig;

  constructor(config: RemoteEngineConfig, kind: 'remote' | 'llama-server' = 'remote') {
    this.config = { ...config, baseUrl: config.baseUrl.replace(/\/+$/, '') };
    this.kind = kind;
  }

  async load(spec: EngineLoadSpec): Promise<void> {
    this.loadedModelId = spec.modelId;
  }

  async unload(): Promise<void> {
    this.loadedModelId = undefined;
  }

  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
    };
  }

  async *chat(request: ChatRequest): AsyncGenerator<ChatChunk> {
    if (!this.loadedModelId) throw new LocaError('ENGINE_UNAVAILABLE', 'No model is loaded on this engine.');
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model: this.config.model,
          messages: request.messages,
          stream: true,
          ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        }),
      });
    } catch (error) {
      throw new LocaError('NETWORK', `Cannot reach the configured engine at ${this.config.baseUrl}.`, { cause: error });
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new LocaError('ENGINE_UNAVAILABLE', `Engine returned HTTP ${response.status}. ${detail.slice(0, 300)}`);
    }
    if (!response.body) {
      const text = await response.text();
      const parsed = safeJson(text) as { choices?: Array<{ message?: { content?: string } }> } | null;
      yield { delta: parsed?.choices?.[0]?.message?.content ?? text, done: true };
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const line = frame.split(/\r?\n/).find((item) => item.startsWith('data:'));
        if (!line) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          yield { delta: '', done: true };
          return;
        }
        const parsed = safeJson(payload) as { choices?: Array<{ delta?: { content?: string } }> } | null;
        const delta = parsed?.choices?.[0]?.delta?.content;
        if (delta) yield { delta, done: false };
      }
    }
    yield { delta: '', done: true };
  }

  async tokenize(text: string): Promise<number> {
    return this.counter.count(text);
  }

  async embed(texts: string[]): Promise<number[][]> {
    const response = await fetch(`${this.config.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model: this.config.model, input: texts }),
    });
    if (!response.ok) {
      throw new LocaError('ENGINE_UNAVAILABLE', `Embedding request failed with HTTP ${response.status}.`);
    }
    const payload = (await response.json()) as { data?: Array<{ embedding?: number[] }> };
    return (payload.data ?? []).map((item) => item.embedding ?? []);
  }

  async health(): Promise<EngineHealth> {
    try {
      const response = await fetch(`${this.config.baseUrl}/v1/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5000),
      });
      return {
        ok: response.ok && Boolean(this.loadedModelId),
        kind: this.kind,
        ...(this.loadedModelId ? { modelId: this.loadedModelId } : {}),
        message: response.ok ? 'Endpoint reachable.' : `Endpoint returned HTTP ${response.status}.`,
      };
    } catch (error) {
      return {
        ok: false,
        kind: this.kind,
        ...(this.loadedModelId ? { modelId: this.loadedModelId } : {}),
        message: `Endpoint unreachable: ${(error as Error).message}`,
      };
    }
  }
}

/** Honest placeholder for the embedded runtime, which is not bundled in v0.1. */
export class UnavailableEngineAdapter implements EngineAdapter {
  readonly kind = 'embedded' as const;

  async load(_spec: EngineLoadSpec): Promise<void> {
    throw new LocaError(
      'ENGINE_UNAVAILABLE',
      'The embedded llama.cpp runtime is not bundled in this build. Use --mock, configure a local llama-server endpoint, or a remote OpenAI-compatible provider.',
    );
  }

  async unload(): Promise<void> {
    /* nothing */
  }

  // eslint-disable-next-line require-yield
  async *chat(_request: ChatRequest): AsyncGenerator<ChatChunk> {
    throw new LocaError('ENGINE_UNAVAILABLE', 'Embedded engine is unavailable.');
  }

  async tokenize(text: string): Promise<number> {
    return new HeuristicTokenCounter().count(text);
  }

  async embed(texts: string[]): Promise<number[][]> {
    void texts;
    throw new LocaError('ENGINE_UNAVAILABLE', 'Embedded embeddings require the native runtime.');
  }

  async health(): Promise<EngineHealth> {
    return { ok: false, kind: 'embedded', message: 'Embedded runtime not installed.' };
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export interface ManagedLlamaEndpoint {
  baseUrl(): string | undefined;
  modelId(): string | undefined;
}

/**
 * Routes BIG-tier traffic to the app-managed llama-server. The endpoint is read on every call, so a
 * restarted sidecar on a new port is picked up without rebuilding the engine manager.
 */
export class ManagedLlamaAdapter implements EngineAdapter {
  readonly kind = 'llama-server' as const;
  loadedModelId?: string;

  constructor(private readonly endpoint: ManagedLlamaEndpoint) {}

  private inner(): OpenAICompatibleAdapter {
    const baseUrl = this.endpoint.baseUrl();
    const model = this.endpoint.modelId();
    if (!baseUrl || !model) {
      throw new LocaError(
        'ENGINE_UNAVAILABLE',
        'The local engine is not running. Open Settings → Engine and start llama-server (this asks for approval first).',
      );
    }
    return new OpenAICompatibleAdapter({ baseUrl, model }, 'llama-server');
  }

  async load(spec: EngineLoadSpec): Promise<void> {
    const adapter = this.inner();
    await adapter.load(spec);
    this.loadedModelId = spec.modelId;
  }

  async unload(): Promise<void> {
    this.loadedModelId = undefined;
  }

  async *chat(request: ChatRequest): AsyncGenerator<ChatChunk> {
    const adapter = this.inner();
    adapter.loadedModelId = this.loadedModelId ?? request.modelId;
    for await (const chunk of adapter.chat(request)) yield chunk;
  }

  tokenize(text: string): Promise<number> {
    return this.inner().tokenize(text);
  }

  embed(texts: string[]): Promise<number[][]> {
    return this.inner().embed(texts);
  }

  async health(): Promise<EngineHealth> {
    const baseUrl = this.endpoint.baseUrl();
    if (!baseUrl) return { ok: false, kind: 'llama-server', message: 'Local engine is not running.' };
    const adapter = new OpenAICompatibleAdapter({ baseUrl, model: 'health' }, 'llama-server');
    const health = await adapter.health();
    return { ...health, kind: 'llama-server', ok: health.ok };
  }
}
