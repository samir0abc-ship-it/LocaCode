import { LocaError } from '../errors';
import type { CountryRuleSet } from './country';

/**
 * Research presets. A preset never answers a question by itself: it produces the queries, the
 * source requirements and the caution text that the research service must satisfy before a claim
 * reaches the user. Country presets stay jurisdiction-aware and explicitly non-legal-advice.
 */

export interface ResearchPreset {
  id: string;
  label: string;
  description: string;
  countryCode?: string;
  queries: string[];
  requiredSources: string[];
  constraints: string[];
  disclaimers: string[];
}

export const RESEARCH_PRESETS: ResearchPreset[] = [
  {
    id: 'iran',
    label: 'Iran · offline-first constraints',
    description:
      'Cautious, sourced research for building and shipping software from or for Iran under connectivity and payment constraints.',
    countryCode: 'ir',
    queries: [
      'Iran internet restrictions developer services official 2026',
      'Iran sanctions software export compliance official guidance',
      'Iran npm pypi mirror package registry access',
      'Iran payment gateway developer API official documentation',
    ],
    requiredSources: [
      'Official sanctions or regulator page (treasury, foreign ministry, UN)',
      'Official registry or platform documentation for any service claim',
      'A dated mirror/connectivity report for availability claims',
    ],
    constraints: [
      'Do not advise circumventing sanctions, export controls, or local law.',
      'Prefer offline-first architecture: local models, local storage, no mandatory cloud.',
      'Treat availability of any foreign API or registry as unverified until a dated source confirms it.',
      'Flag payment, banking and identity requirements as high-risk assumptions.',
      'This is not legal advice; recommend qualified local counsel for legal decisions.',
    ],
    disclaimers: [
      'Not legal advice.',
      'Rules change; re-verify every source before relying on it.',
      'This preset does not provide workarounds for sanctions or export controls.',
    ],
  },
  {
    id: 'oss-release',
    label: 'Open-source release readiness',
    description: 'Verify licensing, notices, CI and packaging before a public release.',
    queries: [
      'Apache-2.0 NOTICE requirements',
      'electron-builder code signing Windows best practice',
      'SBOM generation Node.js official tooling',
    ],
    requiredSources: ['The license text in the repository', 'Official project or vendor documentation', 'CI logs from this repository'],
    constraints: [
      'Never claim a release artifact exists without a build log.',
      'No secrets, tokens or signing keys in the repository.',
      'Publish only when the user explicitly asks.',
    ],
    disclaimers: ['License compliance depends on the actual dependency tree; verify with a scanner.'],
  },
];

export function getResearchPreset(id: string): ResearchPreset {
  const preset = RESEARCH_PRESETS.find((item) => item.id === id);
  if (!preset) throw new LocaError('NOT_FOUND', `Unknown research preset: ${id}`);
  return preset;
}

export function buildPresetBrief(id: string, rule?: CountryRuleSet): string {
  const preset = getResearchPreset(id);
  const lines = [
    `# Research brief: ${preset.label}`,
    preset.description,
    '',
    '## Required sources',
    ...preset.requiredSources.map((source) => `- ${source}`),
    '',
    '## Constraints',
    ...preset.constraints.map((constraint) => `- ${constraint}`),
    '',
    '## Suggested queries',
    ...preset.queries.map((query) => `- ${query}`),
  ];
  if (rule) {
    lines.push(
      '',
      '## Country rule',
      `${rule.title} (last verified ${rule.lastVerified})`,
      rule.summary,
      ...rule.constraints.map((constraint) => `- ${constraint}`),
      `Sources: ${rule.sources.join(', ')}`,
    );
  }
  lines.push('', '## Disclaimers', ...preset.disclaimers.map((disclaimer) => `- ${disclaimer}`));
  return lines.join('\n');
}

/** A preset is satisfied only when every claim has a citation and the disclaimers are present. */
export function validatePresetAnswer(
  id: string,
  answer: { findings: Array<{ claim: string; citation: { url: string } }>; citations: unknown[]; warning?: string },
): { ok: boolean; problems: string[] } {
  const preset = getResearchPreset(id);
  const problems: string[] = [];
  if (answer.findings.length === 0) problems.push('No findings with citations.');
  if (answer.citations.length === 0) problems.push('No citations.');
  if (answer.findings.some((finding) => !finding.citation?.url)) problems.push('A finding has no citation URL.');
  if (!answer.warning || !/verif/i.test(answer.warning)) problems.push('Missing verification warning.');
  if (preset.countryCode && !answer.findings.some((finding) => /not legal advice|legal counsel/i.test(finding.claim))) {
    problems.push('Country preset answer must state that it is not legal advice.');
  }
  return { ok: problems.length === 0, problems };
}
