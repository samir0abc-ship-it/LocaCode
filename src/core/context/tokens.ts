import { LocaError } from '../errors';
import type { CompactionConfig } from '../../shared/types';

export interface TokenCounter {
  readonly name: string;
  count(text: string): number;
}

/**
 * Calibrated fallback estimator used when no model tokenizer is loaded. Code is denser than prose,
 * so 3.6 chars/token is intentionally conservative (over-estimating is safer than overflowing).
 */
export class HeuristicTokenCounter implements TokenCounter {
  readonly name = 'heuristic-v1';
  count(text: string): number {
    if (!text) return 0;
    let chars = 0;
    for (const _ of text) chars++; // count code points, not UTF-16 units
    return Math.max(1, Math.ceil(chars / 3.6));
  }
}

export class FixedTokenCounter implements TokenCounter {
  readonly name = 'fixed';
  constructor(private readonly tokensPerChar = 0.25) {}
  count(text: string): number {
    return Math.max(0, Math.ceil(text.length * this.tokensPerChar));
  }
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  warnThreshold: 0.7,
  compactThreshold: 0.8,
  hardThreshold: 0.9,
  reservedOutputTokens: 1536,
  toolSchemaTokens: 900,
  safetyMarginTokens: 512,
  contextWindow: 8192,
};

export interface WindowAccounting {
  contextWindow: number;
  reservedOutputTokens: number;
  toolSchemaTokens: number;
  safetyMarginTokens: number;
  effectiveWindow: number;
}

export function effectiveWindow(config: CompactionConfig): WindowAccounting {
  const effectiveWindow =
    config.contextWindow - config.reservedOutputTokens - config.toolSchemaTokens - config.safetyMarginTokens;
  if (!Number.isFinite(effectiveWindow) || effectiveWindow < 512) {
    throw new LocaError(
      'CONTEXT_OVERFLOW',
      `Context window ${config.contextWindow} is too small after reserving output, tool schemas and safety margin.`,
      { details: { ...config } },
    );
  }
  return {
    contextWindow: config.contextWindow,
    reservedOutputTokens: config.reservedOutputTokens,
    toolSchemaTokens: config.toolSchemaTokens,
    safetyMarginTokens: config.safetyMarginTokens,
    effectiveWindow,
  };
}

export type PressureLevel = 'ok' | 'warn' | 'compact' | 'hard';

export interface PressureReport {
  promptTokens: number;
  effectiveWindow: number;
  pressure: number;
  level: PressureLevel;
  shouldCompact: boolean;
  mustCompactBeforeCall: boolean;
}

export function measurePressure(promptTokens: number, config: CompactionConfig): PressureReport {
  const window = effectiveWindow(config);
  const pressure = promptTokens / window.effectiveWindow;
  const level: PressureLevel =
    pressure >= config.hardThreshold
      ? 'hard'
      : pressure >= config.compactThreshold
        ? 'compact'
        : pressure >= config.warnThreshold
          ? 'warn'
          : 'ok';
  return {
    promptTokens,
    effectiveWindow: window.effectiveWindow,
    pressure: Math.round(pressure * 1000) / 1000,
    level,
    shouldCompact: pressure >= config.compactThreshold,
    mustCompactBeforeCall: pressure >= config.hardThreshold,
  };
}

export function countMessages(counter: TokenCounter, contents: string[]): number {
  return contents.reduce((total, content) => total + counter.count(content), 0);
}
