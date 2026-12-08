import { LocaError } from '../errors';
import type { ModelCatalogEntry, Tier } from '../../shared/types';
import { embedHash } from '../rag/hybrid';
import { HeuristicTokenCounter, type TokenCounter } from '../context/tokens';

export interface EngineLoadSpec {
  modelId: string;
  tier: Tier;
  localPath?: string;
  contextWindow: number;
  offload: ModelCatalogEntry['offloadProfile'];
}

export interface EngineToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface EngineToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface EngineMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /**
   * Data-URL images attached to a user message (screenshots). Only sent when the user has enabled
   * vision in Settings; the adapter forwards them as OpenAI `image_url` content parts.
   */
  images?: string[];
  /** Set on tool result messages. */
  toolCallId?: string;
  /** Set on assistant messages that requested tools. */
  toolCalls?: EngineToolCall[];
}

export interface ChatRequest {
  modelId: string;
  messages: EngineMessage[];
  maxTokens?: number;
  temperature?: number;
  tools?: EngineToolDefinition[];
  signal?: AbortSignal;
}

export interface ChatChunk {
  delta: string;
  done: boolean;
  toolCalls?: EngineToolCall[];
}

export interface EngineHealth {
  ok: boolean;
  kind: string;
  modelId?: string;
  message: string;
}

export interface EngineAdapter {
  readonly kind: 'mock' | 'embedded' | 'llama-server' | 'remote';
  readonly loadedModelId?: string;
  load(spec: EngineLoadSpec): Promise<void>;
  unload(): Promise<void>;
  chat(request: ChatRequest): AsyncIterable<ChatChunk>;
  tokenize(text: string): Promise<number>;
  embed(texts: string[]): Promise<number[][]>;
  health(): Promise<EngineHealth>;
}

type ScriptedResponse = { text: string; toolCalls?: EngineToolCall[] };

/**
 * Deterministic mock engine for development without a GPU/native build. It simulates streaming and
 * token pressure but never pretends to reason. Tests and `--mock` rely on it.
 */
export class MockEngineAdapter implements EngineAdapter {
  readonly kind = 'mock' as const;
  loadedModelId?: string;
  private readonly counter: TokenCounter = new HeuristicTokenCounter();
  private scripts: ScriptedResponse[] = [];
  private index = 0;

  constructor(scripts: ScriptedResponse[] = []) {
    this.scripts = scripts;
  }

  setScripts(scripts: ScriptedResponse[]): void {
    this.scripts = scripts;
    this.index = 0;
  }

  async load(spec: EngineLoadSpec): Promise<void> {
    this.loadedModelId = spec.modelId;
  }

  async unload(): Promise<void> {
    this.loadedModelId = undefined;
  }

  async *chat(request: ChatRequest): AsyncGenerator<ChatChunk> {
    if (!this.loadedModelId) throw new LocaError('ENGINE_UNAVAILABLE', 'Mock engine is not loaded.');
    const response = this.scripts[this.index++] ?? {
      text: `[mock:${this.loadedModelId}] I am a deterministic development engine. I will not invent file contents. Provide tools/evidence to continue.`,
    };
    const chunks = response.text.match(/\S+\s*/g) ?? [response.text];
    for (const chunk of chunks) {
      yield { delta: chunk, done: false };
    }
    yield {
      delta: '',
      done: true,
      ...(response.toolCalls?.length ? { toolCalls: response.toolCalls } : {}),
    };
    void request;
  }

  async tokenize(text: string): Promise<number> {
    return this.counter.count(text);
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => embedHash(text));
  }

  async health(): Promise<EngineHealth> {
    return {
      ok: Boolean(this.loadedModelId),
      kind: 'mock',
      ...(this.loadedModelId ? { modelId: this.loadedModelId } : {}),
      message: this.loadedModelId ? 'Mock engine ready (no inference).' : 'Mock engine idle.',
    };
  }
}

export interface EngineStatus {
  kind: EngineAdapter['kind'];
  loadedModelId?: string;
  tier?: Tier;
  healthy: boolean;
}

/**
 * Residency policy: only one BIG model is resident. SMALL/NANO/EMBEDDER are CPU-only by design and
 * must not compete for VRAM. Loading a second BIG unloads the first explicitly (never silently
 * doubles memory).
 */
export class EngineManager {
  private residentBig?: EngineLoadSpec;
  private residentSmall?: EngineLoadSpec;

  constructor(
    private readonly adapters: {
      embedded?: EngineAdapter;
      server?: EngineAdapter;
      mock?: EngineAdapter;
      remote?: EngineAdapter;
    },
    private readonly options: { mockMode?: boolean } = {},
  ) {}

  adapterFor(spec: EngineLoadSpec): EngineAdapter {
    if (this.options.mockMode) {
      if (!this.adapters.mock) throw new LocaError('ENGINE_UNAVAILABLE', 'Mock adapter is not configured.');
      return this.adapters.mock;
    }
    if (spec.tier === 'big') {
      if (this.adapters.server) return this.adapters.server;
      if (this.adapters.embedded) return this.adapters.embedded;
    }
    if (spec.tier === 'embedder' || spec.tier === 'small' || spec.tier === 'nano') {
      if (this.adapters.embedded) return this.adapters.embedded;
      if (this.adapters.server) return this.adapters.server;
    }
    if (this.adapters.remote) return this.adapters.remote;
    throw new LocaError(
      'ENGINE_UNAVAILABLE',
      'No engine adapter is available. Install a local engine or configure a remote OpenAI-compatible provider.',
    );
  }

  async load(spec: EngineLoadSpec): Promise<{ adapter: EngineAdapter; unloaded?: string }> {
    const adapter = this.adapterFor(spec);
    let unloaded: string | undefined;
    if (spec.tier === 'big') {
      if (this.residentBig && this.residentBig.modelId !== spec.modelId) {
        await adapter.unload();
        unloaded = this.residentBig.modelId;
      }
      this.residentBig = spec;
    } else if (spec.tier === 'small' || spec.tier === 'nano') {
      this.residentSmall = spec;
    }
    if (adapter.loadedModelId && adapter.loadedModelId !== spec.modelId) {
      await adapter.unload();
    }
    await adapter.load(spec);
    return { adapter, ...(unloaded ? { unloaded } : {}) };
  }

  async unloadResident(tier: 'big' | 'small'): Promise<void> {
    const spec = tier === 'big' ? this.residentBig : this.residentSmall;
    if (!spec) return;
    const adapter = this.adapterFor(spec);
    if (adapter.loadedModelId === spec.modelId) await adapter.unload();
    if (tier === 'big') this.residentBig = undefined;
    else this.residentSmall = undefined;
  }

  resident(): { big?: string; small?: string } {
    return {
      ...(this.residentBig ? { big: this.residentBig.modelId } : {}),
      ...(this.residentSmall ? { small: this.residentSmall.modelId } : {}),
    };
  }

  async status(): Promise<EngineStatus[]> {
    const entries: Array<[EngineAdapter | undefined, Tier | undefined]> = [
      [this.adapters.embedded, 'small'],
      [this.adapters.server, 'big'],
      [this.adapters.mock, 'nano'],
      [this.adapters.remote, 'custom'],
    ];
    const out: EngineStatus[] = [];
    for (const [adapter, tier] of entries) {
      if (!adapter) continue;
      const health = await adapter.health();
      out.push({
        kind: adapter.kind,
        ...(adapter.loadedModelId ? { loadedModelId: adapter.loadedModelId } : {}),
        ...(adapter.loadedModelId && tier ? { tier } : {}),
        healthy: health.ok,
      });
    }
    return out;
  }
}
