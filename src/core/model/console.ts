import { LocaError } from '../errors';
import { nowIso } from '../util';
import type {
  FitVerdict,
  GgufSummary,
  HardwareProfile,
  ModelCandidate,
  ModelCatalogEntry,
  ModelRole,
  ModelSource,
  Tier,
} from '../../shared/types';
import { checkFit } from './fit';
import { cloneCatalog, getSeedEntry, SEED_CATALOG } from './catalog';
import { describeSource, type ModelCommand, type ModelPullFlags } from './command';

export interface ResolvedArtifact {
  source: ModelSource;
  fileName: string;
  sizeBytes: number;
  sha256?: string;
  license?: string;
  downloadUrl: string;
  mirrors?: string[];
  parameterCountB?: number;
  activeParameterCountB?: number;
  contextWindow?: number;
  quant?: string;
  metadata?: GgufSummary;
}

export interface PulledArtifact {
  localPath: string;
  sizeBytes: number;
  sha256?: string;
  sha256Verified: boolean;
  metadata?: GgufSummary;
}

export interface ModelResolver {
  search(query: string, limit: number): Promise<ModelCandidate[]>;
  resolve(source: string, flags: ModelPullFlags): Promise<ResolvedArtifact>;
}

export interface ModelDownloader {
  pull(artifact: ResolvedArtifact, options: { mirror?: string; signal?: AbortSignal }): Promise<PulledArtifact>;
  importLocal(path: string): Promise<PulledArtifact & { metadata?: GgufSummary }>;
  probeLocal(path: string): Promise<PulledArtifact & { metadata?: GgufSummary }>;
  remove(localPath: string): Promise<void>;
  verify(entry: ModelCatalogEntry): Promise<{ ok: boolean; messages: string[] }>;
}

export interface CatalogRepository {
  list(): ModelCatalogEntry[];
  get(id: string): ModelCatalogEntry | undefined;
  upsert(entry: ModelCatalogEntry): void;
  remove(id: string): void;
  save(): Promise<void>;
}

export class MemoryCatalogRepository implements CatalogRepository {
  private entries: ModelCatalogEntry[] = cloneCatalog(SEED_CATALOG);
  list(): ModelCatalogEntry[] {
    return this.entries;
  }
  get(id: string): ModelCatalogEntry | undefined {
    return this.entries.find((entry) => entry.id === id);
  }
  upsert(entry: ModelCatalogEntry): void {
    const index = this.entries.findIndex((item) => item.id === entry.id);
    if (index >= 0) this.entries[index] = entry;
    else this.entries.push(entry);
  }
  remove(id: string): void {
    this.entries = this.entries.filter((entry) => entry.id !== id);
  }
  async save(): Promise<void> {
    /* in-memory */
  }
}

export interface ModelConsoleResult {
  ok: boolean;
  command: ModelCommand['kind'];
  lines: string[];
  data?: unknown;
  requiresForce?: boolean;
  approvalRequired?: boolean;
  fit?: FitVerdict;
}

export interface ModelConsoleOptions {
  hardware: HardwareProfile;
  resolver: ModelResolver;
  downloader: ModelDownloader;
  catalog: CatalogRepository;
  recommendedIds?: string[];
  maxBigContext?: number;
}

const TIER_DEFAULT_CONTEXT: Record<Tier, number> = {
  big: 16384,
  small: 8192,
  nano: 4096,
  embedder: 512,
  custom: 8192,
};

const DEFAULT_ROLES: Record<Tier, ModelRole[]> = {
  big: ['planner', 'coder', 'reviewer', 'tester', 'summarizer'],
  small: ['research', 'compactor', 'router', 'summarizer', 'coder'],
  nano: ['router', 'summarizer'],
  embedder: ['embeddings'],
  custom: ['coder'],
};

