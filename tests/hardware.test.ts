import { describe, expect, it } from 'vitest';
import { getSimulatedProfile, HARDWARE_SIMULATIONS, maxVramGb, recommendTier } from '../src/core/hardware';

describe('hardware recommendation', () => {
  it('recommends BIG for the 8GB/32GB reference machine with an explicit offload warning', () => {
    const profile = getSimulatedProfile('reference-8gb-32gb');
    const rec = recommendTier(profile);
    expect(rec.tier).toBe('big');
    expect(rec.canRunBig).toBe(true);
    expect(rec.offloadProfile.moeExpertOffload).toBe(true);
    expect(rec.maxContext).toBe(8192);
    expect(rec.warnings.join(' ')).toMatch(/offload|slower/i);
    expect(rec.recommendedModelIds[0]).toContain('30b');
  });

  it('recommends SMALL for CPU-only 16GB and never claims BIG', () => {
    const rec = recommendTier(getSimulatedProfile('cpu-only-16gb'));
    expect(rec.tier).toBe('small');
    expect(rec.canRunBig).toBe(false);
    expect(rec.suggestedQuant).toBe('Q4_K_M');
    expect(rec.offloadProfile.gpuLayers).toBe(0);
    expect(rec.recommendedModelIds.some((id) => id.includes('4b'))).toBe(true);
  });

  it('recommends BIG for 24GB/64GB comfortably', () => {
    const rec = recommendTier(getSimulatedProfile('gpu-24gb-64gb'));
    expect(rec.tier).toBe('big');
    expect(rec.maxContext).toBe(16384);
    expect(rec.offloadProfile.moeExpertOffload).toBe(false);
  });

  it('falls back to NANO and suggests remote on a weak laptop', () => {
    const rec = recommendTier(getSimulatedProfile('weak-8gb-ram'));
    expect(rec.tier).toBe('nano');
    expect(rec.remoteSuggested).toBe(true);
    expect(rec.warnings.join(' ')).toMatch(/remote/i);
  });

  it('uses unified memory on Apple Silicon without duplicate residency', () => {
    const rec = recommendTier(getSimulatedProfile('mac-arm-16gb'));
    expect(rec.tier).toBe('small');
    expect(rec.rationale.join(' ')).toMatch(/unified/i);
  });

  it('computes max VRAM across GPUs and exposes all simulations', () => {
    expect(maxVramGb({ ...getSimulatedProfile('reference-8gb-32gb'), gpus: [{ name: 'a', vramGb: 4, vendor: 'nvidia' }, { name: 'b', vramGb: 12, vendor: 'nvidia' }] })).toBe(12);
    expect(HARDWARE_SIMULATIONS.length).toBeGreaterThanOrEqual(4);
    expect(() => getSimulatedProfile('nope')).toThrow();
  });

  it('warns when disk is very low', () => {
    const rec = recommendTier({ ...getSimulatedProfile('reference-8gb-32gb'), diskFreeGb: 5 });
    expect(rec.warnings.join(' ')).toMatch(/disk/i);
  });
});
