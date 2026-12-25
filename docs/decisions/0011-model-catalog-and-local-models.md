# 0011 — Extended verified catalog, local model discovery, no native menu bar

Date: 2026-12-25

## Decisions

- **No Electron menu bar.** The default File/Edit/View/Help menu is removed (`Menu.setApplicationMenu(null)`,
  `autoHideMenuBar`, `setMenuBarVisibility(false)`), so the desktop window has no white OS menu strip.
  Shortcuts stay in `src/ui/navigation.ts` and the command palette.
- **Extended open-weight catalog.** `scripts/generate-catalog.ts` (`npm run catalog:generate`) reads real
  metadata from the Hugging Face API for a curated list of well-known GGUF repos plus popular text LLM repos.
  It writes `src/core/model/catalog.generated.ts` (92 entries: big, small, nano) with real file names, sizes,
  SHA-256 and licenses. Nov/Dec 2026 releases are featured first: Loyal 6GB (27B ternary), Muse Glimmer 1.5 30B,
  NVIDIA Nemotron Labs Dory 2.0 4B (looped), Ternary Bonsai 2.5 27B Loop4, SenseNova Loop 9B, Inkling 2 Mini,
  LFM3 1.7B and LFM3 1.7B Looped. Parameter/quant overrides are used only for names that omit the size or use a
  non-standard quant (ternary, PTQ1_0, BF16). Neutrino-2 is skipped: Fermion Research ships it only as `.weights`
  for its own runtime, with no GGUF file. No URL, size or checksum is hand-written. Gated repos, embedding/audio/image models
  and implausibly sized files are rejected by the generator. `npm run catalog:build -- --check` still verifies drift.
  `FileCatalogRepository` merges missing seed entries into an existing `catalog.json`, so current users see the
  new catalog without losing their own entries.
- **Download from the Models view needs approval.** Every Download button runs `/model pull <repo>:<file>`.
  The main process creates a `model-download` approval with the exact command; the UI shows the command and
  an "Allow and download" button. Nothing is fetched until the user approves.
- **Existing models on the device are connected.** `electron/main/services/localScan.ts` scans the app model
  store and well-known model folders (`~/models`, LM Studio, llama.cpp, Jan, Documents/models, Downloads/models)
  with bounded depth and count. Found `.gguf` files are registered by `ModelConsole.connectLocal` using size and
  GGUF metadata only — no copy, no multi-GB hash. The scan runs at startup and from the Models view "Scan device"
  button. It never modifies or deletes user files.
