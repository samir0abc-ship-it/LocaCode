import { LocaError } from '../errors';
import type { GgufSummary } from '../../shared/types';

/**
 * Minimal, defensive GGUF metadata reader. It parses only the key/value header (no tensors) to
 * register architecture, parameter counts and context length. Unsupported or malicious headers
 * fail closed with UNSUPPORTED_FORMAT rather than allocating unbounded memory.
 */

const GGUF_MAGIC = 0x46554747; // "GGUF" little-endian
const MAX_STRING_BYTES = 8 * 1024 * 1024;
const MAX_ARRAY_ITEMS = 1_000_000;
const MAX_KV_COUNT = 100_000;

class Reader {
  offset = 0;
  constructor(private readonly view: DataView) {}
  get remaining(): number {
    return this.view.byteLength - this.offset;
  }
  need(bytes: number): void {
    if (bytes < 0 || this.offset + bytes > this.view.byteLength) {
      throw new LocaError('UNSUPPORTED_FORMAT', 'GGUF metadata is truncated or malformed.', {
        details: { offset: this.offset, needed: bytes, remaining: this.remaining },
      });
    }
  }
  u8(): number {
    this.need(1);
    return this.view.getUint8(this.offset++);
  }
  i8(): number {
    this.need(1);
    return this.view.getInt8(this.offset++);
  }
  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }
  i16(): number {
    this.need(2);
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }
  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }
  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }
  u64(): number {
    this.need(8);
    const v = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number.MAX_SAFE_INTEGER;
    }
    return Number(v);
  }
  i64(): number {
    this.need(8);
    const v = this.view.getBigInt64(this.offset, true);
    this.offset += 8;
    return Number(v);
  }
  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }
  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }
  string(): string {
    const length = this.u64();
    if (length > MAX_STRING_BYTES) {
      throw new LocaError('UNSUPPORTED_FORMAT', 'GGUF string exceeds safety limit.');
    }
    this.need(length);
    const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, length);
    this.offset += length;
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

const GGUF_TYPES = {
  UINT8: 0,
  INT8: 1,
  UINT16: 2,
  INT16: 3,
  UINT32: 4,
  INT32: 5,
  FLOAT32: 6,
  BOOL: 7,
  STRING: 8,
  ARRAY: 9,
  UINT64: 10,
  INT64: 11,
  FLOAT64: 12,
} as const;

type MetaValue = string | number | boolean | MetaValue[];

function readValue(reader: Reader, type: number, depth = 0): MetaValue {
  if (depth > 8) throw new LocaError('UNSUPPORTED_FORMAT', 'GGUF metadata nesting is too deep.');
  switch (type) {
    case GGUF_TYPES.UINT8:
      return reader.u8();
    case GGUF_TYPES.INT8:
      return reader.i8();
    case GGUF_TYPES.UINT16:
      return reader.u16();
    case GGUF_TYPES.INT16:
      return reader.i16();
    case GGUF_TYPES.UINT32:
      return reader.u32();
    case GGUF_TYPES.INT32:
      return reader.i32();
    case GGUF_TYPES.FLOAT32:
      return reader.f32();
    case GGUF_TYPES.BOOL:
      return reader.u8() !== 0;
    case GGUF_TYPES.STRING:
      return reader.string();
    case GGUF_TYPES.ARRAY: {
      const itemType = reader.u32();
      const count = reader.u64();
      if (count > MAX_ARRAY_ITEMS) {
        throw new LocaError('UNSUPPORTED_FORMAT', 'GGUF metadata array exceeds safety limit.');
      }
      const out: MetaValue[] = [];
      for (let i = 0; i < count; i++) out.push(readValue(reader, itemType, depth + 1));
      return out;
    }
    case GGUF_TYPES.UINT64:
      return reader.u64();
    case GGUF_TYPES.INT64:
      return reader.i64();
    case GGUF_TYPES.FLOAT64:
      return reader.f64();
    default:
      throw new LocaError('UNSUPPORTED_FORMAT', `Unknown GGUF metadata type ${type}.`, {
        details: { type },
      });
  }
}

