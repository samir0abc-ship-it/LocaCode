# ADR 0003 — Terminal uses node-pty when present, child_process fallback otherwise

- Status: accepted
- Date: 2026-12-07

## Context

The spec asks for a real PTY terminal via `node-pty`. `node-pty` is a native module that requires
a compiler toolchain on Windows and can break the dev-without-GPU path.

## Decision

- The terminal service prefers `node-pty` when it can be dynamically required.
- Otherwise it falls back to `child_process.spawn` with piped stdio, which supports interactive
  line-based commands but not full TTY semantics (no arrow-key TUI).
- Both paths are approval-gated for agent commands, time-limited, and store full output as
  artifacts. A banner in the UI states which mode is active.
- `node-pty` is not installed by default and is never imported at module load.

## Consequences

- `npm install` stays build-free on Windows.
- Users who need full TTY behavior can install `node-pty` and rebuild; docs explain this.
- The agent must not claim full PTY fidelity when the fallback is active.
