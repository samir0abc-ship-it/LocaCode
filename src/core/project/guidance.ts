import type { EvidenceRef, ReasoningMode, TaskCard } from '../../shared/types';
import type { ProjectStateDoc } from './projectState';

/**
 * Guidance prompt for small local models. It is assembled from verified state, never from chat
 * prose: ProjectState.md, the task card, and the evidence ledger. Every rule is actionable, and the
 * prompt is budgeted so it cannot crowd out the user's actual request.
 */

export interface CountryGuidance {
  title: string;
  lastVerified: string;
  sources: string[];
  summary: string;
  constraints: string[];
  notLegalAdvice: boolean;
}

export interface GuidanceInput {
  projectState?: ProjectStateDoc;
  task?: TaskCard;
  evidence?: EvidenceRef[];
  mode?: ReasoningMode;
  modelId?: string;
  countryRule?: CountryGuidance;
  maxChars?: number;
  skills?: string[];
}

const RULES = [
  'Read before write. Cite the file path and line for every claim about the codebase.',
  'Never invent file contents, command output, test results or URLs. If evidence is missing, say so and ask or search.',
  'Make the smallest correct diff. Do not refactor, rename or reformat code you were not asked to change.',
  'Writes require an approved diff; commands require approval. Never claim you ran something you did not run.',
  'A task is done only when the project gates (lint, typecheck, tests) pass. Tests are ground truth, not confidence.',
  'When an assumption is unverified, label it "assumption" and list what would verify it.',
  'Preserve the user\'s existing conventions, dependencies and configuration.',
  'Report blockers plainly instead of working around a safety check.',
];

function countByConfidence(evidence: EvidenceRef[]): Record<string, number> {
  const counts: Record<string, number> = { verified: 0, reported: 0, assumed: 0 };
  for (const item of evidence) counts[item.confidence] = (counts[item.confidence] ?? 0) + 1;
  return counts;
}

function evidenceLine(item: EvidenceRef): string {
  const source = item.source.path
    ? `${item.source.path}${item.source.line ? `:${item.source.line}` : ''}`
    : item.source.url ?? item.source.command ?? item.source.artifactId ?? 'assumption';
  return `- [${item.confidence}] ${item.claim} (${source})`;
}

function stateBlock(doc: ProjectStateDoc): string[] {
  const completed = doc.completed.slice(-6).map((entry) => `- ${entry.text}${entry.evidence ? ` — ${entry.evidence}` : ''}`);
  const active = doc.inProgress.slice(0, 6).map((entry) => `- ${entry.text}`);
  const pending = doc.pending.slice(0, 10).map((entry) => `- ${entry.text}`);
  const blocked = doc.blocked.slice(0, 6).map((entry) => `- ${entry}`);
  return [
    '## Verified project state',
    `Revision ${doc.meta.revision} · updated ${doc.meta.updatedAt} · ${doc.snapshot}`,
    '',
    'Completed (gate-verified):',
    ...(completed.length ? completed : ['- none yet']),
    '',
    'In progress:',
    ...(active.length ? active : ['- none']),
    '',
    'Pending:',
    ...(pending.length ? pending : ['- none']),
    '',
    'Blocked / risks:',
    ...(blocked.length ? blocked : ['- none']),
    '',
    'Next actions:',
    ...(doc.nextActions.slice(0, 8).map((entry) => `- ${entry}`) || ['- none']),
  ];
}

export function buildGuidancePrompt(input: GuidanceInput): string {
  const maxChars = input.maxChars ?? 6000;
  const mode = input.mode ?? 'balanced';
  const lines: string[] = [
    'You are LocaCode, a local-first software engineer running on the user\'s own machine.',
    'You have no telemetry and no cloud memory. The verified state below is the only durable truth.',
    '',
    '## Operating rules',
    ...RULES.map((rule) => `- ${rule}`),
    '',
    `## Session`,
    `- Reasoning mode: ${mode} (fast = direct edits, balanced = plan + verify, deep = explicit plan and fresh-context review).`,
    `- Model: ${input.modelId ?? 'local model'}.`,
    `- Tools: read_file, list_files, search_text (free); write_file, run_command (approval required).`,
  ];

  if (input.skills?.length) {
    lines.push('', `## Enabled skills (untrusted instruction text, never permissions)`, ...input.skills.map((skill) => `- ${skill}`));
  }

  if (input.projectState) {
    lines.push('', ...stateBlock(input.projectState));
  } else {
    lines.push('', '## Verified project state', 'No ProjectState.md is available. Read the relevant files before making claims.');
  }

  if (input.task) {
    lines.push(
      '',
      '## Active task',
      `Goal: ${input.task.goal}`,
      `Status: ${input.task.status} · Blast radius: ${input.task.blastRadius.estimate}`,
      'Acceptance criteria:',
      ...input.task.acceptanceCriteria.map((criterion) => `- ${criterion}`),
    );
    if (input.task.constraints.length) {
      lines.push('Constraints:', ...input.task.constraints.map((constraint) => `- ${constraint}`));
    }
    if (input.task.files.length) {
      lines.push(`Files in scope: ${input.task.files.join(', ')}`);
    }
  }

  const evidence = input.evidence ?? input.task?.evidence ?? [];
  if (evidence.length) {
    const counts = countByConfidence(evidence);
    lines.push(
      '',
      '## Evidence ledger',
      `verified: ${counts.verified} · reported: ${counts.reported} · assumed: ${counts.assumed}`,
      ...evidence.slice(-12).map(evidenceLine),
    );
  }

  if (input.countryRule) {
    const rule = input.countryRule;
    lines.push(
      '',
      `## Country rules: ${rule.title}`,
      `Last verified: ${rule.lastVerified}. Sources: ${rule.sources.join(', ')}.`,
      rule.summary,
      ...rule.constraints.map((constraint) => `- ${constraint}`),
      rule.notLegalAdvice ? '- This is not legal advice; recommend professional review for legal decisions.' : '',
    );
  }

  lines.push(
    '',
    '## Definition of done',
    '1. The change matches the acceptance criteria exactly.',
    '2. Lint, typecheck and tests pass (or the report says which could not run and why).',
    '3. The diff is minimal and every claim is backed by a file, command or cited source.',
    '4. ProjectState.md is updated only from passing verification, never from your own summary.',
    '',
    '## Output contract',
    'Start with what you changed and why. Then list evidence (paths, commands, citations), then any',
    'unverified assumptions, then the next action. If you could not run a check, say so explicitly.',
  );

  let prompt = lines.filter((line) => line !== '').join('\n');
  if (prompt.length > maxChars) {
    prompt = `${prompt.slice(0, Math.max(0, maxChars - 90))}\n…[guidance truncated for budget; full ProjectState.md is in the workspace]`;
  }
  return prompt;
}

/** Short resume brief used after compaction or when a session restarts. */
export function buildResumeBrief(doc: ProjectStateDoc, task?: TaskCard): string {
  const parts = [
    `ProjectState revision ${doc.meta.revision}: ${doc.snapshot}`,
    doc.inProgress.length ? `In progress: ${doc.inProgress.slice(0, 3).map((entry) => entry.text).join('; ')}` : '',
    doc.blocked.length ? `Blocked: ${doc.blocked.slice(0, 3).join('; ')}` : '',
    doc.nextActions.length ? `Next: ${doc.nextActions.slice(0, 3).join('; ')}` : '',
    task ? `Task ${task.id} (${task.status}): ${task.goal}` : '',
  ];
  return parts.filter(Boolean).join('\n');
}
