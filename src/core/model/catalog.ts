import type { ModelCatalogEntry, OffloadProfile } from '../../shared/types';
import { GENERATED_CATALOG } from './catalog.generated';

/**
 * Curated seed catalog. Only identifiers and artifact metadata verified against the Hugging Face
 * API on 2026-12-07 are included. No download URL is constructed here; the resolver re-queries the
 * registry at pull time and verifies the file, size, license and checksum (when published).
 * `sizeBytes` is evidence from that verification, not a guess.
 */
const CPU_OFFLOAD: OffloadProfile = {
  gpuLayers: 0,
  kvCacheType: 'q8_0',
  moeExpertOffload: false,
  mmap: true,
  mlock: false,
  flashAttention: false,
  batchSize: 256,
  threads: 8,
};

const GPU_OFFLOAD: OffloadProfile = {
  gpuLayers: 'auto',
  kvCacheType: 'q8_0',
  moeExpertOffload: true,
  mmap: true,
  mlock: false,
  flashAttention: true,
  batchSize: 512,
  threads: 8,
};

const VERIFIED = 'Metadata verified against the Hugging Face API on 2026-12-07; pull re-resolves size and checksum.';

const CURATED_CATALOG: ModelCatalogEntry[] = [
  {
    id: 'qwen3-coder-30b-a3b-instruct-q4_k_m',
    displayName: 'Qwen3-Coder 30B-A3B Instruct (Q4_K_M)',
    family: 'Qwen3-Coder',
    source: {
      type: 'huggingface',
      repo: 'unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF',
      file: 'Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf',
      revision: 'main',
      license: 'apache-2.0',
    },
    engine: 'llama-server',
    tier: 'big',
    roles: ['planner', 'coder', 'reviewer', 'tester', 'summarizer'],
    quant: 'Q4_K_M',
    parameterCountB: 30.5,
    activeParameterCountB: 3.3,
    contextWindow: 16384,
    minRamGb: 24,
    minVramGb: 6,
    sizeBytes: 18556689568,
    license: 'apache-2.0',
    offloadProfile: GPU_OFFLOAD,
    installed: false,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    notes: `${VERIFIED} MoE: ~3.3B active parameters. On 8GB VRAM expect expert offload and reduced speed.`,
  },
  {
    id: 'qwen3-4b-instruct-2507-q4_k_m',
    displayName: 'Qwen3 4B Instruct 2507 (Q4_K_M)',
    family: 'Qwen3',
    source: {
      type: 'huggingface',
      repo: 'unsloth/Qwen3-4B-Instruct-2507-GGUF',
      file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
      revision: 'main',
      license: 'apache-2.0',
    },
    engine: 'embedded',
    tier: 'small',
    roles: ['research', 'compactor', 'router', 'summarizer', 'coder'],
    quant: 'Q4_K_M',
    parameterCountB: 4,
    contextWindow: 8192,
    minRamGb: 8,
    minVramGb: 0,
    sizeBytes: 0,
    license: 'apache-2.0',
    offloadProfile: CPU_OFFLOAD,
    installed: false,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    notes: `${VERIFIED} Size is resolved at pull time.`,
  },
  {
    id: 'qwen3-4b-instruct-q4_k_m',
    displayName: 'Qwen3 4B Instruct (Q4_K_M)',
    family: 'Qwen3',
    source: {
      type: 'huggingface',
      repo: 'Qwen/Qwen3-4B-GGUF',
      file: 'Qwen3-4B-Q4_K_M.gguf',
      revision: 'main',
      license: 'apache-2.0',
    },
    engine: 'embedded',
    tier: 'small',
    roles: ['research', 'compactor', 'router', 'summarizer', 'coder'],
    quant: 'Q4_K_M',
    parameterCountB: 4,
    contextWindow: 8192,
    minRamGb: 8,
    minVramGb: 0,
    sizeBytes: 2497280256,
    license: 'apache-2.0',
    offloadProfile: CPU_OFFLOAD,
    installed: false,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    notes: VERIFIED,
  },
  {
    id: 'qwen2.5-3b-instruct-q4_k_m',
    displayName: 'Qwen2.5 3B Instruct (Q4_K_M)',
    family: 'Qwen2.5',
    source: {
      type: 'huggingface',
      repo: 'Qwen/Qwen2.5-3B-Instruct-GGUF',
      file: 'qwen2.5-3b-instruct-q4_k_m.gguf',
      revision: 'main',
      license: 'other',
    },
    engine: 'embedded',
    tier: 'small',
    roles: ['research', 'compactor', 'router', 'summarizer'],
    quant: 'Q4_K_M',
    parameterCountB: 3.1,
    contextWindow: 8192,
    minRamGb: 6,
    minVramGb: 0,
    sizeBytes: 2104932768,
    license: 'other',
    offloadProfile: CPU_OFFLOAD,
    installed: false,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    notes: `${VERIFIED} Upstream license is "other"; review the model card before redistribution.`,
  },
  {
    id: 'qwen2.5-0.5b-instruct-q4_k_m',
    displayName: 'Qwen2.5 0.5B Instruct (Q4_K_M)',
    family: 'Qwen2.5',
    source: {
      type: 'huggingface',
      repo: 'Qwen/Qwen2.5-0.5B-Instruct-GGUF',
      file: 'qwen2.5-0.5b-instruct-q4_k_m.gguf',
      revision: 'main',
      license: 'apache-2.0',
    },
    engine: 'embedded',
    tier: 'nano',
    roles: ['router', 'summarizer', 'research', 'compactor'],
    quant: 'Q4_K_M',
    parameterCountB: 0.5,
    contextWindow: 4096,
    minRamGb: 2,
    minVramGb: 0,
    sizeBytes: 491400032,
    license: 'apache-2.0',
    offloadProfile: CPU_OFFLOAD,
    installed: false,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    notes: `${VERIFIED} Dev/CI smoke model; not suitable for serious code generation.`,
  },
  {
    id: 'bge-small-en-v1.5-q8_0',
    displayName: 'BGE Small EN v1.5 (Q8_0, CPU embeddings)',
    family: 'BGE',
    source: {
      type: 'huggingface',
      repo: 'CompendiumLabs/bge-small-en-v1.5-gguf',
      file: 'bge-small-en-v1.5-q8_0.gguf',
      revision: 'main',
      license: 'mit',
    },
    engine: 'embedded',
    tier: 'embedder',
    roles: ['embeddings'],
    quant: 'Q8_0',
    parameterCountB: 0.033,
    contextWindow: 512,
    minRamGb: 1,
    minVramGb: 0,
    sizeBytes: 36806944,
    license: 'mit',
    offloadProfile: { ...CPU_OFFLOAD, batchSize: 128, threads: 4 },
    installed: false,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    notes: VERIFIED,
  },
];

