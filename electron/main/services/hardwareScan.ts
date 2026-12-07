import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { GpuInfo, HardwareProfile } from '../../../src/shared/types';
import { HARDWARE_SIMULATIONS, getSimulatedProfile } from '../../../src/core/hardware';

const execFileAsync = promisify(execFile);

const GPU_VENDOR_HINTS: Array<[RegExp, GpuInfo['vendor']]> = [
  [/nvidia|geforce|quadro|tesla|rtx/i, 'nvidia'],
  [/amd|radeon|firepro/i, 'amd'],
  [/intel|arc|iris|uhd/i, 'intel'],
  [/apple|m1|m2|m3|m4/i, 'apple'],
];

function vendorFor(name: string): GpuInfo['vendor'] {
  for (const [pattern, vendor] of GPU_VENDOR_HINTS) if (pattern.test(name)) return vendor;
  return 'unknown';
}

async function nvidiaSmi(): Promise<GpuInfo[]> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 4000, windowsHide: true },
    );
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, memory] = line.split(',').map((part) => part.trim());
        const vramGb = Number(memory) / 1024;
        return {
          name: name || 'NVIDIA GPU',
          vramGb: Number.isFinite(vramGb) ? Math.round(vramGb * 10) / 10 : 0,
          vendor: 'nvidia' as const,
        };
      });
  } catch {
    return [];
  }
}

async function windowsVideoControllers(): Promise<GpuInfo[]> {
  if (process.platform !== 'win32') return [];
  try {
    const script =
      'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress';
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 6000,
      windowsHide: true,
    });
    const parsed = JSON.parse(stdout.trim() || 'null') as
      | { Name?: string; AdapterRAM?: number }
      | Array<{ Name?: string; AdapterRAM?: number }>
      | null;
    const items = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    return items
      .filter((item) => item.Name && !/basic display|remote desktop|virtual/i.test(item.Name))
      .map((item) => {
        const bytes = Number(item.AdapterRAM ?? 0);
        const vendor = vendorFor(item.Name ?? '');
        // AdapterRAM is a 32-bit field capped at 4GB. For non-NVIDIA cards we cannot verify more,
        // so we never overclaim: report the capped value only, and 0 when it is untrustworthy.
        const vramGb = bytes > 0 && bytes < 4.2e9 ? Math.round((bytes / 1e9) * 10) / 10 : 0;
        return { name: item.Name ?? 'GPU', vramGb: vendor === 'nvidia' ? 0 : vramGb, vendor };
      });
  } catch {
    return [];
  }
}

async function diskFreeGb(): Promise<number> {
  try {
    const stats = await fs.statfs(process.cwd());
    return Math.round(((stats.bavail * stats.bsize) / 1e9) * 10) / 10;
  } catch {
    return 0;
  }
}

export interface HardwareScanOptions {
  /** Use a deterministic simulated profile (dev without GPU / screenshot mode). */
  simulate?: string;
  /** Force mock values for CI where OS probing is undesirable. */
  offline?: boolean;
}

export async function scanHardware(options: HardwareScanOptions = {}): Promise<HardwareProfile> {
  if (options.simulate) return getSimulatedProfile(options.simulate);
  if (options.offline || process.env.LOCACODE_HARDWARE_SIM === '1') {
    return getSimulatedProfile(process.env.LOCACODE_HARDWARE_PROFILE ?? 'reference-8gb-32gb');
  }

  const gpus = process.platform === 'win32' ? await nvidiaSmi() : await nvidiaSmi();
  const fallback = await windowsVideoControllers();
  const merged = new Map<string, GpuInfo>();
  for (const gpu of [...gpus, ...fallback]) {
    const key = `${gpu.vendor}:${gpu.name}`;
    const existing = merged.get(key);
    if (!existing || gpu.vramGb > existing.vramGb) merged.set(key, gpu);
  }

  return {
    platform: process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : 'unknown',
    osVersion: `${os.type()} ${os.release()}`,
    cpuModel: os.cpus()[0]?.model?.trim(),
    cpuCores: os.cpus().length,
    ramGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    diskFreeGb: await diskFreeGb(),
    gpus: Array.from(merged.values()),
    simulated: false,
    source: 'os-probe',
  };
}

export async function diskSpaceAt(target: string): Promise<number> {
  try {
    const stats = await fs.statfs(path.resolve(target));
    return Math.round(((stats.bavail * stats.bsize) / 1e9) * 10) / 10;
  } catch {
    return 0;
  }
}

export function hardwareSimulations(): Array<{ id: string; label: string; profile: HardwareProfile }> {
  return HARDWARE_SIMULATIONS.map((item) => ({
    id: item.id,
    label: item.label,
    profile: { ...item.profile, gpus: item.profile.gpus.map((gpu) => ({ ...gpu })) },
  }));
}
