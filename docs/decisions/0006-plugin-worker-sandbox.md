# ADR 0006 — Plugin worker sandbox (fault isolation, not a security boundary)

**Status:** accepted · **Date:** 2026-12-07

## Context

Tool plugins are third-party JavaScript. Users need a way to extend LocaCode without the whole app
crashing on a buggy plugin, looping forever, or exhausting memory. At the same time, any claim that
in-process JavaScript is "sandboxed" against hostile code would be dishonest: Node's `vm` module is
not a security boundary, and a worker still runs with the application's OS permissions.

## Decision

- A plugin runs in a `node:worker_threads` worker created from a fixed bootstrap, receiving only the
  input object it was called with. It never receives secrets, the renderer bridge, or the app's
  module scope.
- The host enforces a hard wall-clock timeout (default 5000 ms) and a heap cap (default 128 MB).
  On timeout the worker is terminated and the call reports `timedOut: true`.
- The entry point must resolve inside the plugin's own folder; `..` traversal and absolute escapes
  throw `SANDBOX_VIOLATION`.
- The entry may export a function directly (`module.exports = fn`) or as `default`, `run` or
  `handler`. Anything else is a contract error, reported to the caller rather than thrown.
- The result is a plain record: `{ ok, output, error?, durationMs, timedOut, memoryLimitMb }`.
  Output is capped so a chatty plugin cannot flood the UI.
- Remote or unsigned plugins stay unloadable in this build, and every permission a plugin tool needs
  is still granted by the caller through `PermissionManager`/`ToolRegistry`, never by the plugin.

## Consequences

- This is **fault isolation**: a crash or hang is contained and reported. It is not a security
  boundary against deliberately hostile native code. Plugin installation therefore requires explicit
  approval, and the docs say this plainly instead of implying a jail.
- Because plugin code shares the OS identity of the app, a future hardening step (separate user,
  container, or capability-restricted child process) is additive, not a rewrite of call sites.
- The behaviour is covered by `tests/plugin-sandbox.test.ts`, which exercises a successful call, a
  thrown error, a path escape, and a hanging plugin stopped by the timeout.