/**
 * Full seed catalog: curated benchmark entries plus the generated, API-verified open-weight
 * catalog (80+ small/big models from scripts/generate-catalog.ts).
 */
export const SEED_CATALOG: ModelCatalogEntry[] = [...CURATED_CATALOG, ...GENERATED_CATALOG];

export function getSeedEntry(id: string): ModelCatalogEntry | undefined {
  return SEED_CATALOG.find((entry) => entry.id === id);
}

/** Exact console command that downloads a catalog entry. */
export function downloadCommandFor(entry: Pick<ModelCatalogEntry, 'source'>): string {
  if (entry.source.type === 'huggingface' && entry.source.repo) {
    return `/model pull ${entry.source.repo}${entry.source.file ? `:${entry.source.file}` : ''}`;
  }
  if (entry.source.type === 'direct' && entry.source.url) return `/model pull ${entry.source.url}`;
  if (entry.source.type === 'local' && entry.source.path) return `/model import "${entry.source.path}"`;
  return '';
}

export function cloneCatalog(entries: ModelCatalogEntry[]): ModelCatalogEntry[] {
  return entries.map((entry) => ({
    ...entry,
    roles: [...entry.roles],
    source: { ...entry.source },
    offloadProfile: { ...entry.offloadProfile },
  }));
}

/** Suggested quant ladder used for fit warnings. Ordered from largest to smallest. */
export const QUANT_LADDER = ['Q8_0', 'Q6_K', 'Q5_K_M', 'Q4_K_M', 'Q4_K_S', 'Q3_K_M', 'Q3_K_S', 'Q2_K'] as const;

export function smallerQuants(quant: string): string[] {
  const index = QUANT_LADDER.indexOf(quant as (typeof QUANT_LADDER)[number]);
  if (index < 0) return QUANT_LADDER.slice(3).map(String);
  return QUANT_LADDER.slice(index + 1).map(String);
}
