import { LocaError } from '../errors';
import { redactSecrets } from '../util';

/**
 * Dedicated secret scanner. `redactSecrets` masks known token shapes for display; this scanner is
 * the gate: it reports where a secret sits in a diff or log, refuses to echo the value, and can
 * block a write. It intentionally over-reports rather than letting a credential reach disk or chat.
 */

export type SecretSeverity = 'critical' | 'high' | 'medium';

export interface SecretRule {
  id: string;
  label: string;
  severity: SecretSeverity;
  pattern: RegExp;
}

export interface SecretFinding {
  rule: string;
  label: string;
  severity: SecretSeverity;
  line: number;
  column: number;
  preview: string;
}

export const SECRET_RULES: SecretRule[] = [
  {
    id: 'private-key',
    label: 'Private key block',
    severity: 'critical',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  { id: 'aws-access-key', label: 'AWS access key id', severity: 'critical', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'aws-secret', label: 'AWS secret access key assignment', severity: 'critical', pattern: /\baws_secret_access_key\b\s*[:=]\s*\S{20,}/gi },
  { id: 'github-token', label: 'GitHub token', severity: 'critical', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { id: 'github-pat', label: 'GitHub fine-grained token', severity: 'critical', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { id: 'openai-key', label: 'OpenAI-style API key', severity: 'critical', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'anthropic-key', label: 'Anthropic API key', severity: 'critical', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'google-key', label: 'Google API key', severity: 'critical', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { id: 'slack-token', label: 'Slack token', severity: 'critical', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { id: 'stripe-key', label: 'Stripe secret key', severity: 'critical', pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { id: 'npm-token', label: 'npm token', severity: 'critical', pattern: /\bnpm_[A-Za-z0-9]{30,}\b/g },
  { id: 'huggingface-token', label: 'Hugging Face token', severity: 'critical', pattern: /\bhf_[A-Za-z0-9]{30,}\b/g },
  {
    id: 'jwt',
    label: 'JSON Web Token',
    severity: 'high',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    id: 'bearer',
    label: 'Authorization bearer value',
    severity: 'high',
    pattern: /authorization\s*:\s*bearer\s+(?!\[REDACTED\])[^\s"'`]{8,}/gi,
  },
  {
    id: 'connection-string',
    label: 'Connection string with password',
    severity: 'high',
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:@/]+:[^\s@/]{4,}@/gi,
  },
  {
    id: 'env-assignment',
    label: 'Secret-looking environment assignment',
    severity: 'high',
    pattern: /\b[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*["']?[^\s"']{8,}/g,
  },
  {
    id: 'generic-assignment',
    label: 'Credential-like assignment',
    severity: 'medium',
    pattern: /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|passwd|secret)\b\s*[:=]\s*["'`][^"'`\s]{8,}["'`]/gi,
  },
];

function mask(value: string): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (compact.length <= 8) return '…';
  return `${compact.slice(0, 4)}…${compact.slice(-2)} (${compact.length} chars)`;
}

function lineAndColumn(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let lastBreak = -1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastBreak = i;
    }
  }
  return { line, column: index - lastBreak };
}

export function scanSecrets(text: string, options: { includeContextLines?: boolean } = {}): SecretFinding[] {
  if (!text) return [];
  const findings: SecretFinding[] = [];
  const seen = new Set<string>();
  for (const rule of SECRET_RULES) {
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      const index = match.index;
      const { line, column } = lineAndColumn(text, index);
      const key = `${rule.id}:${line}:${column}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        rule: rule.id,
        label: rule.label,
        severity: rule.severity,
        line,
        column,
        preview: mask(match[0]),
      });
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  if (options.includeContextLines) {
    // Added diff lines are the ones that reach disk; a removed line is informational only.
    const added = new Set<number>();
    text.split('\n').forEach((lineText, index) => {
      if (lineText.startsWith('+') && !lineText.startsWith('+++')) added.add(index + 1);
    });
    if (added.size > 0) {
      return findings.filter((finding) => added.has(finding.line));
    }
  }
  return findings.sort((a, b) => a.line - b.line || a.column - b.column);
}

export function isBlocking(finding: SecretFinding): boolean {
  return finding.severity === 'critical' || finding.severity === 'high';
}

export function summarizeFindings(findings: SecretFinding[], limit = 6): string {
  if (findings.length === 0) return 'No secret patterns detected.';
  const blocking = findings.filter(isBlocking).length;
  const lines = findings
    .slice(0, limit)
    .map((finding) => `line ${finding.line}: ${finding.label} (${finding.preview})`);
  return `${findings.length} finding(s), ${blocking} blocking. ${lines.join('; ')}${findings.length > limit ? ' …' : ''}`;
}

/**
 * Refuses content that would write a credential. The error deliberately omits the value so it is
 * safe to show in the UI, logs and chat.
 */
export function assertNoSecrets(text: string, label: string): void {
  const findings = scanSecrets(text, { includeContextLines: true });
  const blocking = findings.filter(isBlocking);
  if (blocking.length > 0) {
    throw new LocaError(
      'SECRET_DETECTED',
      `Refusing to ${label}: ${blocking.length} likely secret(s) detected. ${summarizeFindings(blocking)}`,
      { details: { findings: blocking.map(({ preview: _preview, ...rest }) => rest) } },
    );
  }
}

export function scrubForDisplay(text: string): { text: string; findings: SecretFinding[] } {
  const findings = scanSecrets(text);
  return { text: redactSecrets(text), findings };
}
