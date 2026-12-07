import { describe, expect, it } from 'vitest';
import { checkFit } from '../src/core/model/fit';
import { makeHardware } from './helpers';

const moe30b = {
  parameterCountB: 30.5,
  activeParameterCountB: 3.3,
  quant: 'Q4_K_M',
  sizeBytes: 18_556_689_568,
  contextWindow: 8192,
  engine: 'llama-server' as const,
};

describe('hardware fit check', () => {
  it('accepts the 30B MoE on 8GB VRAM / 32GB RAM with offload', () => {
    const verdict = checkFit({ ...moe30b, hardware: makeHardware() });
    expect(verdict.compatible).toBe(true);
    expect(verdict.requiresForce).toBe(false);
    expect(verdict.offloadProfile.moeExpertOffload).toBe(true);
    expect(verdict.estimatedVramGb).toBeLessThanOrEqual(8);
    expect(verdict.issues.some((issue) => issue.code === 'ram' && issue.severity === 'warning')).toBe(true);
  });

  it('rejects the 30B MoE on 16GB RAM without force', () => {
    const verdict = checkFit({
      ...moe30b,
      hardware: makeHardware({ ramGb: 16, gpus: [] }),
    });
    expect(verdict.compatible).toBe(false);
    expect(verdict.requiresForce).toBe(true);
    expect(verdict.issues.some((issue) => issue.code === 'ram' && issue.severity === 'error')).toBe(true);
    expect(verdict.suggestedQuant).toBeTruthy();
  });

  it('accepts a 4B small model on CPU-only 16GB', () => {
    const verdict = checkFit({
      parameterCountB: 4,
      quant: 'Q4_K_M',
      sizeBytes: 2_497_280_256,
      contextWindow: 8192,
      engine: 'embedded',
      hardware: makeHardware({ ramGb: 16, gpus: [] }),
    });
    expect(verdict.compatible).toBe(true);
    expect(verdict.offloadProfile.gpuLayers).toBe(0);
  });

  it('blocks on insufficient disk and never pretends force creates space', () => {
    const verdict = checkFit({
      ...moe30b,
      hardware: makeHardware({ diskFreeGb: 1 }),
    });
    expect(verdict.compatible).toBe(false);
    expect(verdict.issues.find((issue) => issue.code === 'disk')?.suggestion).toMatch(/will not create space/i);
  });

  it('rejects impossible context sizes', () => {
    const verdict = checkFit({ ...moe30b, contextWindow: 2_000_000, hardware: makeHardware() });
    expect(verdict.compatible).toBe(false);
    expect(verdict.issues.some((issue) => issue.code === 'context')).toBe(true);
  });

  it('honours declared minimum RAM', () => {
    const verdict = checkFit({
      parameterCountB: 4,
      quant: 'Q4_K_M',
      sizeBytes: 2_500_000_000,
      contextWindow: 8192,
      engine: 'embedded',
      minRamGb: 64,
      hardware: makeHardware({ ramGb: 16, gpus: [] }),
    });
    expect(verdict.compatible).toBe(false);
    expect(verdict.issues.some((issue) => /minimum of 64GB/.test(issue.message))).toBe(true);
  });

  it('warns when no GPU is present for llama-server', () => {
    const verdict = checkFit({
      parameterCountB: 4,
      quant: 'Q4_K_M',
      sizeBytes: 2_500_000_000,
      contextWindow: 4096,
      engine: 'llama-server',
      hardware: makeHardware({ ramGb: 32, gpus: [] }),
    });
    expect(verdict.compatible).toBe(true);
    expect(verdict.issues.some((issue) => /No GPU detected/.test(issue.message))).toBe(true);
  });

  it('marks unknown artifact size as unverified', () => {
    const verdict = checkFit({
      parameterCountB: 4,
      quant: 'Q4_K_M',
      sizeBytes: 0,
      contextWindow: 8192,
      engine: 'embedded',
      hardware: makeHardware(),
    });
    expect(verdict.issues.some((issue) => issue.code === 'unknown-size')).toBe(true);
  });
});
