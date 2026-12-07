import fs from 'node:fs/promises';
import path from 'node:path';
import { safeStorage } from 'electron';
import { LocaError } from '../../../src/core/errors';
import { nowIso } from '../../../src/core/util';

/**
 * Secret storage. Values are encrypted with Electron safeStorage (OS keychain / DPAPI) and written
 * to an app-data file that never leaves the machine. If the OS cannot encrypt, the store refuses to
 * write rather than falling back to plaintext. The renderer can set, list names and remove secrets;
 * it can never read a value back.
 */

interface StoredEntry {
  value: string;
  updatedAt: string;
}

interface StoredFile {
  version: 1;
  entries: Record<string, StoredEntry>;
}

export interface SecretStatus {
  names: string[];
  encryption: 'os-keychain' | 'unavailable';
  reason?: string;
}

const NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

export class SecretStore {
  private data: StoredFile = { version: 1, entries: {} };

  constructor(private readonly file: string) {}

  async init(): Promise<void> {
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredFile>;
      if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
        this.data = { version: 1, entries: parsed.entries };
      }
    } catch {
      this.data = { version: 1, entries: {} };
    }
  }

  encryptionAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  status(): SecretStatus {
    const names = Object.keys(this.data.entries).sort();
    if (this.encryptionAvailable()) return { names, encryption: 'os-keychain' };
    return {
      names,
      encryption: 'unavailable',
      reason:
        'The OS keychain is not available in this session. LocaCode refuses to store secrets in plaintext; no secret was written.',
    };
  }

  has(name: string): boolean {
    return Boolean(this.data.entries[name]);
  }

  /** Main-process only. Never expose this through IPC. */
  async get(name: string): Promise<string | undefined> {
    const entry = this.data.entries[name];
    if (!entry) return undefined;
    if (!this.encryptionAvailable()) {
      throw new LocaError('SECRET_UNAVAILABLE', 'The OS keychain is unavailable; cannot decrypt the stored secret.');
    }
    try {
      return safeStorage.decryptString(Buffer.from(entry.value, 'base64'));
    } catch {
      throw new LocaError('SECRET_UNAVAILABLE', `Stored secret ${name} could not be decrypted on this machine.`);
    }
  }

  async set(name: string, value: string): Promise<SecretStatus> {
    const key = name.trim().toUpperCase();
    if (!NAME_PATTERN.test(key)) {
      throw new LocaError('VALIDATION', 'Secret names must be UPPER_SNAKE_CASE (e.g. GITHUB_TOKEN).');
    }
    if (!value.trim()) throw new LocaError('VALIDATION', 'Secret value is empty.');
    if (!this.encryptionAvailable()) {
      throw new LocaError(
        'SECRET_UNAVAILABLE',
        'The OS keychain is unavailable. LocaCode will not store a secret in plaintext. Configure a system keyring and retry.',
      );
    }
    const encrypted = safeStorage.encryptString(value).toString('base64');
    this.data.entries[key] = { value: encrypted, updatedAt: nowIso() };
    await this.save();
    return this.status();
  }

  async remove(name: string): Promise<SecretStatus> {
    const key = name.trim().toUpperCase();
    if (!this.data.entries[key]) return this.status();
    delete this.data.entries[key];
    await this.save();
    return this.status();
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, this.file);
    try {
      await fs.chmod(this.file, 0o600);
    } catch {
      // chmod is a no-op on Windows ACLs; DPAPI encryption still protects the value.
    }
  }
}
