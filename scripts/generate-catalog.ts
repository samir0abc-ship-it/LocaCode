#!/usr/bin/env tsx
/**
 * Generates the extended open-weight GGUF catalog from the Hugging Face API.
 *
 * Nothing is guessed: repo ids come from a curated candidate list plus a popularity search, and
 * file name, size, SHA-256 and license are read from the Hugging Face API for each entry.
 * Repos that are gated, missing, or have no single-file quant are skipped and reported.
 *
 *   npm run catalog:generate            (target: 80 entries)
 *   npm run catalog:generate -- --target 75
 *
 * Output: src/core/model/catalog.generated.ts (imported by src/core/model/catalog.ts).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import type { LlamaQuant, ModelCatalogEntry, ModelRole, OffloadProfile, Tier } from '../src/shared/types';

const HF_API = 'https://huggingface.co/api';
const USER_AGENT = 'LocaCode/0.1 catalog-builder (+local; no telemetry)';
const outFile = path.join(process.cwd(), 'src', 'core', 'model', 'catalog.generated.ts');
const targetArg = process.argv.indexOf('--target');
const TARGET = targetArg >= 0 ? Number(process.argv[targetArg + 1]) : 92;

/**
 * Models released in November/December 2026 that the user asked to feature.
 * Overrides are only used where a model name/card carries the parameter count or a non-standard
 * quant (ternary, PTQ1_0, BF16); file names, sizes, SHA-256 and licenses still come from the API.
 */
interface RepoOverride {
  file?: string;
  quant?: string;
  params?: number;
  active?: number;
  contextWindow?: number;
  displayName?: string;
  note?: string;
}

const REPO_OVERRIDES: Record<string, RepoOverride> = {
  'LoyalAI/loyal-6gb': {
    file: 'loyal-6gb.gguf',
    quant: 'TERNARY',
    params: 27,
    displayName: 'Loyal 6GB (27B ternary)',
    note: 'Loyal 6GB (Dec 2026): 27B ternary model in one 6.16GB GGUF, 262K context, thinking and tool calls.',
  },
  'unsloth/Inkling-2-Mini-GGUF': {
    file: 'Inkling-2-Mini-UD-Q4_K_M.gguf',
    quant: 'Q4_K_M',
    params: 26.4,
    displayName: 'Inkling 2 Mini (UD-Q4_K_M)',
    note: 'Inkling 2 Mini (Nov 2026), the base model of Neutrino-2.',
  },
  'AtomicChat/Ternary-Bonsai-2.5-27B-Loop4-GGUF': {
    file: 'Ternary-Bonsai-2.5-27B-Loop4-PTQ1_0.gguf',
    quant: 'PTQ1_0',
    params: 27,
    displayName: 'Ternary Bonsai 2.5 27B Loop4 (PTQ1_0)',
    note: 'Nov 2026 Loop4 model: revisits four middle layers once per token. Needs the PrismML llama.cpp build for PTQ1_0.',
  },
  'ggml-org/Muse-Glimmer-1.5-30B-GGUF': {
    file: 'Muse-Glimmer-1.5-30B-Q4_K_M.gguf',
    quant: 'Q4_K_M',
    params: 30,
    displayName: 'Muse Glimmer 1.5 30B (Q4_K_M)',
    note: 'Muse Glimmer 1.5 30B (Dec 2026), ggml-org conversion.',
  },
  'nvidia/NVIDIA-Nemotron-Labs-Dory2.0-4B-GGUF': {
    file: 'NVIDIA-Nemotron-Labs-Dory2.0-4B-BF16.gguf',
    quant: 'BF16',
    params: 4,
    displayName: 'NVIDIA Nemotron Labs Dory 2.0 4B (BF16, official)',
    note: 'NVIDIA official GGUF (Dec 2026). Dory 2.0 is the new looped/recurrent-depth Nemotron Labs model.',
  },
  'maternion/Nemotron-Labs-Dory2.0-4B-GGUF': {
    file: 'NVIDIA-Nemotron-Labs-Dory2.0-4B-Q4_K_M.gguf',
    quant: 'Q4_K_M',
    params: 4,
    displayName: 'NVIDIA Nemotron Labs Dory 2.0 4B (Q4_K_M)',
    note: 'Quantized (Q4_K_M) conversion of NVIDIA Nemotron Labs Dory 2.0 4B (Dec 2026 looped model).',
  },
  'sensenova/SenseNova-Loop-9B-GGUF': {
    file: 'SenseNova-Loop-9B-Q4_K_M.gguf',
    quant: 'Q4_K_M',
    params: 9,
    displayName: 'SenseNova Loop 9B (Q4_K_M)',
    note: 'SenseNova Loop 9B (Nov 2026), official GGUF.',
  },
};

