import type { HardwareProfile, TaskCard } from '../src/shared/types';

export function makeHardware(overrides: Partial<HardwareProfile> = {}): HardwareProfile {
  return {
    platform: 'win32',
    cpuModel: 'Test CPU',
    cpuCores: 8,
    ramGb: 32,
    diskFreeGb: 100,
    gpus: [{ name: 'Test GPU', vramGb: 8, vendor: 'nvidia' }],
    simulated: true,
    ...overrides,
  };
}

export function makeTask(overrides: Partial<TaskCard> = {}): TaskCard {
  return {
    id: 'task_test_1',
    goal: 'Add a health endpoint',
    acceptanceCriteria: ['GET /health returns 200', 'Covered by a test'],
    constraints: ['No new dependencies', 'TypeScript strict'],
    stack: ['node', 'typescript'],
    files: ['src/server.ts'],
    tests: ['tests/health.test.ts'],
    risks: [],
    blastRadius: { files: ['src/server.ts'], symbols: ['createServer'], tests: ['tests/health.test.ts'], estimate: 'small', reasons: ['single module'] },
    evidence: [
      {
        id: 'ev_1',
        kind: 'file',
        claim: 'createServer is defined in src/server.ts',
        source: { path: 'src/server.ts', symbol: 'createServer', line: 10 },
        confidence: 'verified',
        createdAt: '2026-12-07T00:00:00.000Z',
      },
    ],
    assumptions: [],
    decisions: [
      {
        id: 'dec_1',
        decision: 'Use the existing router',
        rationale: 'Avoid a second HTTP stack',
        evidenceIds: ['ev_1'],
        createdAt: '2026-12-07T00:00:00.000Z',
      },
    ],
    attempts: [],
    mode: 'balanced',
    models: { coder: 'qwen3-4b-instruct-q4_k_m' },
    status: 'active',
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

/** Builds a syntactically valid GGUF metadata header for tests. */
export function buildGguf(input: {
  version?: number;
  tensors?: number;
  kv: Array<{ key: string; type: number; value: string | number | boolean | { type: number; items: Array<string | number> } }>;
}): Uint8Array {
  const buffer = Buffer.alloc(4 * 1024 * 1024);
  let offset = 0;
  const u32 = (value: number) => {
    buffer.writeUInt32LE(value >>> 0, offset);
    offset += 4;
  };
  const u64 = (value: number) => {
    buffer.writeBigUInt64LE(BigInt(value), offset);
    offset += 8;
  };
  const str = (value: string) => {
    const bytes = Buffer.from(value, 'utf8');
    u64(bytes.length);
    bytes.copy(buffer, offset);
    offset += bytes.length;
  };
  u32(0x46554747);
  u32(input.version ?? 3);
  u64(input.tensors ?? 0);
  u64(input.kv.length);
  for (const entry of input.kv) {
    str(entry.key);
    u32(entry.type);
    switch (entry.type) {
      case 8:
        str(String(entry.value));
        break;
      case 4:
        u32(Number(entry.value));
        break;
      case 10:
        u64(Number(entry.value));
        break;
      case 7:
        buffer.writeUInt8(entry.value ? 1 : 0, offset);
        offset += 1;
        break;
      case 9: {
        const array = entry.value as { type: number; items: Array<string | number> };
        u32(array.type);
        u64(array.items.length);
        for (const item of array.items) {
          if (array.type === 8) str(String(item));
          else u32(Number(item));
        }
        break;
      }
      default:
        throw new Error(`Unsupported test type ${entry.type}`);
    }
  }
  return new Uint8Array(buffer.buffer, buffer.byteOffset, offset);
}
