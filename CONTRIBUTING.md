# Contributing to LocaCode

Thanks for helping. LocaCode is a local-first desktop app, so the bar is simple: keep it runnable,
keep it honest, and keep the tests green.

## Setup

```bash
npm install
npm run dev -- --mock   # no GPU required
```

Node 22+ is required. Everything runs from the Electron main process; there is no separate backend
to start.

## Before you open a pull request

```bash
npm run lint
npm run typecheck
npm test
```

All three must pass. If a check genuinely cannot run, say which one and why in the pull request.

## Rules that are not negotiable

- **Evidence first.** Read the code before changing it. Do not claim a command ran, a test passed or
  a file contains something unless you saw it.
- **Smallest correct diff.** Do not refactor, rename or reformat code the task did not ask for.
- **No secrets.** Credentials go through `safeStorage` at runtime and never into the repository,
  `settings.json`, logs or fixtures. `.env` is ignored; `.env.example` documents names only.
- **No telemetry.** Do not add analytics, crash reporting, or a background network call. New network
  code must be explicit, approval-gated and covered by the no-network test.
- **Approvals stay.** Never make a write, command, network call, destructive action, deploy or model
  download happen without the existing approval path.
- **Palette.** Calm teal/slate with emerald, sky and rose accents. No yellow, saffron, orange,
  purple, violet or gradient fills.
- **Models are never bundled.** Model URLs, sizes and checksums come from verified upstream metadata,
  never from memory.

## Where things live

- `src/core` — pure, testable logic. Prefer putting decisions here.
- `electron/main` — OS integration and services. Keep IPC thin: validate input, call a service.
- `src/shared` — contracts used by both sides. Changing them means changing preload, main and UI.
- `src/ui` — React panels. No business logic that belongs in `src/core`.
- `docs/decisions` — write an ADR when you make an ambiguous choice the next person would question.

## Tests

- Test files live in `tests/` and use Vitest.
- Safety, routing, RAG, patching, verification and compaction changes need tests.
- Tests must run offline. Use the fake GitHub fetch or injected fetchers instead of the network.
- `npm test` must stay green; a failing test is a real signal, not something to skip.

## Commits

Small, focused commits with a message that explains *why*. Do not commit generated output
(`dist/`, `dist-electron/`, `release/`) or model files.