/** Curated well-known open-weight GGUF repositories (small and big), newest releases first. */
const CURATED_REPOS = [
  'LoyalAI/loyal-6gb',
  'ggml-org/Muse-Glimmer-1.5-30B-GGUF',
  'nvidia/NVIDIA-Nemotron-Labs-Dory2.0-4B-GGUF',
  'maternion/Nemotron-Labs-Dory2.0-4B-GGUF',
  'AtomicChat/Ternary-Bonsai-2.5-27B-Loop4-GGUF',
  'sensenova/SenseNova-Loop-9B-GGUF',
  'unsloth/Inkling-2-Mini-GGUF',
  'mradermacher/LFM3-1.7B-Looped-GGUF',
  'LiquidAI/LFM3-1.7B-GGUF',
  'unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF',
  'unsloth/Qwen3-4B-Instruct-2507-GGUF',
  'Qwen/Qwen3-4B-GGUF',
  'Qwen/Qwen2.5-3B-Instruct-GGUF',
  'Qwen/Qwen2.5-0.5B-Instruct-GGUF',
  'Qwen/Qwen3-8B-GGUF',
  'Qwen/Qwen3-14B-GGUF',
  'Qwen/Qwen3-30B-A3B-GGUF',
  'Qwen/Qwen2.5-7B-Instruct-GGUF',
  'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF',
  'Qwen/Qwen2.5-Coder-14B-Instruct-GGUF',
  'Qwen/Qwen3-Coder-30B-A3B-Instruct-GGUF',
  'unsloth/Qwen3-8B-GGUF',
  'unsloth/Qwen3-14B-GGUF',
  'unsloth/Qwen3-30B-A3B-GGUF',
  'unsloth/Qwen3-32B-GGUF',
  'unsloth/Qwen2.5-Coder-7B-Instruct-GGUF',
  'unsloth/Qwen2.5-Coder-14B-Instruct-GGUF',
  'unsloth/Qwen2.5-Coder-32B-Instruct-GGUF',
  'unsloth/Qwen2.5-7B-Instruct-GGUF',
  'unsloth/Qwen2.5-14B-Instruct-GGUF',
  'bartowski/Meta-Llama-3.1-8B-Instruct-GGUF',
  'bartowski/Llama-3.2-3B-Instruct-GGUF',
  'bartowski/Llama-3.2-1B-Instruct-GGUF',
  'bartowski/Mistral-7B-Instruct-v0.3-GGUF',
  'bartowski/Mistral-Nemo-Instruct-2407-GGUF',
  'bartowski/gemma-2-9b-it-GGUF',
  'bartowski/gemma-2-2b-it-GGUF',
  'bartowski/DeepSeek-R1-Distill-Qwen-14B-GGUF',
  'bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF',
  'bartowski/DeepSeek-R1-Distill-Llama-8B-GGUF',
  'bartowski/DeepSeek-R1-Distill-Qwen-1.5B-GGUF',
  'bartowski/DeepSeek-Coder-V2-Lite-Instruct-GGUF',
  'bartowski/Qwen2.5-Coder-7B-Instruct-GGUF',
  'bartowski/Qwen2.5-Coder-14B-Instruct-GGUF',
  'bartowski/Qwen2.5-Coder-32B-Instruct-GGUF',
  'bartowski/phi-4-GGUF',
  'bartowski/Phi-3.5-mini-instruct-GGUF',
  'bartowski/granite-3.1-8b-instruct-GGUF',
  'bartowski/SmolLM2-1.7B-Instruct-GGUF',
  'bartowski/SmolLM2-360M-Instruct-GGUF',
  'bartowski/Devstral-Small-2505-GGUF',
  'bartowski/Mistral-Small-24B-Instruct-2501-GGUF',
  'bartowski/CodeLlama-7b-Instruct-hf-GGUF',
  'bartowski/CodeLlama-13b-Instruct-hf-GGUF',
  'bartowski/glm-4-9b-chat-1m-GGUF',
  'bartowski/Nemotron-Mini-4B-Instruct-GGUF',
  'bartowski/Qwen3-4B-GGUF',
  'bartowski/Qwen3-8B-GGUF',
  'bartowski/Qwen3-14B-GGUF',
  'bartowski/Qwen3-30B-A3B-GGUF',
  'bartowski/Qwen3-Coder-30B-A3B-Instruct-GGUF',
  'bartowski/Seed-OSS-36B-Instruct-GGUF',
  'bartowski/MiniCPM-4-8B-GGUF',
  'bartowski/MiniCPM3-4B-GGUF',
  'bartowski/Hermes-3-Llama-3.1-8B-GGUF',
  'bartowski/Llama-3.3-70B-Instruct-GGUF',
  'lmstudio-community/Qwen2.5-Coder-32B-Instruct-GGUF',
  'lmstudio-community/Qwen2.5-7B-Instruct-GGUF',
  'lmstudio-community/DeepSeek-R1-Distill-Qwen-7B-GGUF',
  'lmstudio-community/DeepSeek-R1-Distill-Qwen-1.5B-GGUF',
  'lmstudio-community/Meta-Llama-3.1-8B-Instruct-GGUF',
  'lmstudio-community/gemma-2-9b-it-GGUF',
  'lmstudio-community/Phi-3.5-mini-instruct-GGUF',
  'lmstudio-community/gemma-3-12b-it-GGUF',
  'ggml-org/gemma-3-4b-it-GGUF',
  'ggml-org/gemma-3-12b-it-GGUF',
  'ggml-org/Qwen2.5-Coder-7B-Instruct-GGUF',
  'ggml-org/Llama-3.2-3B-Instruct-GGUF',
  'ggml-org/Qwen2.5-7B-Instruct-GGUF',
  'ggml-org/DeepSeek-R1-Distill-Qwen-7B-GGUF',
  'unsloth/gemma-3-4b-it-GGUF',
  'unsloth/gemma-3-12b-it-GGUF',
  'unsloth/gemma-3-27b-it-GGUF',
  'unsloth/DeepSeek-R1-Distill-Llama-8B-GGUF',
  'unsloth/Llama-3.2-3B-Instruct-GGUF',
  'unsloth/Llama-3.2-1B-Instruct-GGUF',
  'unsloth/Llama-3.1-8B-Instruct-GGUF',
  'unsloth/Mistral-Nemo-Instruct-2407-GGUF',
  'unsloth/Phi-4-mini-instruct-GGUF',
  'unsloth/Devstral-Small-2507-GGUF',
  'unsloth/gpt-oss-20b-GGUF',
  'ggml-org/gpt-oss-20b-GGUF',
  'bartowski/TinyLlama-1.1B-Chat-v1.0-GGUF',
  'bartowski/zephyr-7B-beta-GGUF',
  'bartowski/openchat-3.5-1210-GGUF',
  'bartowski/Mixtral-8x7B-Instruct-v0.1-GGUF',
  'bartowski/SOLAR-10.7B-Instruct-v1.0-GGUF',
  'bartowski/Starling-LM-7B-beta-GGUF',
  'TheBloke/Llama-2-7B-Chat-GGUF',
  'TheBloke/Mistral-7B-Instruct-v0.2-GGUF',
  'TheBloke/CodeLlama-7B-Instruct-GGUF',
  'TheBloke/CodeLlama-13B-Instruct-GGUF',
  'TheBloke/deepseek-coder-6.7B-instruct-GGUF',
  'TheBloke/phi-2-GGUF',
  'TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF',
  'TheBloke/openchat-3.5-1210-GGUF',
  'TheBloke/zephyr-7B-beta-GGUF',
  'TheBloke/Mixtral-8x7B-Instruct-v0.1-GGUF',
  'TheBloke/SOLAR-10.7B-Instruct-v1.0-GGUF',
  'TheBloke/Phind-CodeLlama-34B-v2-GGUF',
  'TheBloke/Yi-34B-Chat-GGUF',
  'TheBloke/WizardCoder-Python-13B-V1.0-GGUF',
  'LiquidAI/LFM2-1.2B-GGUF',
  'LiquidAI/LFM2-8B-A1B-GGUF',
];

