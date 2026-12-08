# LocaCode

A local-first desktop AI software engineer for Windows, Linux and macOS. Electron + React +
TypeScript, no separate backend, no telemetry, no bundled model weights.

LocaCode is built around one rule: **evidence first**. It reads before it writes, cites files and
lines, records command output, and refuses to mark work done unless the project's own lint,
typecheck and test gates pass.

## What it does

- **Agentic chat** — the model calls `list_files`, `search_text` and `read_file` by itself, then
  feeds the real results into the next step. `write_file` and `run_command` pause the same turn for
  approval with a diff or command preview; approving resumes it, rejecting lets the model adapt.
- **Grounded coding loop** — task cards with acceptance criteria, an orchestrator state machine
  (intake → research → plan → approve → implement → verify → review → report), and a verification
  ledger that only accepts real gate output.
- **Verified `ProjectState.md`** — a per-project ledger of done / in progress / pending / blocked
  work. It is generated from passing gates, injected into context, and written to your project only
  through an approved diff.
- **Model Command Console** — pull any compatible GGUF with hardware-fit checks, mirror/proxy
  support, checksum verification and metadata registration. `/model recommend`, `/model pull …`,
  `/model doctor`.
- **App-managed local engine** — LocaCode starts and supervises `llama-server` itself: it finds the
  binary, picks a free loopback port, waits until the model is healthy, streams the engine log and
  stops the process on quit. **Install engine** downloads the official llama.cpp CPU build from
  GitHub releases into app data (one network approval, SHA-256 recorded), so no manual binary hunt
  is needed. Starting it asks for approval once; auto-start only ever reuses that approved binary.
- **In-app browser and screenshots** — open your dev server in a sandboxed tab (http/https only),
  then capture the viewport or the full scrollable page. PNGs are saved under
  `.locacode/screenshots` and can be attached to chat; images are only sent to the model when vision
  is enabled and the model supports it.
- **Repo intelligence** — file map, symbols, import graph, test map, blast radius, conventions.
- **Context auto-compaction** — token pressure is measured before large reads, tool output, chat
  turns and model switches. Thresholds 0.70 / 0.80 / 0.90, deterministic extraction first, integrity
  check, artifacts, resume. Nothing is silently truncated.
- **Skills** — install `SKILL.md` packages from GitHub or a folder. Instruction text only; a skill
  can never grant itself permissions or execute anything.
- **Approvals everywhere** — read is automatic; writes need a reviewed diff; commands, network,
  destructive actions, deploys and model downloads always need a decision.
- **Secrets in the OS keychain** — values are encrypted with Electron `safeStorage` and can never be
  read back by the UI.
- **xterm terminal, Monaco editor and diff review** — real terminal output streaming, a local Monaco
  build (no CDN), and a side-by-side diff before any write lands.

## Quick start

```bash
npm install
npm run dev -- --mock
```

No GPU is required. `--mock` runs a deterministic engine so the whole shell, task board, gate runner,
approvals and ledger work without downloading a model.

To use a real model: pull a GGUF in the Model Command Console, press **Install engine** in
Settings → Engine (downloads the official llama.cpp CPU build), then press **Start**. LocaCode
launches `llama-server` on `127.0.0.1`, waits for it to load and reports the state — no terminal and
no separate backend. A CUDA/Vulkan build can still be pointed at manually. A remote
OpenAI-compatible endpoint still works too: set its base URL and model name in the same panel.

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies |
| `npm run dev -- --mock` | Desktop app with the deterministic mock engine (no GPU) |
| `npm test` | Vitest suite (offline; fake GitHub API, no network) |
| `npm run lint` | ESLint |
| `npm run typecheck` | Strict TypeScript for renderer and main process |
| `npm run build` | Renderer bundle + Electron main process |
| `npm run dist` | Package with electron-builder (local only) |
| `npm run icon:build` | Regenerate `build/icon.png` + `build/icon.ico` |
| `npm run catalog:build` | Regenerate the model catalog from real upstream metadata |
| `npm run verify:browser` | Real Electron check of the in-app browser + screenshot capture (needs `npm run build` first) |

## Architecture

```
electron/main        window, IPC, services (workspace, terminal, skills, secrets, tasks, downloads)
src/core             deterministic, testable core: router, orchestrator, ledger, gates, compaction,
                     RAG, permissions, tools, security, research, repo index
src/shared           contracts shared by main and renderer (types, IPC surface)
src/ui               React shell, panels, Monaco editor/diff, xterm console
scripts              dev launcher, catalog generator
docs/decisions       architecture decision records
knowledge/country    dated, sourced country rules
```

The Electron main process hosts everything. Any sidecar (for example `llama-server`) is started and
supervised by the app; there is nothing else to install.

## Safety model

- Workspace sandbox: traversal, UNC and symlink escapes are refused.
- Command risk classifier: destructive, deploy, network and dangerous execution patterns are
  escalated and always require approval.
- Secret scanner: critical/high findings block a write and are never echoed back.
- Tool registry: JSON-schema validation, a permission gate, a hard timeout and a redacted audit log.
- Plugin worker: fault isolation with a timeout and memory cap — explicitly not a security boundary
  (see `docs/decisions/0006-plugin-worker-sandbox.md`).
- Zero telemetry. The only network calls are explicit model downloads, skills you install, research
  you enable, and a provider endpoint you configure.

See [SECURITY.md](SECURITY.md) for how to report a vulnerability.

## Documentation

- [Install](docs/install.md) · [Hardware](docs/hardware.md) · [Models](docs/models.md)
- [Release / packaging](docs/release.md)
- [Context compaction](docs/compaction.md) · [Offline / Iran](docs/iran-offline.md)
- [Troubleshooting](docs/troubleshooting.md)
- Architecture decisions: [docs/decisions](docs/decisions)

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
