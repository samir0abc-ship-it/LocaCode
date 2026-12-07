import type { HardwareProfile, LlamaQuant, OffloadProfile, TierRecommendation } from '../shared/types';

export interface SimulatedProfile {
  id: string;
  label: string;
  profile: HardwareProfile;
}

export const HARDWARE_SIMULATIONS: SimulatedProfile[] = [
  {
    id: 'reference-8gb-32gb',
    label: 'Reference: RTX 4060 Ti 8GB / 32GB / i5-14400F',
    profile: {
      platform: 'win32',
      cpuModel: 'Intel Core i5-14400F',
      cpuCores: 10,
      ramGb: 32,
      diskFreeGb: 780,
      gpus: [{ name: 'NVIDIA GeForce RTX 4060 Ti', vramGb: 8, vendor: 'nvidia' }],
      simulated: true,
      source: 'simulation:reference-8gb-32gb',
    },
  },
  {
    id: 'cpu-only-16gb',
    label: 'CPU only / 16GB RAM',
    profile: {
      platform: 'win32',
      cpuModel: 'Generic 6-core CPU',
      cpuCores: 6,
      ramGb: 16,
      diskFreeGb: 250,
      gpus: [],
      simulated: true,
      source: 'simulation:cpu-only-16gb',
    },
  },
  {
    id: 'gpu-24gb-64gb',
    label: 'RTX 4090 24GB / 64GB RAM',
    profile: {
      platform: 'win32',
      cpuModel: 'Intel Core i9-14900K',
      cpuCores: 24,
      ramGb: 64,
      diskFreeGb: 1200,
      gpus: [{ name: 'NVIDIA GeForce RTX 4090', vramGb: 24, vendor: 'nvidia' }],
      simulated: true,
      source: 'simulation:gpu-24gb-64gb',
    },
  },
  {
    id: 'weak-8gb-ram',
    label: 'Weak laptop / 8GB RAM / no GPU',
    profile: {
      platform: 'win32',
      cpuModel: 'Generic 4-core CPU',
      cpuCores: 4,
      ramGb: 8,
      diskFreeGb: 120,
      gpus: [],
      simulated: true,
      source: 'simulation:weak-8gb-ram',
    },
  },
  {
    id: 'mac-arm-16gb',
    label: 'Apple Silicon / 16GB unified memory',
    profile: {
      platform: 'darwin',
      cpuModel: 'Apple M3',
      cpuCores: 8,
      ramGb: 16,
      diskFreeGb: 300,
      gpus: [{ name: 'Apple M3 (unified)', vramGb: 10, vendor: 'apple' }],
      simulated: true,
      source: 'simulation:mac-arm-16gb',
    },
  },
];

export function getSimulatedProfile(id: string): HardwareProfile {
  const match = HARDWARE_SIMULATIONS.find((p) => p.id === id);
  if (!match) throw new Error(`Unknown hardware simulation: ${id}`);
  return { ...match.profile, gpus: match.profile.gpus.map((g) => ({ ...g })) };
}

export function maxVramGb(profile: HardwareProfile): number {
  if (profile.gpus.length === 0) return 0;
  return Math.max(...profile.gpus.map((g) => g.vramGb));
}

export function recommendedThreads(profile: HardwareProfile): number {
  return Math.max(2, Math.min(16, profile.cpuCores - 2));
}

function profileFor(profile: HardwareProfile, quant: LlamaQuant): OffloadProfile {
  const vram = maxVramGb(profile);
  const gpu = vram >= 6;
  return {
    gpuLayers: gpu ? 'auto' : 0,
    kvCacheType: 'q8_0',
    moeExpertOffload: gpu && vram < 16,
    mmap: true,
    mlock: false,
    flashAttention: vram >= 8,
    batchSize: gpu ? 512 : 256,
    threads: recommendedThreads(profile),
    ...(quant === 'F16' ? { kvCacheType: 'f16' as const } : {}),
  };
}

/**
 * Deterministic hardware tier recommendation. No I/O; testable against simulated profiles.
 * BIG is a 30B MoE (~3B active) that relies on expert offload on 8GB cards; it is usable but
 * noticeably slower than a fully resident small model. That tradeoff is surfaced, never hidden.
 */