export function inferTier(parameterCountB: number, roles: ModelRole[] = []): Tier {
  if (roles.includes('embeddings')) return 'embedder';
  if (parameterCountB >= 20) return 'big';
  if (parameterCountB >= 1.5) return 'small';
  return 'nano';
}

export function inferParametersFromName(name: string): { total?: number; active?: number } {
  const moe = /\bA(\d+(?:\.\d+)?)B\b/i.exec(name);
  const total = /\b(\d+(?:\.\d+)?)B\b/i.exec(name.replace(/\bA\d+(?:\.\d+)?B\b/i, ''));
  const activeFromName = moe ? Number(moe[1]) : undefined;
  return {
    ...(total ? { total: Number(total[1]) } : {}),
    ...(activeFromName ? { active: activeFromName } : {}),
  };
}

function slug(input: string): string {
  return input
    .toLowerCase()
    .replace(/\.gguf$/i, '')
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function resolvedPathKey(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function inferredQuantFromName(fileName: string): string | undefined {
  const match = /(?:^|[-_.])((?:I?Q\d(?:_[A-Z0-9]+)*)|BF16|F16|FP16|F32)(?:\.gguf)$/i.exec(fileName);
  return match?.[1]?.toUpperCase();
}

function uniqueId(base: string, catalog: CatalogRepository): string {
  let id = base;
  let i = 2;
  while (catalog.get(id)) {
    id = `${base}-${i}`;
    i++;
  }
  return id;
}

export class ModelConsole {
  private readonly options: ModelConsoleOptions;

  constructor(options: ModelConsoleOptions) {
    this.options = options;
  }

  async execute(command: ModelCommand): Promise<ModelConsoleResult> {
    switch (command.kind) {
      case 'recommend':
        return this.recommend();
      case 'search':
        return this.search(command.query, command.limit);
      case 'pull':
        return this.pull(command.source, command.flags);
      case 'import':
        return this.import(command.path, command.flags);
      case 'list':
        return this.list();
      case 'info':
        return this.info(command.id);
      case 'assign':
        return this.assign(command.id, command.tier, command.roles);
      case 'remove':
        return this.remove(command.id);
      case 'verify':
        return this.verify(command.id);
      case 'doctor':
        return this.doctor(command.id);
      default:
        throw new LocaError('VALIDATION', 'Unsupported model command.');
    }
  }

  private recommend(): ModelConsoleResult {
    const { hardware } = this.options;
    const vram = hardware.gpus.length ? Math.max(...hardware.gpus.map((g) => g.vramGb)) : 0;
    const bigId = this.options.recommendedIds?.[0] ?? SEED_CATALOG.find((e) => e.tier === 'big')?.id;
    const smallId = this.options.recommendedIds?.[1] ?? SEED_CATALOG.find((e) => e.tier === 'small')?.id;
    const lines = [
      `Hardware: ${hardware.cpuCores} cores · ${hardware.ramGb}GB RAM · ${vram ? `${vram}GB VRAM` : 'no GPU'} · ${hardware.diskFreeGb.toFixed(0)}GB free`,
      hardware.ramGb >= 24 && vram >= 6
        ? 'Recommended: BIG (30B MoE, expert offload) + SMALL resident on CPU.'
        : hardware.ramGb >= 12
          ? 'Recommended: SMALL (4B class) on CPU. BIG is not a good fit for this machine.'
          : 'Recommended: NANO locally, plus a remote OpenAI-compatible provider for real work.',
    ];
    if (hardware.ramGb >= 24 && vram >= 6 && bigId) lines.push(`BIG candidate: ${bigId}`);
    if (smallId) lines.push(`SMALL candidate: ${smallId}`);
    lines.push('Use /model pull <owner/repo> to install, or /model search <query> to explore.');
    return {
      ok: true,
      command: 'recommend',
      lines,
      data: {
        tier: hardware.ramGb >= 24 && vram >= 6 ? 'big' : hardware.ramGb >= 12 ? 'small' : 'nano',
        bigId,
        smallId,
      },
    };
  }

  private async search(query: string, limit: number): Promise<ModelConsoleResult> {
    const candidates = await this.options.resolver.search(query, limit);
    const enriched = candidates.map((candidate) => ({
      ...candidate,
      fits: candidate.sizeBytes
        ? checkFit({
            hardware: this.options.hardware,
            parameterCountB: inferParametersFromName(candidate.displayName).total ?? 4,
            quant: candidate.quant ?? 'Q4_K_M',
            sizeBytes: candidate.sizeBytes,
            contextWindow: 8192,
            engine: 'llama-server',
          })
        : undefined,
    }));
    const lines = enriched.length
      ? enriched.map((candidate) => {
          const size = candidate.sizeBytes ? `${(candidate.sizeBytes / 1e9).toFixed(1)}GB` : 'size unknown';
          const fit = candidate.fits ? (candidate.fits.compatible ? 'fits' : 'needs --force') : 'fit unknown';
          return `${candidate.id} · ${candidate.displayName} · ${size} · ${candidate.quant ?? 'quant unknown'} · ${fit}`;
        })
      : [`No GGUF results for "${query}".`];
    lines.push('Pull with /model pull <owner/repo:file.gguf>. Names are resolved from the registry; nothing is guessed.');
    return { ok: true, command: 'search', lines, data: enriched };
  }

  private async pull(source: string, flags: ModelPullFlags): Promise<ModelConsoleResult> {
    const described = describeSource(source);
    if (described.type === 'local') return this.import(source, flags);
    const resolved = await this.options.resolver.resolve(source, flags);
    return this.installResolved(resolved, flags, source);
  }

  private async installResolved(
    resolved: ResolvedArtifact,
    flags: ModelPullFlags,
    sourceLabel: string,
  ): Promise<ModelConsoleResult> {
    const inferred = inferParametersFromName(resolved.fileName);
    const parameterCountB = resolved.parameterCountB ?? inferred.total;
    if (!parameterCountB) {
      return {
        ok: false,
        command: 'pull',
        lines: [
          `Cannot determine parameter count for ${resolved.fileName} before download, so RAM/VRAM fit cannot be estimated safely.`,
          'Choose a file whose name includes the parameter size (e.g. "-4B-"), or import it manually after checking.',
        ],
      };
    }
    const tier = flags.tier ?? inferTier(parameterCountB, flags.roles ?? []);
    const roles = flags.roles ?? DEFAULT_ROLES[tier];
    const contextWindow = Math.min(
      flags.contextWindow ?? TIER_DEFAULT_CONTEXT[tier],
      resolved.contextWindow ?? TIER_DEFAULT_CONTEXT[tier],
    );
    const engine =
      flags.engine === 'embedded' || flags.engine === 'llama-server'
        ? flags.engine
        : tier === 'big'
          ? 'llama-server'
          : 'embedded';
    const quant = (flags.quant ?? resolved.quant ?? 'Q4_K_M').toUpperCase();
    const active = resolved.activeParameterCountB ?? inferred.active;

    const fit = checkFit({
      hardware: this.options.hardware,
      parameterCountB,
      activeParameterCountB: active,
      quant,
      sizeBytes: resolved.sizeBytes,
      contextWindow,
      engine,
      layerCount: resolved.metadata?.layerCount,
    });

    if (!fit.compatible && !flags.force) {
      return {
        ok: false,
        command: 'pull',
        requiresForce: true,
        fit,
        lines: [
          `Hardware fit check failed for ${resolved.fileName} (${sourceLabel}).`,
          ...fit.issues.map((issue) => `• [${issue.severity}] ${issue.message}${issue.suggestion ? ` — ${issue.suggestion}` : ''}`),
          'No download was started. Re-run with --force only if you accept the risk; it will not be auto-loaded.',
        ],
      };
    }

    const pulled = await this.options.downloader.pull(resolved, {
      ...(flags.mirror ? { mirror: flags.mirror } : {}),
    });
    const metadata = pulled.metadata ?? resolved.metadata;
    const now = nowIso();
    const id = uniqueId(
      slug(`${resolved.fileName.replace(/\.gguf$/i, '')}`),
      this.options.catalog,
    );
    const entry: ModelCatalogEntry = {
      id,
      displayName: resolved.fileName.replace(/\.gguf$/i, '').replace(/[-_]/g, ' '),
      family: resolved.source.repo?.split('/')[1] ?? 'custom',
      source: resolved.source,
      engine,
      tier,
      roles,
      quant,
      parameterCountB: metadata?.parameterCount ? metadata.parameterCount / 1e9 : parameterCountB,
      ...(active ? { activeParameterCountB: active } : {}),
      contextWindow,
      minRamGb: flags.force ? 0 : fit.estimatedRamGb,
      minVramGb: 0,
      sizeBytes: pulled.sizeBytes || resolved.sizeBytes,
      ...(pulled.sha256 ?? resolved.sha256 ? { sha256: pulled.sha256 ?? resolved.sha256 } : {}),
      ...(resolved.license ? { license: resolved.license } : {}),
      offloadProfile: fit.offloadProfile,
      installed: true,
      localPath: pulled.localPath,
      ...(metadata ? { metadata } : {}),
      createdAt: now,
      updatedAt: now,
      notes: flags.force && !fit.compatible ? 'Installed with --force despite failed fit check; disabled for auto-load.' : undefined,
    };
    this.options.catalog.upsert(entry);
    await this.options.catalog.save();

    const lines = [
      `Installed ${entry.displayName} as ${entry.id}.`,
      `Tier: ${entry.tier} · Roles: ${entry.roles.join(', ')} · Engine: ${entry.engine} · Context: ${entry.contextWindow}`,
      `Checksum: ${pulled.sha256Verified ? 'verified' : 'not published by source — recorded as unverified'}`,
    ];
    if (!fit.compatible) lines.push('WARNING: fit check failed; the model is installed but marked incompatible and will not auto-load.');
    if (fit.issues.some((issue) => issue.severity === 'warning')) {
      lines.push(...fit.issues.filter((issue) => issue.severity === 'warning').map((issue) => `• ${issue.message}`));
    }
    return { ok: true, command: 'pull', lines, fit, data: entry };
  }

  private async import(localPath: string, flags: ModelPullFlags): Promise<ModelConsoleResult> {
    const result = await this.options.downloader.importLocal(localPath);
    const metadata = result.metadata;
    const fileName = localPath.split(/[\\/]/).pop() ?? localPath;
    const inferred = inferParametersFromName(fileName);
    const parameterCountB = metadata?.parameterCount ? metadata.parameterCount / 1e9 : inferred.total;
    if (!parameterCountB) {
      return {
        ok: false,
        command: 'import',
        lines: [
          `Imported file ${fileName}, but its parameter count is unknown (no GGUF metadata and no size in the filename).`,
          'Re-run with an explicit tier via --tier, or rename is not recommended — use /model assign after inspection.',
        ],
      };
    }
    const tier = flags.tier ?? inferTier(parameterCountB, flags.roles ?? []);
    const roles = flags.roles ?? DEFAULT_ROLES[tier];
    const contextWindow = Math.min(
      flags.contextWindow ?? TIER_DEFAULT_CONTEXT[tier],
      metadata?.contextLength ?? TIER_DEFAULT_CONTEXT[tier],
    );
    const fit = checkFit({
      hardware: this.options.hardware,
      parameterCountB,
      activeParameterCountB: metadata?.activeParameterCount ? metadata.activeParameterCount / 1e9 : inferred.active,
      quant: flags.quant ?? metadata?.quantization ?? 'Q4_K_M',
      sizeBytes: result.sizeBytes,
      contextWindow,
      engine: tier === 'big' ? 'llama-server' : 'embedded',
      layerCount: metadata?.layerCount,
    });
    if (!fit.compatible && !flags.force) {
      return {
        ok: false,
        command: 'import',
        requiresForce: true,
        fit,
        lines: [
          `Hardware fit check failed for ${fileName}. Import was not registered.`,
          ...fit.issues.map((issue) => `• [${issue.severity}] ${issue.message}`),
          'Re-run with --force to register anyway (marked incompatible, never auto-loaded).',
        ],
      };
    }
    const now = nowIso();
    const id = uniqueId(slug(fileName), this.options.catalog);
    const entry: ModelCatalogEntry = {
      id,
      displayName: fileName.replace(/\.gguf$/i, '').replace(/[-_]/g, ' '),
      family: 'imported',
      source: { type: 'local', path: result.localPath, license: undefined },
      engine: flags.engine === 'embedded' || flags.engine === 'llama-server' ? flags.engine : tier === 'big' ? 'llama-server' : 'embedded',
      tier,
      roles,
      quant: flags.quant ?? metadata?.quantization ?? 'unknown',
      parameterCountB,
      ...(metadata?.activeParameterCount ? { activeParameterCountB: metadata.activeParameterCount / 1e9 } : {}),
      contextWindow,
      minRamGb: 0,
      minVramGb: 0,
      sizeBytes: result.sizeBytes,
      ...(result.sha256 ? { sha256: result.sha256 } : {}),
      offloadProfile: fit.offloadProfile,
      installed: true,
      localPath: result.localPath,
      ...(metadata ? { metadata } : {}),
      createdAt: now,
      updatedAt: now,
      notes: 'Imported local GGUF. License is unknown; verify before redistribution.',
    };
    this.options.catalog.upsert(entry);
    await this.options.catalog.save();
    return {
      ok: true,
      command: 'import',
      lines: [
        `Imported ${entry.displayName} as ${entry.id}.`,
        `Tier: ${entry.tier} · Roles: ${entry.roles.join(', ')} · Context: ${entry.contextWindow}`,
        result.sha256 ? `SHA-256: ${result.sha256}` : 'No checksum recorded.',
        'License unknown for local imports; verify before redistribution.',
      ],
      fit,
      data: entry,
    };
  }

  /**
   * Connects a GGUF that already exists on this device (no copy, no hash of multi-GB weights).
   * Existing local files are registered even when the hardware fit is tight, with a note.
   */
  async connectLocal(localPath: string): Promise<ModelConsoleResult> {
    const probed = await this.options.downloader.probeLocal(localPath);
    const resolvedPath = probed.localPath;
    const existing = this.options.catalog
      .list()
      .find((entry) => entry.localPath && resolvedPathKey(entry.localPath) === resolvedPathKey(resolvedPath));
    if (existing) {
      if (!existing.installed) {
        existing.installed = true;
        existing.updatedAt = nowIso();
        this.options.catalog.upsert(existing);
        await this.options.catalog.save();
      }
      return { ok: true, command: 'import', lines: [`Already connected: ${existing.displayName}.`], data: existing };
    }
    const metadata = probed.metadata;
    const fileName = resolvedPath.split(/[\\/]/).pop() ?? resolvedPath;
    const inferred = inferParametersFromName(fileName);
    const metadataParams = metadata?.parameterCount ? metadata.parameterCount / 1e9 : undefined;
    // Estimate cautiously from file size when neither metadata nor the file name carries the size.
    const sizeEstimateB = probed.sizeBytes > 0 ? Math.round((probed.sizeBytes / 1e9 / 0.65) * 10) / 10 : undefined;
    const parameterCountB = metadataParams ?? inferred.total ?? sizeEstimateB ?? 4;
    const tier = inferTier(parameterCountB);
    const roles = DEFAULT_ROLES[tier];
    const quant = metadata?.quantization ?? inferredQuantFromName(fileName) ?? 'unknown';
    const contextWindow = Math.min(metadata?.contextLength ?? TIER_DEFAULT_CONTEXT[tier], TIER_DEFAULT_CONTEXT[tier]);
    const engine = tier === 'big' ? 'llama-server' : 'embedded';
    const fit = checkFit({
      hardware: this.options.hardware,
      parameterCountB,
      activeParameterCountB: metadata?.activeParameterCount ? metadata.activeParameterCount / 1e9 : inferred.active,
      quant,
      sizeBytes: probed.sizeBytes,
      contextWindow,
      engine,
      layerCount: metadata?.layerCount,
    });
    const now = nowIso();
    const id = uniqueId(slug(fileName), this.options.catalog);
    const entry: ModelCatalogEntry = {
      id,
      displayName: fileName.replace(/\.gguf$/i, '').replace(/[-_]/g, ' '),
      family: 'local',
      source: { type: 'local', path: resolvedPath },
      engine,
      tier,
      roles,
      quant,
      parameterCountB,
      ...(metadata?.activeParameterCount ? { activeParameterCountB: metadata.activeParameterCount / 1e9 } : {}),
      contextWindow,
      minRamGb: 0,
      minVramGb: 0,
      sizeBytes: probed.sizeBytes,
      offloadProfile: fit.offloadProfile,
      installed: true,
      localPath: resolvedPath,
      ...(metadata ? { metadata } : {}),
      createdAt: now,
      updatedAt: now,
      notes: fit.compatible
        ? 'Connected from an existing local GGUF file on this device. Checksum not computed.'
        : `Connected from an existing local GGUF file. Fit warning: ${fit.issues.filter((issue) => issue.severity !== 'info').map((issue) => issue.message).join(' ')}`,
    };
    this.options.catalog.upsert(entry);
    await this.options.catalog.save();
    return {
      ok: true,
      command: 'import',
      lines: [
        `Connected existing local model: ${entry.displayName} (${entry.tier}).`,
        `Path: ${resolvedPath}`,
      ],
      fit,
      data: entry,
    };
  }

  private list(): ModelConsoleResult {
    const entries = this.options.catalog.list();
    const installed = entries.filter((entry) => entry.installed);
    const lines = [
      `${installed.length} installed / ${entries.length} catalog entries`,
      ...entries.map(
        (entry) =>
          `${entry.installed ? '●' : '○'} ${entry.id} · ${entry.tier} · ${entry.roles.join(',')} · ${entry.engine}`,
      ),
    ];
    return { ok: true, command: 'list', lines, data: entries };
  }

  private info(id: string): ModelConsoleResult {
    const entry = this.options.catalog.get(id) ?? getSeedEntry(id);
    if (!entry) throw new LocaError('NOT_FOUND', `Unknown model id "${id}". Use /model list.`);
    return {
      ok: true,
      command: 'info',
      lines: [
        `${entry.displayName} (${entry.id})`,
        `Source: ${entry.source.repo ?? entry.source.path ?? entry.source.url}${entry.source.file ? `:${entry.source.file}` : ''}`,
        `Tier: ${entry.tier} · Roles: ${entry.roles.join(', ')} · Engine: ${entry.engine}`,
        `Parameters: ${entry.parameterCountB}B${entry.activeParameterCountB ? ` (≈${entry.activeParameterCountB}B active)` : ''} · Quant: ${entry.quant}`,
        `Context: ${entry.contextWindow} · Size: ${entry.sizeBytes ? `${(entry.sizeBytes / 1e9).toFixed(2)}GB` : 'resolved at pull'}`,
        `Installed: ${entry.installed ? 'yes' : 'no'}${entry.localPath ? ` · ${entry.localPath}` : ''}`,
        `License: ${entry.license ?? 'unknown'}`,
        `Offload: gpuLayers=${entry.offloadProfile.gpuLayers} kv=${entry.offloadProfile.kvCacheType} moeExpertOffload=${entry.offloadProfile.moeExpertOffload}`,
        ...(entry.notes ? [`Notes: ${entry.notes}`] : []),
      ],
      data: entry,
    };
  }

  private assign(id: string, tier: Tier | undefined, roles: ModelRole[] | undefined): ModelConsoleResult {
    const entry = this.options.catalog.get(id);
    if (!entry) throw new LocaError('NOT_FOUND', `Unknown model id "${id}". Use /model list.`);
    if (tier) entry.tier = tier;
    if (roles) {
      if (roles.length === 0) throw new LocaError('VALIDATION', 'At least one role is required.');
      entry.roles = Array.from(new Set(roles));
    }
    if (entry.tier === 'embedder' && !entry.roles.includes('embeddings')) {
      entry.roles = ['embeddings'];
    }
    if (entry.tier !== 'embedder' && entry.roles.includes('embeddings') && entry.roles.length > 1) {
      entry.roles = entry.roles.filter((role) => role !== 'embeddings');
    }
    entry.updatedAt = nowIso();
    this.options.catalog.upsert(entry);
    void this.options.catalog.save();
    return {
      ok: true,
      command: 'assign',
      lines: [
        `Assigned ${entry.id}: tier=${entry.tier} roles=${entry.roles.join(',')}.`,
        ...(entry.tier === 'nano' && entry.roles.includes('coder')
          ? ['Warning: NANO as coder is allowed but not recommended; verification/escalation will be strict.']
          : []),
      ],
      data: entry,
    };
  }

  private async remove(id: string): Promise<ModelConsoleResult> {
    const entry = this.options.catalog.get(id);
    if (!entry) throw new LocaError('NOT_FOUND', `Unknown model id "${id}".`);
    if (entry.installed && entry.localPath) {
      await this.options.downloader.remove(entry.localPath);
    }
    this.options.catalog.remove(id);
    await this.options.catalog.save();
    return { ok: true, command: 'remove', lines: [`Removed ${id}${entry.installed ? ' and its local file' : ''}.`] };
  }

  private async verify(id: string): Promise<ModelConsoleResult> {
    const entry = this.options.catalog.get(id);
    if (!entry) throw new LocaError('NOT_FOUND', `Unknown model id "${id}".`);
    const result = await this.options.downloader.verify(entry);
    return { ok: result.ok, command: 'verify', lines: result.messages, data: result };
  }

  private doctor(id?: string): ModelConsoleResult {
    const { hardware } = this.options;
    const entries = id ? [this.options.catalog.get(id)].filter(Boolean) as ModelCatalogEntry[] : this.options.catalog.list();
    if (id && entries.length === 0) throw new LocaError('NOT_FOUND', `Unknown model id "${id}".`);
    const lines = [
      `Hardware: ${hardware.ramGb}GB RAM, ${hardware.diskFreeGb.toFixed(0)}GB free, ${hardware.gpus.length} GPU(s).`,
    ];
    for (const entry of entries.filter((e) => e.installed)) {
      const fit = checkFit({
        hardware,
        parameterCountB: entry.parameterCountB,
        activeParameterCountB: entry.activeParameterCountB,
        quant: entry.quant,
        sizeBytes: entry.sizeBytes,
        contextWindow: entry.contextWindow,
        engine: entry.engine,
        layerCount: entry.metadata?.layerCount,
      });
      lines.push(
        `${entry.id}: ${fit.compatible ? 'fits' : 'does not fit'} · ~${fit.estimatedRamGb}GB RAM / ~${fit.estimatedVramGb}GB VRAM`,
      );
      lines.push(...fit.issues.map((issue) => `  [${issue.severity}] ${issue.message}`));
    }
    if (!entries.some((entry) => entry.installed)) {
      lines.push('No installed models. Pull a recommended model or configure a remote provider.');
    }
    return { ok: true, command: 'doctor', lines };
  }
}
