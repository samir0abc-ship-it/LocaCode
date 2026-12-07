import type { FitIssue, FitVerdict, HardwareProfile, ModelCatalogEntry, OffloadProfile } from '../../shared/types';
import { maxVramGb, recommendedThreads, estimateRuntimeMemory } from '../hardware';
import { formatBytes } from '../util';
import { smallerQuants } from './catalog';

export interface FitInput {
  hardware: HardwareProfile;
  parameterCountB: number;
  activeParameterCountB?: number;
  quant: string;
  sizeBytes: number;
  contextWindow: number;
  minRamGb?: number;
  minVramGb?: number;
  engine: 'embedded' | 'llama-server';
  layerCount?: number;
  expertCount?: number;
}

const DISK_HEADROOM_GB = 2;

export function buildOffloadProfile(input: FitInput, hardware: HardwareProfile): OffloadProfile {
  const vram = maxVramGb(hardware);
  const gpu = vram >= 6 && input.engine !== 'embedded';
  const moe = Boolean(input.activeParameterCountB && input.activeParameterCountB < input.parameterCountB * 0.6);
  return {
    gpuLayers: gpu ? 'auto' : 0,
    kvCacheType: input.contextWindow > 16384 ? 'q4_0' : 'q8_0',
    moeExpertOffload: moe && gpu && vram < 16,
    mmap: true,
    mlock: false,
    flashAttention: gpu && vram >= 8,
    batchSize: gpu ? 512 : 256,
    threads: recommendedThreads(hardware),
  };
}

/**
 * Pre-download feasibility check. Estimates are deliberately conservative and labelled as
 * estimates in the UI; they never block with false precision. Only hard data (free disk, model
 * context, declared minima) produces errors. Requires --force when compatibility fails.
 */
