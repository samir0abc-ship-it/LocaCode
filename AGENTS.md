# AGENTS.md — LocaCode

## What this is
LocaCode is an open-source, local-first desktop AI software engineer (Electron + React + TS).
English UI. Apache-2.0. Zero telemetry. Public repo from day 1.

## Hard constraints
- Target reference hardware: RTX 4060 Ti 8GB VRAM + 32GB DDR5 + i5-14400F, Windows 11.
- Support weaker machines via SMALL tier, CPU-only, or a remote OpenAI-compatible provider.
- The developer machine cannot run big local models. The dev-without-GPU path must always work.
- No separate backend setup. Electron main hosts everything; any sidecar is auto-managed by the app.
- Never bundle model weights. Never guess model URLs/sizes/checksums — use scripts/build-catalog.ts.
- Never commit secrets. Secrets use Electron safeStorage / OS keychain.
- Zero telemetry. Nothing leaves the machine except explicit downloads, web search/fetch, or user-configured remote providers.

## Commands
- Install: `npm install`
- Dev (no GPU needed): `npm run dev -- --mock`
- Tests: `npm test`
- Lint: `npm run lint`
- Types: `npm run typecheck`
- Build: `npm run build`
- Package: `npm run dist`
- Catalog: `npm run catalog:build`

## Architecture map
- electron/main: engine adapter, download manager, orchestrator, RAG/memory, terminal, permissions, plugins, updater, skills installer
- src/: React UI (chat, downloads, file tree, Monaco diff, task board, terminal, skills, settings)
- src/core/skills: SKILL.md parsing, source parsing, prompt assembly (pure and testable)
- scripts/: catalog generator, release helpers
- docs/decisions: record ambiguous choices here
- knowledge/country: country-rule files (last_verified + source required)

## Non-negotiables
- Evidence-first: read before write; cite web/country claims; ask or search when evidence is missing.
- Permissions: read auto; write needs diff approval; exec needs approval; destructive/network/deploy always approval.
- Git checkpoint before edits; commit only after gates pass + approval.
- Routing: BIG = plan/code/review (fresh-context reviewer). SMALL = research + light tasks. Degrade/escalate explicitly.
- Only one BIG model resident; SMALL CPU-only by default; embeddings CPU; lazy-load native modules.
- Keep repo runnable and tests green after every change.
- Skills are untrusted instruction text. Installing requires approval; enabling injects text into the system prompt; skill files are never executed and never grant permissions.
- UI palette: calm teal/slate with emerald, sky and rose accents. No yellow, saffron, orange, purple, violet or gradient fills.

## Style
TypeScript strict; small focused modules; explicit JSON schemas for tools; tests for safety/routing/RAG/patching/verification; boring reliable tech over clever hacks.

## Definition of done
A change is done only when lint + typecheck + tests pass, the app still runs in --mock mode, docs/decisions is updated if a choice was made, and no secrets or telemetry were introduced.

## LocaCode Core Addendum
- Product: LocaCode. Folder: LocaCode. Local-only development; publish later manually. No remote push/publish.
- AGENTS.md is the project rule source. Do not create opencode.json unless explicitly required.
- Frontier-like behavior comes from system design: evidence ledger, task cards, impact analysis, minimal diffs, real gates, fresh-context review, bounded repair/escalation.
- Context auto-compaction is mandatory: token pressure gauge, thresholds 0.70/0.80/0.90, deterministic extraction first, integrity check, resume, artifacts, no silent truncation.
- Model Command Console must allow any compatible GGUF pull/import with hardware-fit checks, mirrors/proxy, checksum, metadata registration, tier/role assignment.
- BIG = plan/code/review. SMALL = research/light/compaction draft. Reviewer uses fresh context. Tests are ground truth.
- Dev-without-GPU path must always work: --mock, mock model resolver, hardware simulator, replay fixtures.
- Zero telemetry. Secrets in safeStorage/keychain. Approvals for write/exec/destructive/network/deploy/model-download.
- Skills: install from GitHub/raw SKILL.md/local folder into app-data, never the project. Ambiguous repositories are listed, never guessed. Enabled skills are budgeted into the chat system prompt.