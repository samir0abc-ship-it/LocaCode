import type { PermissionTier } from '../../shared/types';

export interface CommandRisk {
  tier: PermissionTier;
  risk: 'low' | 'medium' | 'high' | 'critical';
  requiresApproval: boolean;
  reasons: string[];
  categories: string[];
}

const DESTRUCTIVE: RegExp[] = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-rf|-fr)\b/i,
  /\b(del|erase)\s+\/[a-z]*[sqf]/i,
  /\bremove-item\b[^\n]*-recurse/i,
  /\b(rmdir|rd)\s+\/[sq]/i,
  /\b(format|mkfs|diskpart|fdisk)\b/i,
  /\bdd\s+if=/i,
  /\bshutdown\b|\breboot\b/i,
  /\bcipher\s+\/w/i,
  /\bgit\s+(clean\s+-[a-z]*f|reset\s+--hard|checkout\s+--\s*\.)/i,
  /\bgit\s+push\s+[^\n]*--force/i,
  /:\s*\(\s*\)\s*\{.*\};\s*:/i,
  /\bchmod\s+-R\s+777\b/i,
  /\btruncate\s+-s\s*0\b/i,
];

const DEPLOY: RegExp[] = [
  /\bnpm\s+publish\b/i,
  /\bpnpm\s+publish\b/i,
  /\byarn\s+npm\s+publish\b/i,
  /\bgit\s+push\b/i,
  /\bgh\s+release\b/i,
  /\bdocker\s+push\b/i,
  /\bkubectl\s+apply\b/i,
  /\bterraform\s+apply\b/i,
  /\baws\s+(deploy|cloudformation|s3\s+(cp|sync))\b/i,
  /\bvercel\s+(deploy|--prod)\b/i,
  /\bnetlify\s+deploy\b/i,
  /\bflyctl\s+deploy\b/i,
];

const NETWORK: RegExp[] = [
  /\b(curl|wget)\b/i,
  /\binvoke-webrequest\b/i,
  /\b(iwr|irm)\b/i,
  /\bssh\b|\bscp\b|\bsftp\b/i,
  /\bnc\b|\bnetcat\b/i,
  /\bgit\s+(clone|fetch|pull)\b/i,
  /\bdocker\s+pull\b/i,
  /\bpip\s+install\b|\bnpm\s+(install|ci|update)\b|\bpnpm\s+(add|install)\b|\byarn\s+(add|install)\b/i,
  /\bgo\s+get\b|\bcargo\s+(install|add)\b/i,
];

const DANGEROUS_EXEC: RegExp[] = [
  /\bpowershell\b[^\n]*-(enc|encodedcommand)\b/i,
  /\bbash\s+-c\b|\bsh\s+-c\b|\bcmd\s+\/c\b/i,
  /\bsudo\b|\brunas\b/i,
  /\bcurl\b[^\n]*\|\s*(ba)?sh\b/i,
  /\bwget\b[^\n]*\|\s*(ba)?sh\b/i,
  /\biex\b|\binvoke-expression\b/i,
];

const SECRET_ACCESS: RegExp[] = [
  /(^|[\s\\/])\.env(\.|$)/i,
  /id_rsa|id_ed25519|\.pem$|\.pfx$|\.keystore$/i,
  /credentials|secrets?\.(json|ya?ml|toml)$/i,
];

export function classifyCommand(command: string): CommandRisk {
  const text = command.trim();
  const reasons: string[] = [];
  const categories = new Set<string>();
  let tier: PermissionTier = 'exec';
  let risk: CommandRisk['risk'] = 'low';

  const bump = (nextTier: PermissionTier, nextRisk: CommandRisk['risk'], category: string, reason: string) => {
    const order: PermissionTier[] = ['read', 'write', 'exec', 'network', 'destructive', 'deploy', 'model-download'];
    const severity: Array<CommandRisk['risk']> = ['low', 'medium', 'high', 'critical'];
    if (order.indexOf(nextTier) > order.indexOf(tier)) tier = nextTier;
    if (severity.indexOf(nextRisk) > severity.indexOf(risk)) risk = nextRisk;
    categories.add(category);
    reasons.push(reason);
  };

  if (!text) {
    return { tier: 'exec', risk: 'medium', requiresApproval: true, reasons: ['Empty command.'], categories: ['invalid'] };
  }
  if (/[;&|]{1,2}\s*(rm|del|format|shutdown|curl|wget|powershell|bash|sh)\b/i.test(text) || /\|\s*(ba)?sh\b/i.test(text)) {
    bump('destructive', 'critical', 'chaining', 'Command chains or pipes into a shell; injection risk.');
  }
  for (const pattern of DESTRUCTIVE) {
    if (pattern.test(text)) bump('destructive', 'critical', 'destructive', `Destructive pattern: ${pattern.source}`);
  }
  for (const pattern of DEPLOY) {
    if (pattern.test(text)) bump('deploy', 'high', 'deploy', `Deploy/publish pattern: ${pattern.source}`);
  }
  for (const pattern of NETWORK) {
    if (pattern.test(text)) bump('network', 'medium', 'network', `Network access pattern: ${pattern.source}`);
  }
  for (const pattern of DANGEROUS_EXEC) {
    if (pattern.test(text)) bump('destructive', 'critical', 'exec', `Unsafe execution pattern: ${pattern.source}`);
  }
  for (const pattern of SECRET_ACCESS) {
    if (pattern.test(text)) {
      bump('network', 'medium', 'secrets', 'Command may read or transmit secret material.');
      reasons.push('Reads a likely secret file; never print contents to logs.');
    }
  }

  return {
    tier,
    risk,
    requiresApproval: true,
    reasons: reasons.length ? reasons : ['Execution requires user approval.'],
    categories: Array.from(categories),
  };
}

export function isAlwaysApproval(tier: PermissionTier): boolean {
  return ['destructive', 'network', 'deploy', 'model-download', 'exec'].includes(tier);
}
