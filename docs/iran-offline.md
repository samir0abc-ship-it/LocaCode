# Offline-first and Iran

LocaCode is useful where connectivity is unreliable, restricted or expensive, because the default
flow needs no network at all: local models, local storage, local gates.

## What works with no connection

- The full UI, task board, orchestrator, ledger and approvals.
- `npm run dev -- --mock`, `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`.
- Reading, searching and writing your project (writes are approval-gated).
- Running project commands after approval.
- `ProjectState.md` generation and the gate ledger.
- Compaction, artifacts and retrieval with a local embedding model.

## What needs a connection, always with approval

- Pulling a model (Hugging Face or a mirror/proxy you specify).
- Installing a skill from GitHub.
- Web research, if you enable it.

## Model downloads on a poor connection

- Downloads are resumable: pause and continue without re-fetching the whole file.
- `--mirror` points at an internal mirror; the proxy honours `HTTPS_PROXY`.
- Checksums are verified when the upstream publishes them.
- A failed download is reported as failed. It is never reported as installed.

Before relying on any foreign registry, API or payment provider, verify its current availability with
a dated source. Availability claims go stale quickly.

## The Iran research preset

`RESEARCH_PRESETS` includes an `iran` preset: cautious, source-required, and explicitly not legal
advice. It does not provide workarounds for sanctions or export controls. It asks for official
regulator or sanctions pages, official platform documentation, and a dated connectivity report before
any availability claim is accepted.

The matching country rule lives in `knowledge/country/ir/iran.md` and must carry `last_verified` and
`source`. A rule without both is rejected by the loader.

## Practical advice for constrained environments

- Prefer a small CPU-friendly model as the resident SMALL tier; keep the BIG model for offline
  sessions where you can afford the load time.
- Keep the artifact and memory folders on a local disk; they are plain files you can back up.
- Commit your `ProjectState.md` so the verified state travels with the repository.
- Use the mock engine for UI work and tests so you never need a model to develop.

Nothing here is legal advice. For legal or compliance decisions, consult qualified local counsel.
