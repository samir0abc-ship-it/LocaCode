import { describe, expect, it } from 'vitest';
import { formatBytes, hashString, redactDeep, redactSecrets, stableStringify } from '../src/core/util';

describe('util', () => {
  it('hashes deterministically and differs on input', () => {
    expect(hashString('abc')).toBe(hashString('abc'));
    expect(hashString('abc')).not.toBe(hashString('abd'));
    expect(hashString('abc')).toHaveLength(16);
  });

  it('stable-stringifies object keys', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it('redacts common secrets', () => {
    const text = 'key sk-abcdefghijklmnopqrstuvwx token=supersecret123 Authorization: Bearer abcdef';
    const out = redactSecrets(text);
    expect(out).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(out).not.toContain('supersecret123');
    expect(out).toContain('[REDACTED');
  });

  it('redacts secret-shaped object keys deeply', () => {
    const out = redactDeep({ apiKey: 'abc', nested: { password: 'x', keep: 'y' } });
    expect(out.apiKey).toBe('[REDACTED]');
    expect(out.nested.password).toBe('[REDACTED]');
    expect(out.nested.keep).toBe('y');
  });

  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KiB');
    expect(formatBytes(2 * 1024 ** 3)).toBe('2.0 GiB');
  });
});