interface HfModelInfo {
  id: string;
  gated?: boolean | 'auto' | 'manual';
  tags?: string[];
  pipeline_tag?: string;
  downloads?: number;
  cardData?: { license?: string };
}

/** Owners whose GGUF repositories are known to be curated conversions. */
const TRUSTED_OWNERS = new Set([
  'unsloth',
  'bartowski',
  'lmstudio-community',
  'ggml-org',
  'qwen',
  'thebloke',
  'maziyarpanahi',
  'liquidai',
  'microsoft',
  'google',
  'meta-llama',
  'deepseek-ai',
  'nvidia',
  'mistralai',
  'ibm-granite',
]);

const EXCLUDED_PIPELINES = new Set([
  'automatic-speech-recognition',
  'text-to-speech',
  'text-to-audio',
  'audio-to-audio',
  'text-to-image',
  'image-to-image',
  'text-to-video',
  'image-to-video',
]);

const EXCLUDED_NAME = /whisper|tts|audio|speech|voice|music|suno|flux|stable-diffusion|sdxl|video|wan2|hunyuan-video|embed|rerank/i;

interface HfTreeItem {
  type: 'file' | 'directory';
  path: string;
  size?: number;
  lfs?: { oid?: string; size?: number };
}

const QUANT_PREFERENCE = ['Q4_K_M', 'Q4_K_S', 'Q5_K_M', 'Q3_K_M', 'Q6_K', 'Q4_0', 'Q8_0'];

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