export function recommendTier(profile: HardwareProfile): TierRecommendation {
  const vram = maxVramGb(profile);
  const ram = profile.ramGb;
  const warnings: string[] = [];
  const rationale: string[] = [];

  let tier: 'big' | 'small' | 'nano';
  let quant: LlamaQuant;
  let maxContext: number;
  let canRunBig = false;
  const keepSmallResident = true;
  let remoteSuggested = false;
  let recommendedModelIds: string[];

  if (ram >= 24 && vram >= 6) {
    tier = 'big';
    canRunBig = true;
    quant = ram >= 48 ? 'Q5_K_M' : 'Q4_K_M';
    maxContext = vram >= 16 ? 16384 : 8192;
    rationale.push(
      `${ram}GB RAM with ${vram}GB VRAM can host a 30B MoE at ${quant} using expert offload.`,
    );
    recommendedModelIds = [
      'qwen3-coder-30b-a3b-instruct-q4_k_m',
      'qwen3-4b-instruct-q4_k_m',
    ];
    if (vram < 12) {
      warnings.push(
        `Only ${vram}GB VRAM: MoE expert offload will use system RAM and run slower. Expect reduced tokens/sec; SMALL stays CPU-only to avoid VRAM contention.`,
      );
    }
    if (ram < 32) {
      warnings.push('Tight system RAM for a 30B model plus the IDE. Close memory-heavy apps; 8k context recommended.');
    }
  } else if (ram >= 12) {
    tier = 'small';
    quant = ram >= 16 ? 'Q4_K_M' : 'Q4_K_S';
    maxContext = 8192;
    rationale.push(
      `${ram}GB RAM${vram > 0 ? ` and ${vram}GB VRAM` : ' with no usable GPU'} is best served by a 4B-class SMALL model at ${quant}.`,
    );
    recommendedModelIds = ['qwen3-4b-instruct-q4_k_m', 'qwen2.5-3b-instruct-q4_k_m'];
    if (vram >= 8) {
      warnings.push('VRAM is available but system RAM is the limiting factor. A 30B BIG model is not recommended on this machine.');
      remoteSuggested = false;
    }
  } else {
    tier = 'nano';
    quant = 'Q4_K_M';
    maxContext = 4096;
    rationale.push(`${ram}GB RAM is below the practical floor for reliable code generation. Use NANO locally and/or a remote provider.`);
    recommendedModelIds = ['qwen2.5-0.5b-instruct-q4_k_m', 'qwen3-4b-instruct-q4_k_s'];
    warnings.push('Local quality on this machine is limited. A remote OpenAI-compatible provider is strongly recommended for real work.');
    remoteSuggested = true;
  }

  if (profile.diskFreeGb < 20) {
    warnings.push('Less than 20GB free disk. Model downloads need several GB plus workspace headroom; free space before pulling.');
  }
  if (vram === 0 && tier !== 'nano') {
    rationale.push('CPU-only inference: embeddings and SMALL run on CPU by design; BIG is unavailable unless a remote provider is configured.');
  }
  if (profile.platform === 'darwin' && profile.gpus.some((g) => g.vendor === 'apple')) {
    rationale.push('Apple unified memory is shared; the app keeps one model resident and avoids duplicate copies.');
  }

  if (canRunBig) {
    warnings.push('Keep the app open: loading BIG takes time on 8GB VRAM. The UI will show load and tokens/sec metrics.');
  }

  return {
    tier,
    canRunBig,
    keepSmallResident,
    maxContext,
    suggestedQuant: quant,
    recommendedModelIds,
    warnings,
    rationale,
    remoteSuggested,
    offloadProfile: profileFor(profile, quant),
  };
}

export interface HardwareFitLimits {
  ramGb: number;
  vramGb: number;
  diskFreeGb: number;
  contextWindow: number;
  quant: string;
}

/** Rough inference memory estimate used only for pre-download fit warnings. Clearly labelled as an estimate. */
export function estimateRuntimeMemory(input: {
  parameterCountB: number;
  activeParameterCountB?: number;
  quant: string;
  contextWindow: number;
  layerCount?: number;
  vramGb: number;
}): { weightsGb: number; kvCacheGb: number; ramGbNeeded: number; vramGbNeeded: number } {
  const bitsPerWeight: Record<string, number> = {
    Q2_K: 2.6,
    'Q3_K_S': 3.2,
    'Q3_K_M': 3.5,
    Q4_0: 4.5,
    'Q4_K_S': 4.6,
    'Q4_K_M': 4.9,
    'Q5_K_M': 5.7,
    'Q6_K': 6.6,
    Q8_0: 8.5,
    F16: 16,
  };
  const bits = bitsPerWeight[input.quant] ?? 5;
  const weightsGb = (input.parameterCountB * 1e9 * bits) / 8 / 1e9;
  const layers = input.layerCount ?? Math.max(16, Math.round(input.parameterCountB * 2.2));
  // KV cache estimate: 2 (K+V) * layers * head-dim*heads(≈4096 total) * ctx * bytes/token.
  const kvBytesPerToken = 2 * layers * 4096 * 1;
  const kvCacheGb = (kvBytesPerToken * input.contextWindow) / 1e9;
  const overhead = 1.5;
  const vramGbNeeded = Math.min(input.vramGb, weightsGb * 0.72) + overhead;
  const ramGbNeeded = Math.max(weightsGb * (input.vramGb > 0 ? 0.45 : 1.15), weightsGb + kvCacheGb) + 3;
  return {
    weightsGb: round1(weightsGb),
    kvCacheGb: round1(kvCacheGb),
    ramGbNeeded: round1(ramGbNeeded),
    vramGbNeeded: round1(vramGbNeeded),
  };
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
