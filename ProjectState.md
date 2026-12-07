# ProjectState — LocaCode

> Live build ledger. Updated after every verified increment.
> Rule: only mark an item **DONE** when lint + typecheck + tests pass for that increment
> and the code exists in the repo. No aspirational checkmarks.

**Last updated:** 2026-12-07 (managed llama-server engine + app icon + Windows installer + release docs)
**Current phase:** v0.1 release candidate — feature-complete desktop app, installable
**Dev status:** RELEASE CANDIDATE — lint/typecheck/build green; 199 tests / 22 files pass; app boots in mock mode

---

## 1. Repository & tooling

- [x] `AGENTS.md` read; product rules understood
- [x] `package.json`, strict TypeScript configs (renderer + Electron main)
- [x] Vite + React + Tailwind + ESLint + Vitest configuration
- [x] Apache-2.0 `LICENSE`, `NOTICE`, `.gitignore`, CSP in `index.html`
- [x] `npm install` completed and lockfile committed
- [x] `npm run lint` green
- [x] `npm run typecheck` green
- [x] `npm test` green (199 tests / 22 files)
- [x] `npm run dev -- --mock` launches Electron with mock engine
- [x] `npm run build` produces renderer + main bundles

## 2. Decisions recorded

- [x] `docs/decisions/0001-local-only-no-git-binary.md` (git absent on dev machine; graceful degradation)
- [x] `docs/decisions/0002-pure-ts-rag-store.md` (no native SQLite/LanceDB dependency in v0.1; adapter seam)
- [x] `docs/decisions/0003-terminal-fallback.md` (node-pty optional, child_process fallback)
- [x] `docs/decisions/0004-engine-sidecar.md` (embedded llama.cpp + app-managed llama-server)
- [x] `docs/decisions/0005-skills-install.md` (SKILL.md packages: approval-gated install, text-only injection)
- [x] `docs/decisions/0006-plugin-worker-sandbox.md` (worker isolation with timeout/memory cap; fault isolation, not a security boundary)
- [x] `docs/decisions/0007-managed-llama-server.md` (the app launches and supervises llama-server; exec approval + trusted binary)

## 3. Cognitive architecture (deterministic core)

- [x] Shared types + errors + redaction utilities
- [x] Hardware scan + simulator + tier recommendation
- [x] Model catalog (curated seeds, size resolved at pull — no guessed URLs/sizes)
- [x] Model Command Console parser (all `/model` commands + flags)
- [x] Hugging Face resolver (real metadata, ambiguity handling)
- [x] Hardware-fit check + quant downgrade suggestions + `--force`
- [x] GGUF metadata parser
- [x] Download manager: resume/pause/cancel/checksum/mirror/proxy
- [x] Local model store: register/assign/remove/verify/doctor
- [x] Engine adapter: embedded (honest unavailable), llama-server/remote, mock
- [x] Engine manager: one BIG resident, SMALL CPU-only, embeddings CPU
- [x] App-managed `llama-server`: binary discovery (setting → `runtime/` → PATH), free loopback port, `/health` polling, bounded log ring + log file, tree-kill on stop/quit, `exec` approval and trusted-binary auto-start
- [x] Engine preference routing (`auto` / `llama-server` / `remote` / `mock`) with an explicit explanation when no engine answered
- [x] Model router: BIG/SMALL roles, degradation, escalation
- [x] Task cards + evidence ledger + assumption register + contradiction detector
- [x] Orchestrator state machine (Intake → … → Report/Escalate) with guards
- [x] Fresh-context reviewer + security/perf/a11y checklist
- [x] Bounded repair loop
- [x] Context manager: token accounting + pressure thresholds
- [x] Compaction pipeline: deterministic extraction → summaries → artifacts → integrity check → resume
- [x] Context Pack assembler with budgets
- [x] Auto-compaction wired at call sites: chat turn, file read, tool output, model switch (`ContextGuard`)
- [x] Per-project `ProjectState.md`: deterministic work ledger (done/active/pending/blocked/decisions/next), written only from verified evidence, injected into every Context Pack, used by resume
- [x] ProjectState hooks on every orchestrator transition + gate result; `ProjectLedger` refuses VERIFY_PASS/REVIEW_PASS/completion without a green gate
- [x] Local-model guidance prompt grounded on ProjectState + evidence ledger (`buildGuidancePrompt`, injected into chat)

## 4. Repo intelligence & engineering safety

- [x] Repo map scanner (ignores, caps, fingerprint, incremental)
- [x] Symbol extraction + import graph + test map
- [x] Impact analysis + blast-radius estimate
- [x] Convention extraction
- [x] Permission manager (read/write/exec/destructive/network/deploy/model-download)
- [x] Workspace path sandbox (traversal/UNC/symlink guards)
- [x] Command risk classifier + approval queue
- [x] JSON-schema tool registry + validation + timeout + redacted audit log (`read_file`, `list_files`, `search_text`, `write_file`, `run_command`)
- [x] Secret scanner for diffs and logs (`assertNoSecrets` blocks writes; display redaction everywhere)

## 5. Memory / RAG / research

- [x] Hybrid retrieval (BM25 + vector + path/symbol + recency)
- [x] Chunking with paths/lines/symbol citations
- [x] Per-project `.locacode` layout + memory provenance
- [x] Session summary persistence
- [x] Research service: keyless search, fetch, citations, cache
- [x] Country rules loader with `last_verified` + `source` validation
- [x] Iran preset (cautious, sourced, not legal advice)

## 6. Plugins, skills & terminal

