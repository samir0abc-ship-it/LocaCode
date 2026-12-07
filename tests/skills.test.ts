import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildSkillsPrompt,
  parseSkillDocument,
  parseSkillSource,
  slugifySkillId,
} from '../src/core/skills/skills';
import { SkillsStore } from '../electron/main/services/skills';

const tempDirs: string[] = [];

async function tempDir(prefix = 'locacode-skills-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

const SKILL_MD = `---
name: release-checklist
description: Verify version bumps, changelog and tests before a release.
version: 1.2.0
license: MIT
---

# Release checklist

1. Read package.json and ProjectState.md.
2. Run the project's test command.
3. Report gaps instead of guessing.
`;

describe('skill document parser', () => {
  it('reads frontmatter and keeps the instruction body', () => {
    const parsed = parseSkillDocument(SKILL_MD);
    expect(parsed.name).toBe('release-checklist');
    expect(parsed.description).toContain('Verify version bumps');
    expect(parsed.version).toBe('1.2.0');
    expect(parsed.license).toBe('MIT');
    expect(parsed.body).toContain('# Release checklist');
    expect(parsed.body).not.toContain('description:');
    expect(parsed.warnings).toEqual([]);
  });

  it('derives a name and description when frontmatter is missing, with a warning', () => {
    const parsed = parseSkillDocument('# Review PR\n\nCheck the diff for missing tests.');
    expect(parsed.name).toBe('Review PR');
    expect(parsed.description).toBe('Check the diff for missing tests.');
    expect(parsed.warnings[0]).toMatch(/frontmatter/i);
  });

  it('rejects documents without instructions or a description', () => {
    expect(() => parseSkillDocument('---\nname: x\ndescription: y\n---\n')).toThrowError(/no instructions/i);
    expect(() => parseSkillDocument('---\nname: x\n---\n\n# X\n')).toThrowError(/description/i);
  });

  it('slugifies names safely and rejects unusable ids', () => {
    expect(slugifySkillId('Release Checklist v2')).toBe('release-checklist-v2');
    expect(slugifySkillId('  déjà vu  ')).toBe('d-j-vu');
    expect(() => slugifySkillId('!!!')).toThrowError(/usable characters/i);
  });
});

describe('skill source parsing', () => {
  it('accepts repo, tree, blob, raw and shorthand forms', () => {
    expect(parseSkillSource('owner/repo')).toEqual({ kind: 'github', owner: 'owner', repo: 'repo' });
    expect(parseSkillSource('https://github.com/owner/repo')).toEqual({
      kind: 'github',
      owner: 'owner',
      repo: 'repo',
    });
    expect(parseSkillSource('https://github.com/owner/repo/tree/main/skills/demo')).toEqual({
      kind: 'github',
      owner: 'owner',
      repo: 'repo',
      ref: 'main',
      subpath: 'skills/demo',
    });
    expect(parseSkillSource('https://github.com/owner/repo/blob/main/skills/demo/SKILL.md')).toEqual({
      kind: 'raw',
      owner: 'owner',
      repo: 'repo',
      ref: 'main',
      filePath: 'skills/demo/SKILL.md',
    });
    expect(parseSkillSource('https://raw.githubusercontent.com/owner/repo/main/SKILL.md')).toEqual({
      kind: 'raw',
      owner: 'owner',
      repo: 'repo',
      ref: 'main',
      filePath: 'SKILL.md',
    });
    expect(parseSkillSource('https://example.com/skill.md')).toEqual({
      kind: 'direct',
      url: 'https://example.com/skill.md',
    });
  });

  it('rejects http, non-markdown direct links and arbitrary GitHub pages', () => {
    expect(() => parseSkillSource('http://github.com/owner/repo')).toThrowError(/https/i);
    expect(() => parseSkillSource('https://example.com/page.html')).toThrowError(/\.md/);
    expect(() => parseSkillSource('https://github.com/owner/repo/issues')).toThrowError(/tree/i);
  });
});

describe('skills prompt', () => {
  it('labels third-party instructions and respects the budget', () => {
    const prompt = buildSkillsPrompt(
      [
        { name: 'a', description: 'first', source: 'local:a', body: 'x'.repeat(500) },
        { name: 'b', description: 'second', source: 'local:b', body: 'y'.repeat(500) },
      ],
      { maxChars: 900, perSkillChars: 400 },
    );
    expect(prompt).toContain('cannot override the permission rules');
    expect(prompt).toContain('Skill: a — first');
    expect(prompt).toContain('skill truncated');
    expect(prompt.length).toBeLessThan(1400);
    expect(buildSkillsPrompt([])).toBe('');
  });
});

describe('skills store', () => {
  async function fixture(): Promise<{ root: string; skillFolder: string }> {
    const root = await tempDir();
    const skillFolder = path.join(root, 'my-skill');
    await fs.mkdir(path.join(skillFolder, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(skillFolder, 'SKILL.md'), SKILL_MD);
    await fs.writeFile(path.join(skillFolder, 'scripts', 'check.sh'), 'echo ok\n');
    return { root, skillFolder };
  }

  it('installs a local folder, persists the index, toggles and removes', async () => {
    const root = await tempDir();
    const storeDir = path.join(root, 'skills');
    const { skillFolder } = await fixture();
    const store = new SkillsStore(storeDir);
    await store.init();

    const result = await store.installFromLocal(skillFolder);
    expect(result.skill.enabled).toBe(true);
    expect(result.skill.files.map((file) => file.path).sort()).toEqual(['SKILL.md', 'scripts/check.sh']);
    expect(await store.read(result.skill.id)).toContain('Release checklist');

    const reloaded = new SkillsStore(storeDir);
    await reloaded.init();
    expect(reloaded.get(result.skill.id)?.name).toBe('release-checklist');

    await reloaded.setEnabled(result.skill.id, false);
    expect((await reloaded.promptForEnabled()).prompt).toBe('');
    await reloaded.setEnabled(result.skill.id, true);
    expect((await reloaded.promptForEnabled()).names).toEqual(['release-checklist']);

    await reloaded.remove(result.skill.id);
    expect(reloaded.list()).toHaveLength(0);
    await expect(reloaded.read(result.skill.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a folder that has no SKILL.md', async () => {
    const root = await tempDir();
    const store = new SkillsStore(path.join(root, 'skills'));
    await store.init();
    await expect(store.installFromLocal(root)).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('installs from a GitHub tree through the API and downloads supporting files', async () => {
    const root = await tempDir();
    const store = new SkillsStore(path.join(root, 'skills'), fakeGitHubFetch());
    await store.init();

    const result = await store.installFromUrl('https://github.com/acme/skills/tree/main/skills/release');
    expect(result.skill.id).toBe('release-checklist');
    expect(result.skill.files.map((file) => file.path).sort()).toEqual(['SKILL.md', 'notes.md']);
    expect(result.skill.sourceType).toBe('github');
    expect(await fs.readFile(path.join(root, 'skills', 'release-checklist', 'notes.md'), 'utf8')).toContain('support');
  });

  it('lists ambiguous repositories instead of guessing', async () => {
    const root = await tempDir();
    const store = new SkillsStore(path.join(root, 'skills'), fakeGitHubFetch());
    await store.init();
    await expect(store.installFromUrl('https://github.com/acme/skills')).rejects.toMatchObject({
      code: 'VALIDATION',
      message: expect.stringContaining('contains 2 skills'),
    });
  });
});

function fakeGitHubFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://api.github.com/repos/acme/skills') {
      return json({ default_branch: 'main' });
    }
    if (url.includes('/git/trees/main')) {
      return json({
        truncated: false,
        tree: [
          { path: 'README.md', type: 'blob' },
          { path: 'skills/release/SKILL.md', type: 'blob' },
          { path: 'skills/release/notes.md', type: 'blob' },
          { path: 'skills/other/SKILL.md', type: 'blob' },
        ],
      });
    }
    if (url.endsWith('skills/release/SKILL.md')) return text(SKILL_MD);
    if (url.endsWith('skills/release/notes.md')) return text('supporting notes\n');
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
}

function text(value: string): Response {
  return new Response(value, { status: 200, headers: { 'content-type': 'text/plain' } });
}