export function checkFit(input: FitInput): FitVerdict {
  const { hardware } = input;
  const vram = maxVramGb(hardware);
  const issues: FitIssue[] = [];

  const estimatedDiskBytes = Math.ceil(input.sizeBytes * 1.03 + DISK_HEADROOM_GB * 1e9);
  if (input.sizeBytes <= 0) {
    issues.push({
      code: 'unknown-size',
      severity: 'warning',
      message: 'Artifact size is not known yet. It will be resolved from the registry before download.',
    });
  }
  if (hardware.diskFreeGb * 1e9 < estimatedDiskBytes) {
    issues.push({
      code: 'disk',
      severity: 'error',
      message: `Needs about ${formatBytes(estimatedDiskBytes)} free disk; only ${hardware.diskFreeGb.toFixed(1)}GB is free.`,
      suggestion: 'Free disk space or choose a smaller quant/model. --force will not create space.',
    });
  }

  const isMoe = Boolean(input.activeParameterCountB && input.activeParameterCountB < input.parameterCountB * 0.6);
  const weightsGb = estimateRuntimeMemory({
    parameterCountB: input.parameterCountB,
    activeParameterCountB: input.activeParameterCountB,
    quant: input.quant,
    contextWindow: input.contextWindow,
    layerCount: input.layerCount,
    vramGb: vram,
  }).weightsGb;
  const kvGb = estimateRuntimeMemory({
    parameterCountB: input.parameterCountB,
    quant: input.quant,
    contextWindow: input.contextWindow,
    layerCount: input.layerCount,
    vramGb: vram,
  }).kvCacheGb;

  const vramNeeded = vram === 0 ? 0 : Math.min(vram, weightsGb * (isMoe ? 0.3 : 0.92) + 1.5);
  const ramNeeded = isMoe
    ? weightsGb * 0.85 + kvGb * 0.5 + 3.5
    : vram > 0
      ? weightsGb * 0.35 + kvGb * 0.5 + 3
      : weightsGb * 1.12 + kvGb + 3;

  if (ramNeeded > hardware.ramGb * 0.92) {
    issues.push({
      code: 'ram',
      severity: 'error',
      message: `Estimated RAM need is ${ramNeeded.toFixed(1)}GB of ${hardware.ramGb}GB available.`,
      suggestion: smallerQuants(input.quant)[0]
        ? `Try ${smallerQuants(input.quant)[0]}, a smaller model, or close other applications.`
        : 'Choose a smaller model.',
    });
  } else if (ramNeeded > hardware.ramGb * 0.75) {
    issues.push({
      code: 'ram',
      severity: 'warning',
      message: `Estimated RAM use (${ramNeeded.toFixed(1)}GB) is tight on ${hardware.ramGb}GB.`,
      suggestion: 'Close memory-heavy apps; reduce context length.',
    });
  }

  if (input.minRamGb && hardware.ramGb < input.minRamGb) {
    issues.push({
      code: 'ram',
      severity: 'error',
      message: `Model declares a minimum of ${input.minRamGb}GB RAM; this machine has ${hardware.ramGb}GB.`,
      suggestion: 'Choose a smaller model or use a remote provider.',
    });
  }

  if (input.engine === 'llama-server' && vram === 0) {
    issues.push({
      code: 'vram',
      severity: 'warning',
      message: 'No GPU detected. llama-server will run CPU-only; expect slow generation for a 30B model.',
      suggestion: 'Use SMALL for local work or configure a remote provider.',
    });
  } else if (vram > 0 && vramNeeded > vram) {
    issues.push({
      code: 'vram',
      severity: 'warning',
      message: `Estimated VRAM need (${vramNeeded.toFixed(1)}GB) exceeds ${vram}GB; layers/expert tensors will offload to RAM.`,
      suggestion: 'Reduce context or GPU layers; expect lower tokens/sec.',
    });
  }

  if (input.minVramGb && vram < input.minVramGb) {
    issues.push({
      code: 'vram',
      severity: 'warning',
      message: `Model recommends at least ${input.minVramGb}GB VRAM; found ${vram}GB. Offload will be used.`,
    });
  }

  if (isMoe && vram > 0 && vram < 12 && hardware.ramGb < 48) {
    issues.push({
      code: 'ram',
      severity: 'warning',
      message: `MoE expert tensors will spill into ${hardware.ramGb}GB system RAM while the app is running.`,
      suggestion: 'Close memory-heavy applications, keep context at 8k, and expect lower tokens/sec on this GPU.',
    });
  }

  if (input.contextWindow > 1_048_576) {
    issues.push({
      code: 'context',
      severity: 'error',
      message: 'Requested context exceeds the supported maximum (1,048,576).',
    });
  }

  const errors = issues.filter((issue) => issue.severity === 'error');
  return {
    compatible: errors.length === 0,
    requiresForce: errors.length > 0,
    issues,
    estimatedDiskBytes,
    estimatedRamGb: Math.round(ramNeeded * 10) / 10,
    estimatedVramGb: Math.round(vramNeeded * 10) / 10,
    ...(smallerQuants(input.quant)[0] ? { suggestedQuant: smallerQuants(input.quant)[0] } : {}),
    offloadProfile: buildOffloadProfile(input, hardware),
  };
}

export function checkFitForEntry(
  entry: Pick<
    ModelCatalogEntry,
    | 'parameterCountB'
    | 'activeParameterCountB'
    | 'quant'
    | 'sizeBytes'
    | 'contextWindow'
    | 'minRamGb'
    | 'minVramGb'
    | 'engine'
    | 'metadata'
  >,
  hardware: HardwareProfile,
  options: { contextWindow?: number } = {},
): FitVerdict {
  return checkFit({
    hardware,
    parameterCountB: entry.parameterCountB,
    activeParameterCountB: entry.activeParameterCountB,
    quant: typeof entry.quant === 'string' ? entry.quant : String(entry.quant),
    sizeBytes: entry.sizeBytes,
    contextWindow: Math.min(options.contextWindow ?? entry.contextWindow, entry.contextWindow),
    minRamGb: entry.minRamGb,
    minVramGb: entry.minVramGb,
    engine: entry.engine,
    layerCount: entry.metadata?.layerCount,
    expertCount: entry.metadata?.expertCount,
  });
}
