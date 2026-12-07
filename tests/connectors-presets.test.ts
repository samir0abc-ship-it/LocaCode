import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertConnectorUsable,
  connectorEnvPlan,
  getConnector,
  listConnectors,
} from '../src/core/connectors/registry';
import { buildPresetBrief, getResearchPreset, RESEARCH_PRESETS, validatePresetAnswer } from '../src/core/research/presets';
import { loadCountryRules, validateCountryRule } from '../src/core/research/country';
import { isLocaError } from '../src/core/errors';

describe('connector registry', () => {
  it('lists local and remote connectors without making network calls', () => {
    expect(listConnectors({ transport: 'local' }).map((connector) => connector.id)).toEqual([
      'workspace',
      'terminal',
      'git',
    ]);
    expect(listConnectors({ transport: 'remote' }).every((connector) => connector.requiresApproval)).toBe(true);
    expect(getConnector('workspace').status).toBe('available');
  });

  it('refuses stubs and unapproved remote connectors', () => {
    expect(() => assertConnectorUsable('github', { approved: true })).toThrow(/stub/);
    try {
      assertConnectorUsable('web-fetch', { approved: false });
      throw new Error('should have thrown');
    } catch (error) {
      expect(isLocaError(error)).toBe(true);
      if (isLocaError(error)) expect(error.code).toBe('APPROVAL_REQUIRED');
    }
    expect(assertConnectorUsable('workspace', { approved: false }).id).toBe('workspace');
  });

  it('reports env presence without revealing values', () => {
    const plan = connectorEnvPlan('openai-compatible');
    expect(plan.map((item) => item.name)).toContain('LOCACODE_PROVIDER_URL');
    expect(plan.every((item) => typeof item.present === 'boolean')).toBe(true);
  });
});

describe('research presets & Iran rule', () => {
  it('ships a cautious Iran preset with explicit non-legal-advice constraints', () => {
    const preset = getResearchPreset('iran');
    expect(preset.countryCode).toBe('ir');
    expect(preset.constraints.join(' ')).toMatch(/not legal advice|legal counsel/i);
    expect(preset.disclaimers.join(' ')).toMatch(/Not legal advice/i);
    expect(RESEARCH_PRESETS.length).toBeGreaterThanOrEqual(2);
  });

  it('validates the checked-in Iran country file with dated sources', () => {
    const path = 'knowledge/country/ir/iran.md';
    const content = readFileSync(join(process.cwd(), path), 'utf8');
    const validation = validateCountryRule(content, path);
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
    const { rules, invalid } = loadCountryRules({ [path]: content });
    expect(invalid).toEqual([]);
    expect(rules[0]?.code).toBe('ir');
    expect(rules[0]?.notLegalAdvice).toBe(true);
    expect(rules[0]?.sources.every((source) => source.startsWith('https://'))).toBe(true);
  });

  it('builds a brief with the country rule and rejects uncited answers', () => {
    const content = readFileSync(join(process.cwd(), 'knowledge/country/ir/iran.md'), 'utf8');
    const rule = loadCountryRules({ 'knowledge/country/ir/iran.md': content }).rules[0]!;
    const brief = buildPresetBrief('iran', rule);
    expect(brief).toContain('Not legal advice');
    expect(brief).toContain('Iran');
    expect(brief).toContain(rule.sources[0]);

    const bad = validatePresetAnswer('iran', { findings: [], citations: [] });
    expect(bad.ok).toBe(false);
    expect(bad.problems.length).toBeGreaterThan(0);

    const good = validatePresetAnswer('iran', {
      findings: [
        {
          claim: 'Availability of foreign registries must be verified per network. This is not legal advice.',
          citation: { url: 'https://example.gov/iran' },
        },
      ],
      citations: [{ url: 'https://example.gov/iran' }],
      warning: 'Re-verify every source before relying on it.',
    });
    expect(good.ok).toBe(true);
  });
});
