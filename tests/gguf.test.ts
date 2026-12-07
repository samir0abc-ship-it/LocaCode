import { describe, expect, it } from 'vitest';
import { parseGgufMetadata } from '../src/core/model/gguf';
import { isLocaError } from '../src/core/errors';
import { buildGguf } from './helpers';

describe('GGUF metadata parser', () => {
  it('extracts architecture, params, context, layers and quant', () => {
    const bytes = buildGguf({
      kv: [
        { key: 'general.architecture', type: 8, value: 'qwen3moe' },
        { key: 'general.name', type: 8, value: 'Qwen3-Coder-30B-A3B' },
        { key: 'general.parameter_count', type: 10, value: 30_500_000_000 },
        { key: 'general.file_type', type: 4, value: 15 },
        { key: 'qwen3moe.context_length', type: 4, value: 262144 },
        { key: 'qwen3moe.embedding_length', type: 4, value: 2048 },
        { key: 'qwen3moe.block_count', type: 4, value: 48 },
        { key: 'qwen3moe.expert_count', type: 4, value: 128 },
        { key: 'qwen3moe.expert_used_count', type: 4, value: 8 },
      ],
    });
    const summary = parseGgufMetadata(bytes);
    expect(summary.version).toBe(3);
    expect(summary.architecture).toBe('qwen3moe');
    expect(summary.parameterCount).toBe(30_500_000_000);
    expect(summary.activeParameterCount).toBe(Math.round(30_500_000_000 * (8 / 128)));
    expect(summary.contextLength).toBe(262144);
    expect(summary.layerCount).toBe(48);
    expect(summary.quantization).toBe('Q4_K_M');
  });

  it('falls back to filename quant when metadata has no file_type', () => {
    const bytes = buildGguf({ kv: [{ key: 'general.architecture', type: 8, value: 'llama' }] });
    expect(parseGgufMetadata(bytes, 'model-Q8_0.gguf').quantization).toBe('Q8_0');
  });

  it('rejects non-GGUF files', () => {
    const bytes = new Uint8Array(64);
    bytes.set([0x50, 0x4b, 0x03, 0x04]);
    try {
      parseGgufMetadata(bytes);
      throw new Error('should fail');
    } catch (error) {
      expect(isLocaError(error)).toBe(true);
      if (isLocaError(error)) expect(error.code).toBe('UNSUPPORTED_FORMAT');
    }
  });

  it('rejects unsupported versions', () => {
    const bytes = buildGguf({ version: 4, kv: [] });
    expect(() => parseGgufMetadata(bytes)).toThrow(/Unsupported GGUF version/);
  });

  it('fails closed on truncated metadata', () => {
    const bytes = buildGguf({
      kv: [
        { key: 'general.architecture', type: 8, value: 'llama' },
        { key: 'llama.context_length', type: 4, value: 4096 },
      ],
    });
    const truncated = bytes.slice(0, 40);
    expect(() => parseGgufMetadata(truncated)).toThrow();
  });

  it('handles arrays without unbounded allocation', () => {
    const bytes = buildGguf({
      kv: [
        { key: 'general.tags', type: 9, value: { type: 8, items: ['code', 'chat'] } },
        { key: 'general.architecture', type: 8, value: 'llama' },
      ],
    });
    const summary = parseGgufMetadata(bytes);
    expect(summary.metadataKeys).toBeGreaterThan(0);
  });
});
