import { hashString, nowIso } from '../util';

export interface ArtifactRef {
  id: string;
  kind: 'tool-output' | 'diff' | 'log' | 'history' | 'research' | 'compaction';
  label: string;
  contentHash: string;
  bytes: number;
  createdAt: string;
  path?: string;
}

export interface ArtifactSink {
  put(input: { kind: ArtifactRef['kind']; label: string; content: string }): Promise<ArtifactRef>;
  get?(id: string): Promise<string | undefined>;
}

export class MemoryArtifactSink implements ArtifactSink {
  readonly artifacts = new Map<string, string>();
  private readonly refs = new Map<string, ArtifactRef>();

  async put(input: { kind: ArtifactRef['kind']; label: string; content: string }): Promise<ArtifactRef> {
    const contentHash = hashString(input.content);
    const existing = this.refs.get(contentHash);
    if (existing) return existing;
    const ref: ArtifactRef = {
      id: `art_${contentHash}`,
      kind: input.kind,
      label: input.label,
      contentHash,
      bytes: new TextEncoder().encode(input.content).length,
      createdAt: nowIso(),
    };
    this.artifacts.set(ref.id, input.content);
    this.refs.set(contentHash, ref);
    return ref;
  }

  async get(id: string): Promise<string | undefined> {
    return this.artifacts.get(id);
  }
}

export interface MemorySink {
  write(relativePath: string, content: string): Promise<void>;
}

export class MemoryMemorySink implements MemorySink {
  readonly files = new Map<string, string>();
  async write(relativePath: string, content: string): Promise<void> {
    this.files.set(relativePath, content);
  }
}
