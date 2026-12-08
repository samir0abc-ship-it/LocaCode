# Install

LocaCode is a desktop app. There is no server to deploy and no cloud account.

## Requirements

- Node.js 22 or newer (for development and packaging).
- Windows 11, a modern Linux desktop, or macOS.
- No GPU required. A GPU makes local inference faster; the app runs without one.

## From source

```bash
git clone <your-fork-url> LocaCode
cd LocaCode
npm install
npm run dev -- --mock
```

`--mock` uses a deterministic engine so you can exercise the whole app — task board, gates,
approvals, ledger, terminal — before downloading any model.

## First run

1. **Open a project.** The folder is read locally. Nothing is written into it unless you approve a
   diff (including `ProjectState.md`).
2. **Pick a reasoning mode.** `fast` edits directly, `balanced` plans and verifies, `deep` asks for an
   explicit plan plus a fresh-context review.
3. **Add an engine.** Pull a model through the Model Command Console, press **Install engine** in
   Settings → Engine (downloads the official llama.cpp CPU build from GitHub, one network approval,
   SHA-256 recorded), then press **Start**. LocaCode finds `llama-server` (configured path, then its
   `runtime/` folder, then `PATH`), launches it on `127.0.0.1`, waits until the model is healthy and
   streams the engine log. Starting asks for approval. A CUDA/Vulkan build can still be pointed at
   manually, and a remote OpenAI-compatible endpoint works: set its base URL and model name in the
   same panel.
4. **Preview your UI.** Open the **Browser** panel, load `localhost:5173` (or your dev server), then
   use **Shot** / **Full page**. PNGs are saved under the project's `.locacode/screenshots`; **Send to
   chat** attaches one. Images reach the model only when vision is enabled in Settings → Engine and
   the model supports it.
5. **Create a task.** Tasks give the work acceptance criteria and a gate ledger. Run gates to record
   real lint/typecheck/test output.

## Packaging

```bash
npm run dist       # electron-builder
npm run pack:win   # Windows NSIS + portable
```

Artifacts land in `release/`. Packaging is local; nothing is uploaded.

## Where state lives

Everything is under one app-data root (`LOCACODE_DATA_DIR` if set, otherwise
`%APPDATA%\LocaCode` on Windows and `~/.locacode` elsewhere):

```
models/        GGUF files
artifacts/     content-addressed tool output, diffs, research pages
projects/      task boards and ledger snapshots per project
skills/        installed SKILL.md packages
sessions/      session summaries
memory/        compaction snapshots (Markdown)
logs/          terminal logs
runtime/       optional llama-server binary you want LocaCode to launch
settings.json  non-secret settings
secrets.bin    safeStorage-encrypted secrets (never plaintext)
```

`secrets.bin` is only written when the OS keychain is available. If it is not, LocaCode refuses to
store the secret rather than falling back to plaintext.

## Uninstall

Delete the app-data folder above. Project files are untouched: LocaCode only ever wrote what you
approved.
