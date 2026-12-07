# LocaCode v0.1.0 — preview

A local-first desktop AI software engineer. Electron + React + TypeScript. No account, no telemetry,
no bundled model weights.

> **Preview, unsigned.** Windows will show "Unknown publisher" on first run. The app is functional,
> but treat this as an early build: keep your project under version control and review diffs.

## What works

- **App-managed local engine.** Pull a GGUF, then press **Start** in Settings → Engine. LocaCode finds
  `llama-server`, launches it on `127.0.0.1`, waits until the model is healthy, streams the engine log,
  and stops it when you quit. The first start asks for approval; auto-start reuses only that approved
  binary. A remote OpenAI-compatible endpoint also works.
- **Grounded coding loop.** Task cards with acceptance criteria, an orchestrator state machine
  (intake → research → plan → approve → implement → verify → review → report), and a verification
  ledger that refuses `VERIFY_PASS` without real gate output.
- **Verified `ProjectState.md`.** Written into your project only through an approved diff, from
  passing gates.
- **Model Command Console.** `/model recommend`, `/model pull …`, `/model import …`, `/model doctor`,
  `/model assign` with hardware-fit checks, mirrors, checksum verification and GGUF metadata.
- **Context auto-compaction.** Thresholds 0.70 / 0.80 / 0.90, deterministic extraction first,
  integrity check, artifacts, resume. Nothing is silently truncated.
- **Repo intelligence.** File map, symbols, imports, test map, blast radius, conventions.
- **Monaco editor + side-by-side diff, xterm terminal, command palette (`Ctrl/Cmd+K`)**.
- **Skills.** Install `SKILL.md` packages; instruction text only, never executed, never grant
  permissions.
- **Approvals everywhere.** Read is automatic; writes need a reviewed diff; commands, network,
  destructive actions, deploys and model downloads need a decision.

## Install

1. Download `LocaCode Setup 0.1.0.exe` (installer) or `LocaCode 0.1.0.exe` (portable).
2. Run it. SmartScreen will warn because the build is not signed.
3. Open a project folder, then pull a model in the Model Console.
4. Install a [llama.cpp](https://github.com/ggml-org/llama.cpp) build and point Settings → Engine at
   `llama-server.exe` (or place it in `<app-data>/runtime/`), then press **Start**.

No GPU? Run the app with `--mock` for the full shell, task board, gates and approvals without a
model. Real inference needs either `llama-server` or a remote endpoint.

## Known limits

- No bundled runtime and no runtime downloader yet; you bring `llama-server`.
- Unsigned Windows build; macOS/Linux targets are configured but not built or notarised here.
- Updater is manual-only: LocaCode can tell you a newer release exists; it never self-updates.
- Only Windows has been built and booted for this release.

## Verify it yourself

```bash
npm ci
npm run lint && npm run typecheck && npm test && npm run build
npm run dev -- --mock
```

199 tests / 22 files. Zero analytics SDKs; a test fails if a network call appears outside the
explicit network modules.
