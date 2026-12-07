# ADR 0004 — Engine sidecar strategy

**Status:** accepted · **Date:** 2026-12-07

## Context

LocaCode must run on Windows with a single Electron process tree, no separate backend setup,
and no bundled model weights. Embedded GGUF inference needs a native llama.cpp build that is not
part of the v0.1 dependency set; building and signing it per platform would block the
dev-without-GPU path.

## Decision

- `EngineManager` owns adapters behind one interface: `mock`, `remote`, `llama-server`, `embedded`.
- `--mock` and `LOCACODE_MOCK=1` always work and never require native modules or a GPU.
- A user-managed `llama-server` endpoint is spoken to over the OpenAI-compatible wire protocol
  (`/v1/chat/completions`, `/v1/models`). This is also the path for remote providers.
- The embedded adapter is honest: `load()` throws `ENGINE_UNAVAILABLE` with instructions instead of
  pretending inference works.
- Only one BIG model may be resident at a time; SMALL work prefers CPU-only execution.

## Consequences

- The catalog and Model Command Console are fully usable before native inference exists.
- The app can ship the remote/sidecar path now and add an auto-managed sidecar later without
  changing the renderer, IPC or orchestration contracts.
- No silent fallback: the UI shows which engine is active and why the embedded path is absent.
