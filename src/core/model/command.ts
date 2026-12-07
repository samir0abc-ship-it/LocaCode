import { LocaError } from '../errors';
import type { EngineKind, ModelRole, Tier } from '../../shared/types';

export type ModelPullFlags = {
  quant?: string;
  tier?: Tier;
  roles?: ModelRole[];
  contextWindow?: number;
  engine?: EngineKind;
  mirror?: string;
  force?: boolean;
};

export type ModelCommand =
  | { kind: 'recommend' }
  | { kind: 'search'; query: string; limit: number }
  | { kind: 'pull'; source: string; flags: ModelPullFlags }
  | { kind: 'import'; path: string; flags: ModelPullFlags }
  | { kind: 'list' }
  | { kind: 'info'; id: string }
  | { kind: 'assign'; id: string; tier?: Tier; roles?: ModelRole[] }
  | { kind: 'remove'; id: string }
  | { kind: 'verify'; id: string }
  | { kind: 'doctor'; id?: string };

export type AppCommand =
  | { kind: 'model'; command: ModelCommand; raw: string }
  | { kind: 'compact'; focus?: string; raw: string }
  | { kind: 'context'; raw: string }
  | { kind: 'memory'; raw: string }
  | { kind: 'resume'; raw: string }
  | { kind: 'help'; raw: string }
  | { kind: 'chat'; raw: string };

const TIERS: Tier[] = ['small', 'big', 'nano', 'embedder', 'custom'];
const ROLES: ModelRole[] = [
  'planner',
  'coder',
  'reviewer',
  'research',
  'embeddings',
  'compactor',
  'router',
  'summarizer',
  'tester',
];
const ENGINES: EngineKind[] = ['auto', 'embedded', 'llama-server', 'mock', 'remote'];

