import { describe, expect, it } from 'vitest';
import {
  describeSource,
  modelUsage,
  parseAppCommand,
  parseModelCommand,
  tokenizeCommand,
} from '../src/core/model/command';
import { isLocaError } from '../src/core/errors';

function expectValidation(fn: () => unknown, pattern?: RegExp) {
  try {
    fn();
    throw new Error('expected a validation error');
  } catch (error) {
    expect(isLocaError(error)).toBe(true);
    if (isLocaError(error) && pattern) expect(error.userMessage).toMatch(pattern);
  }
}

describe('model command parser', () => {
  it('parses every documented subcommand', () => {
    expect(parseModelCommand('/model recommend')).toEqual({ kind: 'recommend' });
    expect(parseModelCommand('/model search qwen coder gguf --limit 5')).toEqual({
      kind: 'search',
      query: 'qwen coder gguf',
      limit: 5,
    });
    expect(parseModelCommand('/model pull owner/repo')).toMatchObject({
      kind: 'pull',
      source: 'owner/repo',
      flags: {},
    });
    expect(
      parseModelCommand(
        '/model pull owner/repo:file.gguf --quant q4_k_m --tier big --roles planner,coder --ctx 16384 --engine llama-server --mirror https://hf-mirror.com --force',
      ),
    ).toMatchObject({
      kind: 'pull',
      source: 'owner/repo:file.gguf',
      flags: {
        quant: 'Q4_K_M',
        tier: 'big',
        roles: ['planner', 'coder'],
        contextWindow: 16384,
        engine: 'llama-server',
        mirror: 'https://hf-mirror.com',
        force: true,
      },
    });
    expect(parseModelCommand('/model import "C:\\Models\\my model.gguf" --tier small')).toMatchObject({
      kind: 'import',
      path: 'C:\\Models\\my model.gguf',
      flags: { tier: 'small' },
    });
    expect(parseModelCommand('/model list')).toEqual({ kind: 'list' });
    expect(parseModelCommand('/model info abc')).toEqual({ kind: 'info', id: 'abc' });
    expect(parseModelCommand('/model assign abc --tier small --roles research,compactor')).toMatchObject({
      kind: 'assign',
      id: 'abc',
      tier: 'small',
      roles: ['research', 'compactor'],
    });
    expect(parseModelCommand('/model remove abc')).toEqual({ kind: 'remove', id: 'abc' });
    expect(parseModelCommand('/model verify abc')).toEqual({ kind: 'verify', id: 'abc' });
    expect(parseModelCommand('/model doctor')).toEqual({ kind: 'doctor' });
    expect(parseModelCommand('/model doctor abc')).toEqual({ kind: 'doctor', id: 'abc' });
  });

  it('rejects ambiguous or invalid input without guessing', () => {
    expectValidation(() => parseModelCommand('/model pull'), /Usage/);
    expectValidation(() => parseModelCommand('/model pull a b'), /extra arguments/i);
    expectValidation(() => parseModelCommand('/model pull x --tier huge'), /Unknown tier/);
    expectValidation(() => parseModelCommand('/model pull x --roles wizard'), /Unknown role/);
    expectValidation(() => parseModelCommand('/model pull x --ctx 12'), /between 512/);
    expectValidation(() => parseModelCommand('/model pull x --mirror ftp://x'), /http/i);
    expectValidation(() => parseModelCommand('/model pull x --nope'), /Unknown option/);
    expectValidation(() => parseModelCommand('/model search q --limit 0'), /between 1 and 50/);
    expectValidation(() => parseModelCommand('/model assign x'), /requires --tier/);
    expectValidation(() => parseModelCommand('/model'), /Missing/);
    expectValidation(() => tokenizeCommand('"unterminated'), /Unterminated/);
  });

  it('describes sources without inventing URLs', () => {
    expect(describeSource('owner/repo')).toEqual({ type: 'huggingface', repo: 'owner/repo' });
    expect(describeSource('owner/repo:model.gguf')).toEqual({
      type: 'huggingface',
      repo: 'owner/repo',
      file: 'model.gguf',
    });
    const direct = 'https://example.com/model.gguf?download=true';
    expect(describeSource(direct)).toEqual({ type: 'direct', url: direct });
    expect(describeSource('C:\\models\\x.gguf')).toEqual({ type: 'local', path: 'C:\\models\\x.gguf' });
    expect(describeSource('./models/x.gguf')).toEqual({ type: 'local', path: './models/x.gguf' });
    expectValidation(() => describeSource('https://example.com/model.zip'), /GGUF/);
    expectValidation(() => describeSource('not-a-repo'), /owner\/name/);
  });

  it('routes app-level commands', () => {
    expect(parseAppCommand('/model help')).toEqual({ kind: 'help', raw: '/model help' });
    expect(parseAppCommand('/compact focus on auth')).toEqual({
      kind: 'compact',
      focus: 'focus on auth',
      raw: '/compact focus on auth',
    });
    expect(parseAppCommand('/context')).toMatchObject({ kind: 'context' });
    expect(parseAppCommand('/memory')).toMatchObject({ kind: 'memory' });
    expect(parseAppCommand('/resume')).toMatchObject({ kind: 'resume' });
    expect(parseAppCommand('hello')).toMatchObject({ kind: 'chat' });
    expect(parseAppCommand('/model list')).toMatchObject({ kind: 'model' });
  });

  it('publishes usage text', () => {
    expect(modelUsage()).toMatch(/Model Command Console/);
    expect(modelUsage()).toMatch(/\/model pull/);
  });
});
