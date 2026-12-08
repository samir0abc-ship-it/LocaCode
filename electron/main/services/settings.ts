import fs from 'node:fs/promises';
import path from 'node:path';
import type { EnginePreference, ReasoningMode } from '../../../src/shared/types';

export interface AppSettings {
  version: 1;
  mode: ReasoningMode;
  theme: 'dark' | 'light';
  lastProject?: string;
  hardwareSimulation?: string;
  allowNetworkResearch: boolean;
  terminalTimeoutMs: number;
  maxContextTokens: number;
  remoteProvider?: {
    baseUrl: string;
    model: string;
  };
  enginePreference: EnginePreference;
  /**
   * Send attached screenshots to the model as image content parts. Off by default because a
   * text-only model rejects them; enable after loading a vision-capable model.
   */
  visionEnabled: boolean;
  llamaServer: LlamaServerSettings;
  /**
   * Commands whose text contains any entry are refused before an approval is created. This is a
   * local safety net: it can only block, never auto-approve.
   */
  commandDenyList: string[];
  /** Which downloaded model serves each routing slot. */
  modelRoles?: { big?: string; small?: string };
  /** Optional default mirror for model pulls, passed to the downloader as --mirror. */
  downloadMirror?: string;
  /** Rail behaviour on launch. */
  autoOpenAux?: 'remember' | 'closed' | 'context';
}

/**
 * Local engine settings. `trustedBinary` records the exact llama-server path the user approved, so
 * auto-start never launches a binary that was not approved at least once.
 */
export interface LlamaServerSettings {
  binaryPath?: string;
  modelId?: string;
  port?: number;
  contextSize: number;
  /** -1 means "offload every layer the runtime accepts". */
  gpuLayers: number;
  threads?: number;
  /** Optional multimodal projector (mmproj) for vision-capable local models. */
  mmprojPath?: string;
  autoStart: boolean;
  trustedBinary?: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  version: 1,
  mode: 'balanced',
  theme: 'dark',
  allowNetworkResearch: false,
  terminalTimeoutMs: 120_000,
  maxContextTokens: 8192,
  enginePreference: 'auto',
  visionEnabled: false,
  llamaServer: { contextSize: 8192, gpuLayers: -1, autoStart: false },
  commandDenyList: [],
  autoOpenAux: 'remember',
};

/**
 * Non-secret settings only. API keys and tokens never go here; they are stored through Electron
 * safeStorage (OS keychain) in the main process.
 */
export class SettingsStore {
  private value: AppSettings = { ...DEFAULT_SETTINGS };

  constructor(private readonly file: string) {}

  async load(): Promise<AppSettings> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      this.value = {
        ...DEFAULT_SETTINGS,
        ...parsed,
        version: 1,
        // Nested objects merge so an older settings.json keeps sane engine defaults.
        llamaServer: { ...DEFAULT_SETTINGS.llamaServer, ...(parsed.llamaServer ?? {}) },
      };
    } catch {
      this.value = { ...DEFAULT_SETTINGS };
    }
    return this.get();
  }

  get(): AppSettings {
    return { ...this.value };
  }

  async update(patch: Partial<AppSettings>): Promise<AppSettings> {
    this.value = {
      ...this.value,
      ...patch,
      version: 1,
      llamaServer: { ...this.value.llamaServer, ...(patch.llamaServer ?? {}) },
    };
    await this.save();
    return this.get();
  }

  async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.value, null, 2), 'utf8');
    await fs.rename(tmp, this.file);
  }
}