export function tokenizeCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (const ch of input.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (quote) {
    throw new LocaError('VALIDATION', 'Unterminated quote in command.');
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

export function modelUsage(): string {
  return [
    'Model Command Console',
    '  /model recommend',
    '  /model search <query> [--limit N]',
    '  /model pull <hf-repo | hf-repo:file | direct-gguf-url> [options]',
    '  /model import <local-path> [options]',
    '  /model list',
    '  /model info <id>',
    '  /model assign <id> --tier <tier> --roles <role,role>',
    '  /model remove <id>',
    '  /model verify <id>',
    '  /model doctor [<id>]',
    '',
    'Options: --quant Q4_K_M --tier small|big|nano|embedder|custom',
    '         --roles planner,coder,reviewer,research,embeddings,compactor',
    '         --ctx N --engine auto|embedded|llama-server|mock|remote',
    '         --mirror <base-url> --force',
    '',
    'Pull/import require approval. Incompatible hardware requires --force and is never auto-loaded.',
  ].join('\n');
}

function parseFlags(tokens: string[]): { positional: string[]; flags: ModelPullFlags } {
  const positional: string[] = [];
  const flags: ModelPullFlags = {};
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const [rawName, inlineValue] = token.slice(2).split('=', 2) as [string, string | undefined];
    const name = rawName.endsWith('*') ? rawName.slice(0, -1) : rawName;
    const readValue = (): string => {
      if (inlineValue !== undefined) return inlineValue;
      const next = tokens[i + 1];
      if (!next || next.startsWith('--')) {
        throw new LocaError('VALIDATION', `Option --${name} requires a value.`);
      }
      i++;
      return next;
    };
    const boolean = (): boolean => {
      if (inlineValue !== undefined) {
        if (inlineValue === 'true') return true;
        if (inlineValue === 'false') return false;
        throw new LocaError('VALIDATION', `Option --${name} expects true or false.`);
      }
      return true;
    };

    switch (name) {
      case 'quant':
        flags.quant = readValue().toUpperCase();
        break;
      case 'tier': {
        const value = readValue().toLowerCase() as Tier;
        if (!TIERS.includes(value)) {
          throw new LocaError('VALIDATION', `Unknown tier "${value}". Expected: ${TIERS.join(', ')}.`);
        }
        flags.tier = value;
        break;
      }
      case 'roles': {
        const values = readValue()
          .split(',')
          .map((role) => role.trim().toLowerCase())
          .filter(Boolean);
        for (const role of values) {
          if (!ROLES.includes(role as ModelRole)) {
            throw new LocaError(
              'VALIDATION',
              `Unknown role "${role}". Expected one of: ${ROLES.join(', ')}.`,
            );
          }
        }
        flags.roles = values as ModelRole[];
        break;
      }
      case 'ctx': {
        const value = Number(readValue());
        if (!Number.isInteger(value) || value < 512 || value > 1_048_576) {
          throw new LocaError('VALIDATION', 'Option --ctx must be an integer between 512 and 1048576.');
        }
        flags.contextWindow = value;
        break;
      }
      case 'engine': {
        const value = readValue().toLowerCase() as EngineKind;
        if (!ENGINES.includes(value)) {
          throw new LocaError('VALIDATION', `Unknown engine "${value}". Expected: ${ENGINES.join(', ')}.`);
        }
        flags.engine = value;
        break;
      }
      case 'mirror': {
        const value = readValue();
        if (!/^https?:\/\//i.test(value)) {
          throw new LocaError('VALIDATION', 'Option --mirror must be an http(s) base URL.');
        }
        flags.mirror = value.replace(/\/+$/, '');
        break;
      }
      case 'force':
        flags.force = boolean();
        break;
      case 'limit':
        throw new LocaError('VALIDATION', '--limit is only valid for /model search.');
      default:
        throw new LocaError('VALIDATION', `Unknown option --${name}. See /model for usage.`);
    }
  }
  return { positional, flags };
}

export function parseModelCommand(input: string): ModelCommand {
  const tokens = tokenizeCommand(input);
  if (tokens[0] === '/model') tokens.shift();
  const sub = tokens.shift();
  if (!sub) throw new LocaError('VALIDATION', 'Missing /model subcommand. Use /model recommend, search, pull, import, list, info, assign, remove, verify or doctor.');

  switch (sub) {
    case 'recommend':
      if (tokens.length) throw new LocaError('VALIDATION', '/model recommend takes no arguments.');
      return { kind: 'recommend' };
    case 'search': {
      const limitIndex = tokens.indexOf('--limit');
      let limit = 10;
      let queryTokens = tokens;
      if (limitIndex >= 0) {
        const value = Number(tokens[limitIndex + 1]);
        if (!Number.isInteger(value) || value < 1 || value > 50) {
          throw new LocaError('VALIDATION', '--limit must be an integer between 1 and 50.');
        }
        limit = value;
        queryTokens = [...tokens.slice(0, limitIndex), ...tokens.slice(limitIndex + 2)];
      }
      const query = queryTokens.join(' ').trim();
      if (!query) throw new LocaError('VALIDATION', 'Usage: /model search <query> [--limit N]');
      return { kind: 'search', query, limit };
    }
    case 'pull': {
      const { positional, flags } = parseFlags(tokens);
      if (positional.length === 0) {
        throw new LocaError('VALIDATION', 'Usage: /model pull <hf-repo | hf-repo:file | direct-gguf-url> [options]');
      }
      if (positional.length > 1) {
        throw new LocaError('VALIDATION', 'Unexpected extra arguments. Quote paths containing spaces.');
      }
      return { kind: 'pull', source: positional[0]!, flags };
    }
    case 'import': {
      const { positional, flags } = parseFlags(tokens);
      if (positional.length !== 1) {
        throw new LocaError('VALIDATION', 'Usage: /model import <local-path> [options]');
      }
      return { kind: 'import', path: positional[0]!, flags };
    }
    case 'list':
      return { kind: 'list' };
    case 'info': {
      if (tokens.length !== 1) throw new LocaError('VALIDATION', 'Usage: /model info <id>');
      return { kind: 'info', id: tokens[0]! };
    }
    case 'assign': {
      const [id, ...rest] = tokens;
      if (!id) throw new LocaError('VALIDATION', 'Usage: /model assign <id> --tier <tier> --roles <role,role>');
      const { positional, flags } = parseFlags(rest);
      if (positional.length) throw new LocaError('VALIDATION', 'Unexpected extra arguments to /model assign.');
      if (!flags.tier && !flags.roles) {
        throw new LocaError('VALIDATION', '/model assign requires --tier and/or --roles.');
      }
      return { kind: 'assign', id, ...(flags.tier ? { tier: flags.tier } : {}), ...(flags.roles ? { roles: flags.roles } : {}) };
    }
    case 'remove': {
      if (tokens.length !== 1) throw new LocaError('VALIDATION', 'Usage: /model remove <id>');
      return { kind: 'remove', id: tokens[0]! };
    }
    case 'verify': {
      if (tokens.length !== 1) throw new LocaError('VALIDATION', 'Usage: /model verify <id>');
      return { kind: 'verify', id: tokens[0]! };
    }
    case 'doctor': {
      if (tokens.length > 1) throw new LocaError('VALIDATION', 'Usage: /model doctor [<id>]');
      return tokens.length === 1 ? { kind: 'doctor', id: tokens[0]! } : { kind: 'doctor' };
    }
    default:
      throw new LocaError('VALIDATION', `Unknown /model subcommand "${sub}". See /model for usage.`);
  }
}

export function parseAppCommand(input: string): AppCommand {
  const raw = input.trim();
  if (!raw.startsWith('/')) return { kind: 'chat', raw };
  if (raw === '/model' || raw === '/model help') return { kind: 'help', raw };
  if (raw.startsWith('/model ')) {
    return { kind: 'model', command: parseModelCommand(raw), raw };
  }
  if (raw === '/compact' || raw.startsWith('/compact ')) {
    const focus = raw.slice('/compact'.length).trim();
    return { kind: 'compact', ...(focus ? { focus } : {}), raw };
  }
  if (raw === '/context') return { kind: 'context', raw };
  if (raw === '/memory') return { kind: 'memory', raw };
  if (raw === '/resume') return { kind: 'resume', raw };
  if (raw === '/help' || raw === '/model help') return { kind: 'help', raw };
  return {
    kind: 'chat',
    raw,
  };
}

/** Parses a Hugging Face source string without guessing: owner/repo, owner/repo:file, or URL. */
export function describeSource(source: string): {
  type: 'huggingface' | 'direct' | 'local';
  repo?: string;
  file?: string;
  url?: string;
  path?: string;
} {
  if (/^https?:\/\//i.test(source)) {
    if (!/\.gguf(\?|$)/i.test(source)) {
      throw new LocaError(
        'UNSUPPORTED_FORMAT',
        'Direct downloads must point at a .gguf file. Non-GGUF or archive URLs are not supported.',
      );
    }
    return { type: 'direct', url: source };
  }
  if (/^[a-zA-Z]:[\\/]/.test(source) || source.startsWith('.') || source.startsWith('/') || source.includes('\\')) {
    return { type: 'local', path: source };
  }
  const colon = source.lastIndexOf(':');
  if (colon > 0) {
    const repo = source.slice(0, colon);
    const file = source.slice(colon + 1);
    if (!repo.includes('/') || !file.toLowerCase().endsWith('.gguf')) {
      throw new LocaError(
        'VALIDATION',
        'Use owner/repo for a Hugging Face repository, or owner/repo:file.gguf to select a file.',
      );
    }
    return { type: 'huggingface', repo, file };
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(source)) {
    throw new LocaError(
      'VALIDATION',
      'Expected a Hugging Face repository "owner/name", "owner/name:file.gguf", a direct .gguf URL, or a local path.',
    );
  }
  return { type: 'huggingface', repo: source };
}