const FILE_TYPE_MAP: Record<number, string> = {
  0: 'F32',
  1: 'F16',
  2: 'Q4_0',
  3: 'Q4_1',
  7: 'Q8_0',
  8: 'Q5_0',
  9: 'Q5_1',
  10: 'Q2_K',
  11: 'Q3_K_S',
  12: 'Q3_K_M',
  13: 'Q3_K_L',
  14: 'Q4_K_S',
  15: 'Q4_K_M',
  16: 'Q5_K_S',
  17: 'Q5_K_M',
  18: 'Q6_K',
};

function filenameQuant(fileName?: string): string | undefined {
  if (!fileName) return undefined;
  const match = /(?:^|[-_.])((?:I?Q\d(?:_[A-Z0-9]+)*)|BF16|F16|FP16|F32)(?:\.gguf)$/i.exec(fileName);
  return match?.[1]?.toUpperCase();
}

export function parseGgufMetadata(buffer: Uint8Array, fileName?: string): GgufSummary {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const reader = new Reader(view);
  if (reader.remaining < 24) throw new LocaError('UNSUPPORTED_FORMAT', 'File is too small to be a GGUF model.');
  const magic = reader.u32();
  if (magic !== GGUF_MAGIC) {
    throw new LocaError('UNSUPPORTED_FORMAT', 'Not a GGUF file (bad magic). LocaCode supports GGUF only.', {
      details: { magic: magic.toString(16) },
    });
  }
  const version = reader.u32();
  if (version < 2 || version > 3) {
    throw new LocaError('UNSUPPORTED_FORMAT', `Unsupported GGUF version ${version}. Supported: v2/v3.`);
  }
  const tensorCount = reader.u64();
  const kvCount = reader.u64();
  if (kvCount > MAX_KV_COUNT) {
    throw new LocaError('UNSUPPORTED_FORMAT', 'GGUF metadata count exceeds safety limit.');
  }

  const meta = new Map<string, MetaValue>();
  for (let i = 0; i < kvCount; i++) {
    const key = reader.string();
    const type = reader.u32();
    meta.set(key, readValue(reader, type));
  }

  const architecture = asString(meta.get('general.architecture'));
  const prefix = architecture ?? '';
  const name = asString(meta.get('general.name'));
  const parameterCount = asNumber(meta.get('general.parameter_count')) ?? asNumber(meta.get('general.total_parameter_count'));
  const contextLength = asNumber(meta.get(`${prefix}.context_length`));
  const embeddingLength = asNumber(meta.get(`${prefix}.embedding_length`));
  const layerCount = asNumber(meta.get(`${prefix}.block_count`));
  const expertCount = asNumber(meta.get(`${prefix}.expert_count`));
  const expertUsed = asNumber(meta.get(`${prefix}.expert_used_count`));
  const fileType = asNumber(meta.get('general.file_type'));
  const fileTypeLabel = fileType !== undefined ? FILE_TYPE_MAP[fileType] : undefined;

  let activeParameterCount: number | undefined;
  if (parameterCount && expertCount && expertUsed && expertCount > 0) {
    // Estimate: active experts share of parameters. Attention/shared tensors mean this is approximate.
    activeParameterCount = Math.round(parameterCount * (expertUsed / expertCount));
  }

  return {
    version,
    ...(architecture ? { architecture } : {}),
    ...(name ? { name } : {}),
    ...(parameterCount ? { parameterCount } : {}),
    ...(activeParameterCount ? { activeParameterCount } : {}),
    ...(contextLength ? { contextLength } : {}),
    ...(embeddingLength ? { embeddingLength } : {}),
    ...(layerCount ? { layerCount } : {}),
    ...(expertCount ? { expertCount } : {}),
    ...(fileTypeLabel ?? filenameQuant(fileName) ? { quantization: fileTypeLabel ?? filenameQuant(fileName) } : {}),
    metadataKeys: meta.size + 0 * tensorCount,
  };
}

function asString(value: MetaValue | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: MetaValue | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Quantization inference from the artifact filename, used when metadata omits file_type. */
export function inferQuantFromFilename(fileName: string): string | undefined {
  return filenameQuant(fileName);
}
