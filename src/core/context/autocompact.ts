import type { CompactionInput } from './compaction';
import type { ContextManager } from './compaction';
import type { PressureReport } from './tokens';

/**
 * Call-site wiring for auto-compaction. The ContextManager owns the policy; this guard is the only
 * thing callers use, so a large read, a huge tool output and a model switch all pass the same gate.
 * Nothing is silently truncated: oversized output becomes an artifact with an explicit preview.
 */

export type GuardReason = 'large-read' | 'tool-output' | 'model-switch' | 'chat-turn' | 'gate-output';

export interface GuardEvent {
  at: string;
  reason: GuardReason;
  label: string;
  action: 'none' | 'compacted' | 'artifact';
  pressure: number;
  level: PressureReport['level'];
  artifactId?: string;
  note?: string;
}

export interface ContextGuardOptions {
  manager: ContextManager;
  /** Builds the critical-state extras (task, project state, approvals) for compaction. */
  extras?: () => Omit<CompactionInput, 'reason' | 'messages'>;
  maxInlineChars?: number;
  clock?: () => string;
}

export interface GuardResult<T> {
  value: T;
  preview?: string;
  artifactId?: string;
  compacted: boolean;
  pressure: PressureReport;
}

export class ContextGuard {
  private readonly manager: ContextManager;
  private readonly extras: () => Omit<CompactionInput, 'reason' | 'messages'>;
  private readonly maxInlineChars: number;
  private readonly clock: () => string;
  private readonly events: GuardEvent[] = [];

  constructor(options: ContextGuardOptions) {
    this.manager = options.manager;
    this.extras = options.extras ?? (() => ({}));
    this.maxInlineChars = options.maxInlineChars ?? 12_000;
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  getEvents(): GuardEvent[] {
    return [...this.events];
  }

  pressure(): PressureReport {
    return this.manager.pressure();
  }

  private record(event: Omit<GuardEvent, 'at'>): void {
    this.events.push({ ...event, at: this.clock() });
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
  }

  private async preflight(reason: GuardReason, label: string): Promise<{ compacted: boolean; pressure: PressureReport }> {
    const before = this.manager.pressure();
    const result = await this.manager.preflight(`${reason}:${label}`, this.extras());
    const compacted = result.action === 'compacted';
    if (compacted) {
      this.record({
        reason,
        label,
        action: 'compacted',
        pressure: result.pressure.pressure,
        level: result.pressure.level,
        note: `compacted from ${before.pressure} to ${result.pressure.pressure}`,
      });
    }
    return { compacted, pressure: result.pressure };
  }

  /** Runs a read after measuring pressure, and spills oversized results to the artifact store. */
  async guardRead<T>(label: string, read: () => Promise<T>, render: (value: T) => string = (value) => String(value)): Promise<GuardResult<T>> {
    const { compacted, pressure } = await this.preflight('large-read', label);
    const value = await read();
    const text = render(value);
    if (text.length > this.maxInlineChars) {
      const spill = await this.manager.beforeLargeOutput(text, label);
      const preview = `${text.slice(0, this.maxInlineChars)}\n…[full content stored as artifact ${spill.artifactId}]`;
      this.record({
        reason: 'large-read',
        label,
        action: 'artifact',
        pressure: this.manager.pressure().pressure,
        level: this.manager.pressure().level,
        artifactId: spill.artifactId,
      });
      return { value, preview, artifactId: spill.artifactId, compacted, pressure };
    }
    if (!compacted) {
      this.record({
        reason: 'large-read',
        label,
        action: 'none',
        pressure: pressure.pressure,
        level: pressure.level,
      });
    }
    return { value, compacted, pressure };
  }

  /** A tool output always gets pressure measurement; oversized output is stored, never dropped. */
  async guardToolOutput(label: string, output: string): Promise<{ preview: string; artifactId?: string; compacted: boolean; pressure: PressureReport }> {
    const { compacted, pressure } = await this.preflight('tool-output', label);
    if (output.length > this.maxInlineChars) {
      const spill = await this.manager.beforeLargeOutput(output, label);
      const preview = `${output.slice(0, this.maxInlineChars)}\n…[full output stored as artifact ${spill.artifactId}]`;
      this.record({
        reason: 'tool-output',
        label,
        action: 'artifact',
        pressure: this.manager.pressure().pressure,
        level: this.manager.pressure().level,
        artifactId: spill.artifactId,
      });
      return { preview, artifactId: spill.artifactId, compacted, pressure };
    }
    return { preview: output, compacted, pressure };
  }

  /** Compaction is mandatory before switching models, so the new window starts with a valid pack. */
  async guardModelSwitch(modelId: string): Promise<{ compacted: boolean; pressure: PressureReport }> {
    return this.preflight('model-switch', modelId);
  }

  async guardChatTurn(label = 'turn'): Promise<{ compacted: boolean; pressure: PressureReport }> {
    return this.preflight('chat-turn', label);
  }
}