async function getJson<T>(url: string, timeoutMs = 20000): Promise<T> {
  const response = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
}

function licenseFrom(info: HfModelInfo): string | undefined {
  const card = info.cardData?.license;
  if (card) return String(card);
  const tag = info.tags?.find((item) => item.startsWith('license:'));
  return tag ? tag.slice('license:'.length) : undefined;
}

function quantFromFile(file: string): string | undefined {
  const upper = file.toUpperCase();
  for (const quant of QUANT_PREFERENCE) {
    if (upper.includes(`-${quant}`) || upper.includes(`_${quant}`) || upper.includes(`.${quant}.`)) return quant;
  }
  const match = /(?:^|[-_.])((?:I?Q\d(?:_[A-Z0-9]+)*)|F16|F32|BF16)(?:[-_.]|$)/.exec(upper);
  return match?.[1];
}

function parametersFromName(name: string): { total?: number; active?: number } {
  const moe = /\bA(\d+(?:\.\d+)?)B\b/i.exec(name);
  const cleaned = name.replace(/\bA\d+(?:\.\d+)?B\b/i, '');
  const total = /\b(\d+(?:\.\d+)?)B\b/i.exec(cleaned);
  const active = moe ? Number(moe[1]) : undefined;
  return {
    ...(total ? { total: Number(total[1]) } : {}),
    ...(active ? { active } : {}),
  };
}

function tierFor(parameterCountB: number): Tier {
  if (parameterCountB >= 20) return 'big';
  if (parameterCountB >= 1.5) return 'small';
  return 'nano';
}

function rolesFor(tier: Tier): ModelRole[] {
  if (tier === 'big') return ['planner', 'coder', 'reviewer', 'tester', 'summarizer'];
  if (tier === 'small') return ['research', 'compactor', 'router', 'summarizer', 'coder'];
  return ['router', 'summarizer', 'research', 'compactor'];
}

function contextFor(tier: Tier): number {
  if (tier === 'big') return 16384;
  if (tier === 'small') return 8192;
  return 4096;
}

function slugId(repo: string, file: string): string {
  const base = `${repo.split('/')[0]}-${file.replace(/\.gguf$/i, '')}`
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base.slice(0, 80);
}

