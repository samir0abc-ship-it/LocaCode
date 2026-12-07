import { nowIso } from '../util';
import type { GateCommand, StackInfo } from './stack';
import { impactedTestGate } from './stack';

export interface CommandResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface CommandExecutor {
  run(command: string, options: { cwd: string; timeoutMs: number }): Promise<CommandResult>;
}

export interface GateResult {
  gate: GateCommand;
  result: CommandResult;
  passed: boolean;
  errorSignature?: string;
}

export interface VerificationSummary {
  ok: boolean;
  results: GateResult[];
  firstFailure?: GateResult;
  totalDurationMs: number;
  lines: string[];
}

export function summarizeFailure(result: CommandResult): string {
  const output = `${result.stderr}\n${result.stdout}`.trim();
  if (result.timedOut) return `Command timed out: ${result.command}`;
  const lines = output.split('\n').filter((line) => /\b(error|fail|failed|exception|expected|actual)\b/i.test(line));
  const useful = (lines.length ? lines : output.split('\n')).slice(0, 12).join('\n');
  return `${result.command} exited ${result.exitCode}:\n${useful}`.slice(0, 3000);
}

export class GateRunner {
  constructor(
    private readonly executor: CommandExecutor,
    private readonly options: { cwd: string; timeoutMs?: number; stopOnFirstFailure?: boolean } = { cwd: '.' },
  ) {}

  async run(stack: StackInfo, impactedTests: string[] = []): Promise<VerificationSummary> {
    const started = Date.now();
    const impacted = impactedTestGate(stack, impactedTests);
    const gates = [...(impacted ? [impacted] : []), ...stack.gates.filter((gate) => impactedTests.length === 0 || gate.kind !== 'test')];
    const results: GateResult[] = [];
    const stopOnFirst = this.options.stopOnFirstFailure ?? true;

    for (const gate of gates) {
      const result = await this.executor.run(gate.command, {
        cwd: this.options.cwd,
        timeoutMs: this.options.timeoutMs ?? 180_000,
      });
      const passed = result.exitCode === 0 && !result.timedOut;
      results.push({
        gate,
        result,
        passed,
        ...(passed ? {} : { errorSignature: summarizeFailure(result) }),
      });
      if (!passed && stopOnFirst) break;
    }

    const firstFailure = results.find((item) => !item.passed);
    return {
      ok: !firstFailure,
      results,
      ...(firstFailure ? { firstFailure } : {}),
      totalDurationMs: Date.now() - started,
      lines: results.map(
        (item) =>
          `${item.passed ? 'PASS' : 'FAIL'} ${item.gate.label} (${item.result.exitCode}, ${Math.round(item.result.durationMs)}ms)`,
      ),
    };
  }
}

export interface RepairCycleResult {
  status: 'passed' | 'escalated' | 'failed';
  attempts: number;
  errors: string[];
  history: Array<{ attempt: number; errors: string[]; repaired: boolean }>;
}

/**
 * Bounded repair: verify → feed exact errors to the fixer → verify again. Never loops forever.
 * The caller decides whether the fixer is SMALL, BIG, or a human.
 */
export async function boundedRepair(options: {
  verify: () => Promise<{ passed: boolean; errors: string[] }>;
  repair: (errors: string[], attempt: number) => Promise<boolean>;
  maxAttempts?: number;
  onEscalate?: (errors: string[]) => Promise<void> | void;
  now?: () => string;
}): Promise<RepairCycleResult> {
  const maxAttempts = options.maxAttempts ?? 3;
  const history: RepairCycleResult['history'] = [];
  let errors: string[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await options.verify();
    if (result.passed) {
      return { status: 'passed', attempts: attempt, errors: [], history };
    }
    errors = result.errors;
    const repaired = await options.repair(errors, attempt);
    history.push({ attempt, errors, repaired });
    if (!repaired) break;
  }
  if (options.onEscalate) await options.onEscalate(errors);
  return { status: 'escalated', attempts: history.length, errors, history };
}

export function formatArtifactTimestamp(): string {
  return nowIso();
}
