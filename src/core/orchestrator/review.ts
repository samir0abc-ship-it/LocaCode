import { hashString } from '../util';
import type { TaskCard } from '../../shared/types';

export interface ReviewFinding {
  severity: 'critical' | 'high' | 'medium' | 'low';
  category: 'security' | 'performance' | 'accessibility' | 'correctness' | 'tests' | 'scope';
  message: string;
  line?: number;
  file?: string;
}

export interface ReviewInput {
  task: TaskCard;
  diff: string;
  changedFiles: string[];
  testSummary: string[];
  mode: TaskCard['mode'];
  modelId?: string;
}

export interface ReviewCheck {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'warn' | 'manual';
  detail: string;
}

export interface ReviewVerdict {
  passed: boolean;
  findings: ReviewFinding[];
  checks: ReviewCheck[];
  prompt: string;
  freshContext: boolean;
  contextHash: string;
  advisory?: string;
}

export interface ModelReviewer {
  review(prompt: string): Promise<string>;
}

const SECURITY_PATTERNS: Array<{ pattern: RegExp; severity: ReviewFinding['severity']; message: string; category: ReviewFinding['category'] }> = [
  { pattern: /\beval\s*\(/g, severity: 'critical', message: 'eval() executes arbitrary input; remove it.', category: 'security' },
  { pattern: /\bnew\s+Function\s*\(/g, severity: 'high', message: 'new Function() is dynamic code execution.', category: 'security' },
  { pattern: /(?:child_process|execSync|exec|spawn)\s*\([^)]*(?:req\.|params\.|body\.|query\.|user|input)/gi, severity: 'critical', message: 'Shell execution with request/user input risks command injection.', category: 'security' },
  { pattern: /(?:SELECT|INSERT|UPDATE|DELETE)[^;]*\+\s*(?:req|params|body|query|user)/gi, severity: 'high', message: 'SQL built by string concatenation with untrusted input; use parameters.', category: 'security' },
  { pattern: /rejectUnauthorized\s*:\s*false/gi, severity: 'critical', message: 'TLS certificate verification disabled.', category: 'security' },
  { pattern: /NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/gi, severity: 'critical', message: 'TLS verification globally disabled.', category: 'security' },
  { pattern: /dangerouslySetInnerHTML/g, severity: 'high', message: 'dangerouslySetInnerHTML requires sanitization proof.', category: 'security' },
  { pattern: /\.innerHTML\s*=/g, severity: 'medium', message: 'innerHTML assignment can introduce XSS; prefer textContent or sanitize.', category: 'security' },
  { pattern: /(?:pickle\.loads|yaml\.load\s*\([^,)]*\)|deserialize\s*\()/g, severity: 'high', message: 'Unsafe deserialization of untrusted data.', category: 'security' },
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bAKIA[0-9A-Z]{16}\b/g, severity: 'critical', message: 'A secret appears in the diff.', category: 'security' },
  { pattern: /\bhttp:\/\/(?!localhost|127\.0\.0\.1)/g, severity: 'low', message: 'Plain HTTP endpoint in code.', category: 'security' },
  { pattern: /while\s*\(\s*true\s*\)/g, severity: 'medium', message: 'Unbounded loop; verify a guaranteed exit.', category: 'performance' },
  { pattern: /\.map\([^)]*\)\.filter\([^)]*\)\.map\(/g, severity: 'low', message: 'Multiple array passes; consider one pass if hot.', category: 'performance' },
  { pattern: /aria-hidden\s*=\s*["']true["'][^>]*tabIndex/g, severity: 'medium', message: 'Focusable element inside aria-hidden content is an accessibility bug.', category: 'accessibility' },
  { pattern: /<img(?![^>]*\balt=)[^>]*>/gi, severity: 'medium', message: 'Image without alt text.', category: 'accessibility' },
  { pattern: /\bTODO\b|\bFIXME\b|\bplaceholder implementation\b/gi, severity: 'high', message: 'Placeholder/TODO left in implementation.', category: 'correctness' },
];

export function scanDiff(diff: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const lines = diff.split('\n');
  lines.forEach((line, index) => {
    if (!line.startsWith('+') || line.startsWith('+++')) return;
    for (const rule of SECURITY_PATTERNS) {
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(line)) {
        findings.push({
          severity: rule.severity,
          category: rule.category,
          message: rule.message,
          line: index + 1,
        });
      }
    }
  });
  return findings;
}

/**
 * Fresh-context reviewer: the prompt is built ONLY from the diff, tests, acceptance criteria and
 * constraints. Conversation history is deliberately absent. Tests are ground truth.
 */
export function buildFreshReviewPrompt(input: ReviewInput): string {
  return [
    'You are a fresh-context senior reviewer. You have no access to the implementation conversation.',
    'Review ONLY the diff, test evidence and acceptance criteria below. Be adversarial and concrete.',
    'Check: correctness, security, performance, accessibility, scope creep, missing tests, secrets.',
    'Do not approve if tests fail, acceptance criteria are unmet, or the diff contains placeholders.',
    '',
    `MODE: ${input.mode}`,
    '',
    'ACCEPTANCE CRITERIA:',
    ...input.task.acceptanceCriteria.map((criterion) => `- ${criterion}`),
    '',
    'CONSTRAINTS:',
    ...(input.task.constraints.length ? input.task.constraints.map((constraint) => `- ${constraint}`) : ['- none declared']),
    '',
    'CHANGED FILES:',
    ...(input.changedFiles.length ? input.changedFiles.map((file) => `- ${file}`) : ['- none reported']),
    '',
    'TEST EVIDENCE:',
    ...(input.testSummary.length ? input.testSummary.map((line) => `- ${line}`) : ['- no tests reported']),
    '',
    'DIFF:',
    '```diff',
    input.diff || '(empty diff)',
    '```',
    '',
    'Return JSON: {"verdict":"pass"|"fail","findings":[{"severity":"critical|high|medium|low","message":"...","path":"..."}]}',
  ].join('\n');
}

export class ReviewService {
  constructor(private readonly modelReviewer?: ModelReviewer) {}

  async review(input: ReviewInput): Promise<ReviewVerdict> {
    const prompt = buildFreshReviewPrompt(input);
    const findings = scanDiff(input.diff);
    const checks: ReviewCheck[] = [];

    const testsFailed = input.testSummary.some((line) => /\b(fail|failed|error|exit code [1-9])\b/i.test(line));
    const testsPresent = input.testSummary.length > 0;
    checks.push({
      id: 'tests',
      label: 'Tests green',
      status: !testsPresent ? 'fail' : testsFailed ? 'fail' : 'pass',
      detail: testsPresent ? input.testSummary.join(' | ') : 'No test evidence supplied.',
    });
    checks.push({
      id: 'acceptance',
      label: 'Acceptance criteria explicit',
      status: input.task.acceptanceCriteria.length > 0 ? 'pass' : 'fail',
      detail: `${input.task.acceptanceCriteria.length} criteria`,
    });
    checks.push({
      id: 'diff',
      label: 'Reviewable diff',
      status: input.diff.trim().length > 0 ? 'pass' : 'fail',
      detail: input.diff.trim().length > 0 ? `${input.diff.split('\n').length} lines` : 'Empty diff.',
    });
    const security = findings.filter((finding) => finding.category === 'security');
    checks.push({
      id: 'security',
      label: 'Security scan',
      status: security.some((finding) => finding.severity === 'critical' || finding.severity === 'high')
        ? 'fail'
        : security.length
          ? 'warn'
          : 'pass',
      detail: security.length ? `${security.length} security finding(s)` : 'No security patterns matched.',
    });
    const placeholders = findings.filter((finding) => /Placeholder\/TODO/.test(finding.message));
    checks.push({
      id: 'placeholders',
      label: 'No placeholders',
      status: placeholders.length ? 'fail' : 'pass',
      detail: placeholders.length ? 'TODO/placeholder found in added lines.' : 'No placeholder markers in added lines.',
    });
    checks.push({
      id: 'scope',
      label: 'Scope within declared blast radius',
      status: input.changedFiles.every((file) => input.task.files.includes(file) || input.task.blastRadius.files.includes(file))
        ? 'pass'
        : 'warn',
      detail: `${input.changedFiles.length} changed file(s) vs ${input.task.blastRadius.files.length} declared.`,
    });
    checks.push({
      id: 'diff-secrets',
      label: 'Secret scan',
      status: findings.some((finding) => /secret/i.test(finding.message)) ? 'fail' : 'pass',
      detail: 'Added lines scanned for common secret formats.',
    });
    checks.push({
      id: 'performance',
      label: 'Performance heuristics',
      status: findings.some((finding) => finding.category === 'performance') ? 'warn' : 'pass',
      detail: 'Static heuristics only; no profiler was run.',
    });
    checks.push({
      id: 'a11y',
      label: 'Accessibility heuristics',
      status: findings.some((finding) => finding.category === 'accessibility') ? 'warn' : 'pass',
      detail: 'Static heuristics only; no screen reader pass was run.',
    });

    let advisory: string | undefined;
    if (this.modelReviewer) {
      advisory = await this.modelReviewer.review(prompt);
    }

    const blocking = findings.some((finding) => finding.severity === 'critical' || finding.severity === 'high');
    const passed = checks.every((check) => check.status !== 'fail') && !blocking;

    return {
      passed,
      findings,
      checks,
      prompt,
      freshContext: true,
      contextHash: hashString(prompt),
      ...(advisory ? { advisory } : {}),
    };
  }
}

export function assertFreshReviewPrompt(prompt: string, forbiddenHistory: string[]): void {
  for (const fragment of forbiddenHistory) {
    if (fragment && prompt.includes(fragment)) {
      throw new Error(`Reviewer prompt leaked conversation history fragment: ${fragment.slice(0, 40)}`);
    }
  }
}