function cleanDisplayName(file: string): string {
  return file
    .replace(/\.gguf$/i, '')
    .replace(/[-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const now = new Date().toISOString();

async function buildEntry(repo: string): Promise<{ entry?: ModelCatalogEntry; issue?: string }> {
  const encoded = repo.split('/').map(encodeURIComponent).join('/');
  let info: HfModelInfo;
  let tree: HfTreeItem[];
  try {
    [info, tree] = await Promise.all([
      getJson<HfModelInfo>(`${HF_API}/models/${encoded}`),
      getJson<HfTreeItem[]>(`${HF_API}/models/${encoded}/tree/main?recursive=true`),
    ]);
  } catch (error) {
    return { issue: `API error: ${(error as Error).message}` };
  }
  if (info.gated === true || info.gated === 'auto' || info.gated === 'manual') return { issue: 'gated' };
  const lowerRepo = repo.toLowerCase();
  const override = REPO_OVERRIDES[repo];
  if (!override && EXCLUDED_NAME.test(lowerRepo)) return { issue: 'not a text LLM' };
  if (!override && info.pipeline_tag && EXCLUDED_PIPELINES.has(info.pipeline_tag)) return { issue: `pipeline ${info.pipeline_tag}` };

  const ggufs = tree
    .filter((item) => item.type === 'file' && item.path.toLowerCase().endsWith('.gguf'))
    .filter((item) => !/-\d{5}-of-\d{5}\.gguf$/i.test(item.path))
    .filter((item) => !/mmproj|imatrix|matmult/i.test(item.path))
    .map((item) => ({
      item,
      quant: quantFromFile(item.path),
      size: item.lfs?.size ?? item.size ?? 0,
      sha: item.lfs?.oid && /^[a-f0-9]{64}$/i.test(item.lfs.oid) ? item.lfs.oid : undefined,
    }));

  const candidates = override?.file
    ? ggufs.filter((candidate) => candidate.item.path === override.file || candidate.item.path.endsWith(`/${override.file}`) || candidate.item.path.endsWith(`-${override.file}`))
    : ggufs.filter((candidate) => candidate.quant && QUANT_PREFERENCE.includes(candidate.quant.toUpperCase()));

  if (candidates.length === 0) return { issue: override?.file ? `override file ${override.file} not found` : 'no single-file preferred quant' };
  const ggufsPreferred = candidates.map((candidate) => ({
    ...candidate,
    quant: override?.quant ? override.quant : candidate.quant,
  }));

  // Prefer a file whose name carries the parameter count and has a known size.
  const scored = ggufsPreferred
    .map((candidate) => {
      const quantRank = QUANT_PREFERENCE.indexOf(candidate.quant!.toUpperCase());
      const nameParams = parametersFromName(candidate.item.path.split('/').pop() ?? candidate.item.path);
      const params = {
        ...(override?.params ? { total: override.params } : nameParams.total ? { total: nameParams.total } : {}),
        ...(override?.active ? { active: override.active } : nameParams.active ? { active: nameParams.active } : {}),
      };
      const knownSize = candidate.size > 0 ? 0 : 3;
      return { ...candidate, params, score: knownSize + (quantRank < 0 ? 4 : quantRank) + (params.total ? 0 : 2) };
    })
    .sort((a, b) => a.score - b.score || a.size - b.size);
  const best = scored[0]!;
  if (!best.size || best.size < 50_000_000) return { issue: 'size missing or too small' };
  if (!best.params.total) return { issue: 'parameter count not in file name' };
  if (best.params.total > 90) return { issue: `too large (${best.params.total}B)` };
  if (!override) {
    // Plausibility gate: reject files whose size does not match the parameter count and quant.
    const sizeGbPerB = best.size / 1e9 / best.params.total;
    if (sizeGbPerB < 0.35 || sizeGbPerB > 1.4) {
      return { issue: `implausible size ${(best.size / 1e9).toFixed(2)}GB for ${best.params.total}B` };
    }
    // The original-quant preference should pick the main weight file, not a tiny draft/adapter.
    const expectedGb = best.params.total * 0.62;
    if (best.size / 1e9 < expectedGb * 0.5) return { issue: 'file looks like a draft or shard' };
  }

  const tier = tierFor(best.params.total);
  const active = best.params.active;
  const isMoe = Boolean(active && active < best.params.total * 0.6);
  const license = licenseFrom(info) ?? 'unknown';
  const quant = (override?.quant ?? best.quant!).toUpperCase() as LlamaQuant;
  const engine = tier === 'big' ? 'llama-server' : 'embedded';
  const id = slugId(repo, best.item.path);
  const displayName = override?.displayName ?? cleanDisplayName(best.item.path.split('/').pop() ?? best.item.path);
  return {
    entry: {
      id,
      displayName,
      family: repo.split('/')[1] ?? repo.split('/')[0] ?? 'gguf',
      source: {
        type: 'huggingface',
        repo,
        file: best.item.path,
        revision: 'main',
        license,
      },
      engine,
      tier,
      roles: rolesFor(tier),
      quant,
      parameterCountB: best.params.total,
      ...(active ? { activeParameterCountB: active } : {}),
      contextWindow: override?.contextWindow ?? contextFor(tier),
      minRamGb: 0,
      minVramGb: 0,
      sizeBytes: best.size,
      ...(best.sha ? { sha256: best.sha } : {}),
      license,
      offloadProfile: tier === 'big' ? GPU_OFFLOAD : CPU_OFFLOAD,
      installed: false,
      createdAt: now,
      updatedAt: now,
      notes: [
        override?.note,
        isMoe
          ? `Metadata verified against the Hugging Face API on ${now.slice(0, 10)}. MoE: ~${active}B active parameters.`
          : `Metadata verified against the Hugging Face API on ${now.slice(0, 10)}; pull re-resolves size and checksum.`,
      ]
        .filter(Boolean)
        .join(' '),
    },
  };
}

async function main() {
  const entries: ModelCatalogEntry[] = [];
  const seenIds = new Set<string>();
  const seenRepos = new Set<string>();
  const skipped: Array<{ repo: string; issue: string }> = [];

  async function tryRepo(repo: string, requireTrusted = false): Promise<void> {
    if (seenRepos.has(repo.toLowerCase())) return;
    seenRepos.add(repo.toLowerCase());
    const owner = repo.split('/')[0]?.toLowerCase() ?? '';
    const lower = repo.toLowerCase();
    if (EXCLUDED_NAME.test(lower)) {
      skipped.push({ repo, issue: 'not a text LLM' });
      return;
    }
    if (requireTrusted && !TRUSTED_OWNERS.has(owner)) {
      skipped.push({ repo, issue: 'untrusted owner' });
      return;
    }
    process.stdout.write(`• ${repo} … `);
    const result = await buildEntry(repo);
    if (!result.entry) {
      console.log(`skip (${result.issue})`);
      skipped.push({ repo, issue: result.issue ?? 'unknown' });
      return;
    }
    if (seenIds.has(result.entry.id)) {
      console.log('skip (duplicate id)');
      return;
    }
    seenIds.add(result.entry.id);
    entries.push(result.entry);
    console.log(`ok (${result.entry.tier}, ${(result.entry.sizeBytes / 1e9).toFixed(1)}GB, ${result.entry.quant})`);
  }

  for (const repo of CURATED_REPOS) {
    if (entries.length >= TARGET) break;
    await tryRepo(repo);
    await new Promise((resolve) => setTimeout(resolve, 120));
  }

  // Top up from the most-downloaded GGUF repos on Hugging Face.
  const searchPages = [120, 240, 360];
  for (const limit of searchPages) {
    if (entries.length >= TARGET) break;
    try {
      const models = await getJson<Array<{ id: string; downloads?: number }>>(
        `${HF_API}/models?search=GGUF&filter=gguf&sort=downloads&direction=-1&limit=${limit}`,
      );
      for (const model of models) {
        if (entries.length >= TARGET) break;
        const owner = model.id.split('/')[0]?.toLowerCase() ?? '';
        if (!TRUSTED_OWNERS.has(owner) && (model.downloads ?? 0) < 30000) continue;
        await tryRepo(model.id, true);
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    } catch (error) {
      console.error(`Search page failed: ${(error as Error).message}`);
    }
  }

  entries.sort((a, b) => a.parameterCountB - b.parameterCountB || a.displayName.localeCompare(b.displayName));
  const header = `/**
 * AUTO-GENERATED by scripts/generate-catalog.ts on ${now.slice(0, 10)}.
 * Do not edit by hand. Every entry was read from the Hugging Face API: repo, file, size,
 * SHA-256 (when the LFS pointer is published) and license. Re-run: npm run catalog:generate
 * Verify drift: npm run catalog:build -- --check
 */
import type { ModelCatalogEntry } from '../../shared/types';

export const GENERATED_CATALOG: ModelCatalogEntry[] = ${JSON.stringify(entries, null, 2)};
`;
  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await fs.writeFile(outFile, header, 'utf8');
  console.log(`\nWrote ${entries.length} verified entries to ${path.relative(process.cwd(), outFile)}.`);
  console.log(`Skipped ${skipped.length} repositories (gated/missing/no single-file quant).`);
  const big = entries.filter((entry) => entry.tier === 'big').length;
  console.log(`Tiers: ${big} big, ${entries.length - big - entries.filter((e) => e.tier === 'nano').length} small, ${entries.filter((e) => e.tier === 'nano').length} nano.`);
}

main().catch((error) => {
  console.error('Catalog generation failed:', error);
  process.exit(1);
});