- [x] Plugin manifest validation + permission grants
- [x] Sandboxed worker execution + timeout + memory cap (entry may export a function directly)
- [x] Skills: install SKILL.md from GitHub / raw link / local folder, hardware-free
- [x] Skills: enable/disable, preview, remove, persisted index under app data
- [x] Skills: budgeted system-prompt injection; never executed, never grants permissions
- [x] Bundled connectors (local available; remote honest stubs; listed in the UI)
- [x] Terminal service (approval-gated, timeout, artifacts)
- [x] xterm.js UI terminal with streamed output (`terminal:stream`)

## 7. Electron shell

- [x] Main process: secure window, IPC registry, single instance
- [x] Preload contextBridge API (tasks, secrets, tools, updates, connectors, terminal stream)
- [x] safeStorage secrets (refuses plaintext when the keychain is unavailable; values never returned to the renderer)
- [x] Updater wiring (honest manual-only placeholder; no background network check)
- [x] Diagnostics export (user-initiated, no telemetry)
- [x] Mock mode end-to-end (`--mock`) without GPU/native modules
- [x] Engine IPC (`engine:status|start|stop|logs`) and sidecar shutdown on `before-quit`

## 8. UI (English)

- [x] App shell + navigation (grouped rail, status bar, command palette `Ctrl/Cmd+K`)
- [x] Chat + mode/model selector (context-pressure badge, streamed replies)
- [x] Model Command Console + Download Manager
- [x] Hardware scan panel + recommendations
- [x] Task board (create tasks, state machine flow, advance events, gate runs, gate history, ledger write)
- [x] Context panel: thresholds, policy, ProjectState viewer
- [x] Monaco diff approve/reject (local Monaco build, no CDN) for file writes and ProjectState
- [x] File tree + Monaco file viewer/editor
- [x] Terminal panel (xterm console, streamed output) + Git status
- [x] Approval queue (unified diff rendering)
- [x] Skills panel (install from URL/folder, enable, preview, remove)
- [x] Settings (engine start/stop/status/logs, model + binary path + offload, secrets, connectors, tools/audit, updates, diagnostics)
- [x] Calm teal/slate palette with emerald/sky/rose accents; no yellow/purple gradients

## 9. Verification suites

- [x] Hardware simulator tests (CPU-only / 16GB / 8+32 / 24+64)
- [x] Model console parser/resolver/fit/GGUF tests
- [x] Download resume/checksum/mirror tests
- [x] Context threshold/compaction/integrity/resume tests
- [x] Orchestrator transitions + guards tests
- [x] Router degrade/escalate tests
- [x] Sandbox traversal + risk classifier tests
- [x] Repo map/symbol/impact tests
- [x] RAG hybrid retrieval/citation/budget tests
- [x] Gate detection/repair loop tests
- [x] Plugin permission/malicious tests
- [x] Plugin worker sandbox tests (success, thrown error, path escape, timeout)
- [x] Task board + ledger persistence tests (refuses verify without a green gate; reloads from disk)
- [x] Skills parser/source/prompt/store tests (fake GitHub API; no network)
- [x] Seeded-bug reviewer test
- [x] Compaction stress test
- [x] Mock end-to-end shell smoke (`scripts/dev.mjs --mock`)
- [x] No-network/no-telemetry test for default dev loop (fetch confined to explicit network modules; no analytics SDKs)
- [x] Managed llama-server tests (argument shape, binary discovery order, free-port selection, health probe, real start → healthy → stop lifecycle)

## 10. Distribution preparation (no publish)

- [x] `LICENSE` (Apache-2.0) + `NOTICE`
- [x] English `README.md`
- [x] `SECURITY.md`, `CONTRIBUTING.md`, `.env.example`
- [x] `docs/install.md`, `hardware.md`, `models.md`, `compaction.md`, `iran-offline.md`, `troubleshooting.md`
- [x] `.github/workflows/ci.yml` (local-safe: lint, typecheck, tests, build)
- [x] `.github/workflows/release.yml` manual-dispatch only, no keys required, uploads workflow artifacts (never publishes)
- [x] `electron-builder` config: Windows NSIS + portable; Linux/mac targets
- [x] Deterministic app icon: `build/icon.png` + `build/icon.ico` via `npm run icon:build`
- [x] `docs/release.md`: verify, package, smoke-test and manual publish steps
- [x] Windows NSIS + portable installers built locally (`release/LocaCode Setup 0.1.0.exe`, `release/LocaCode 0.1.0.exe`); the unpacked build booted in `--mock` against a fresh data folder
- [x] Catalog generator script (real upstream metadata, cached output)
- [x] Confirm: nothing pushed, no remote APIs called in default flow

---

## Running notes

- No remote GitHub operations were performed. The user pushes manually at the end.
- Git is installed (2.56.0) and the repository is initialised locally on `main` with a `v0.1.0` tag;
  no remote is configured and nothing has been pushed. The machine still has no GPU, so all dev/test
  work uses the mock path.
- `opencode.json` intentionally not created.
- UI palette rule: calm teal/slate; emerald/sky/rose accents only; no yellow, saffron, orange,
  purple, violet or gradient fills. Monaco/xterm are themed to the same palette.
- Skills are installed into `<app-data>/skills`, never into the project. Ambiguous GitHub
  repositories list candidate folders instead of guessing.
- Verification in this increment: `npm run lint`, `npm run typecheck`, `npm test` (199 tests) and
  `npm run build` all pass, and the packaged Windows build was launched in `--mock`.
- Known limitation: the renderer bundle is ~2.9 MB because Monaco is bundled locally (deliberately, so
  there is no CDN dependency). Code-splitting Monaco is a future optimization, not a correctness issue.
- Known limitation: the embedded llama.cpp runtime still reports "unavailable" honestly. LocaCode
  supervises a `llama-server` binary but does not ship or download one yet; without it, real inference
  needs a llama.cpp build or a configured remote endpoint.
