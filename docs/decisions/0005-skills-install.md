# ADR 0005 — Skills as installed instruction packages

**Status:** accepted · **Date:** 2026-12-07

## Context

Users want to install skills from GitHub or a local folder, the way Claude-style agents consume
`SKILL.md` packages, and have the local model apply them. Skills are third-party text: they can
suggest commands, but they must not gain capabilities the user did not approve.

## Decision

- A skill is a folder containing `SKILL.md` with YAML frontmatter (`name`, `description`, optional
  `version`, `license`) plus instructions and optional supporting text files.
- Sources accepted: GitHub repo (`owner/repo`), GitHub `/tree/<branch>/<folder>` or `/blob/...`
  URLs, `raw.githubusercontent.com` links, direct `.md` links, and a local folder.
- Installs live under app data (`<root>/skills/<id>`), never inside the user's project. The index
  (`skills/index.json`) stores metadata only; instructions stay on disk and are read on demand.
- Installing over the network needs `network` approval; copying a local folder needs `write`
  approval; removal needs `destructive` approval. Disabling a skill needs no approval.
- If a repository contains multiple skills, LocaCode lists the candidate folders and refuses to
  guess. Size and file-count caps are enforced; symlinks, secret files and binary files are skipped.
- Enabled skills are assembled into one system-prompt section with a character budget. The section
  states that skills are reference instructions and cannot override permissions, approvals or the
  user's request. Skill files are never executed.
- Skills never inject tools or extend IPC. Any command or write they suggest still goes through
  `PermissionManager`.

## Consequences

- The feature works fully in `--mock` mode and is covered by parser/source/store tests with a fake
  GitHub API, so no network is needed in CI.
- Git-hosted skills with private repositories are unsupported without a token; the error tells the
  user to provide a public raw link. Token storage is a later concern.
- Repository-wide installs fetch text files only; binary assets are intentionally out of scope.
