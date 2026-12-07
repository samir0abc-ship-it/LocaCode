# ADR 0001 — Local-only development with no Git binary on the dev machine

- Status: accepted
- Date: 2026-12-07

## Context

The project rules require a Git checkpoint before edits and branch-per-task behavior. The
current development machine (Windows 11, low-spec, no GPU) does not have `git` available on
`PATH`, and the workspace is not yet a Git repository. Development is local-only; publishing is
manual by the user at the end.

## Decision

1. Implement a `GitService` adapter that probes for `git` at runtime and reports
   `GIT_UNAVAILABLE` with a clear, actionable message instead of failing the agent loop.
2. All orchestration paths treat git checkpoints as a *soft gate*: when Git is unavailable the
   task records `checkpoint: "unavailable"`, the UI shows a warning, and write approvals still
   apply. No silent success is reported.
3. When Git is available, the app creates a repository-local checkpoint branch and commit
   candidate only after gates pass and the user approves. It never pushes.
4. Tests use a fake Git adapter. They never execute real git or touch remotes.

## Consequences

- The agent remains usable on machines without Git, which is the current dev reality.
- Reviewers must not claim checkpointing succeeded when it did not.
- Installing Git later upgrades behavior without code changes.
