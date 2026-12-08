# Publishing LocaCode on GitHub

This repository is already initialised locally (`main`, tag `v0.1.0`) and nothing has been pushed.
This runbook takes it public without exposing secrets and without publishing a build automatically.

## 1. Prerequisites

- **Git for Windows** (or Git on macOS/Linux). Verify with `git --version`.
  On this machine `git` is installed at `C:\Git` but is not on the system PATH. Either add
  `C:\Git\cmd` to PATH and reopen the terminal, or call the full path
  (`C:\Git\cmd\git.exe status`). LocaCode itself probes the standard install folders and exposes the
  resolved Git to its terminal, so the in-app GIT badge should already be green.
- **Node 22+** and `npm`.
- A GitHub account. Create the repository under your personal account or an organisation.

## 2. Verify before you commit

```bash
npm install
npm run lint
npm run typecheck
npm test
npm run build
npm run dev -- --mock
```

Expected: 235 tests pass, the build completes (Monaco makes the renderer ~2.9 MB), and the app
opens in mock mode. No GPU and no model download are needed. `npm run verify:browser` additionally
exercises the real in-app browser and screenshot capture in Electron.

Check that nothing secret or generated is staged:

```bash
git status --short
git check-ignore -v .env node_modules dist release
```

- `.env`, `.env.local`, model weights (`*.gguf`), `node_modules/`, `dist/`, `dist-electron/`,
  `release/`, `.locacode/` and `.freebuff/` must be ignored.
- `release/` contains local installers. They are **not** committed; attach them to a GitHub Release
  manually if you want binaries.

## 3. Commit the current work

```bash
git add -A
git commit -m "Agentic chat tool loop with resumable approvals"
```

If `v0.1.0` should point at this commit, move the local tag before pushing (it has never been
pushed, so this is safe):

```bash
git tag -d v0.1.0
git tag -a v0.1.0 -m "LocaCode v0.1.0"
```

Otherwise create a new tag, for example `v0.1.1`.

## 4. Create the GitHub repository

On GitHub choose **New repository**:

- Name: `locacode`
- Visibility: **Public**
- **Do not** initialise with a README, `.gitignore` or license. The repository already has all three;
  adding them creates a conflicting first commit.
- Create the repository, then copy its HTTPS URL.

## 5. Connect and push

```bash
git remote add origin https://github.com/YOUR-NAME/locacode.git
git branch -M main
git push -u origin main
git push origin v0.1.0
```

Use a GitHub Personal Access Token or the Git Credential Manager prompt when asked for a password.
Never commit a token; never put one in the remote URL.

## 6. Make the repository presentable

- **About**: short description — “Local-first desktop AI software engineer. Evidence-first agent,
  verified project ledger, managed llama-server, zero telemetry.”
- **Topics**: `ai`, `coding-agent`, `electron`, `local-first`, `llama-cpp`, `typescript`,
  `privacy`, `developer-tools`.
- **License**: GitHub should detect Apache-2.0 from `LICENSE`.
- Enable **Issues** and **Discussions**.
- Add a social preview image (optional).
- Pin the repository on your profile.

CI (`.github/workflows/ci.yml`) runs on `ubuntu-latest` and `windows-latest` after the first push:
lint, typecheck, tests and build. The release workflow is manual-only and uploads workflow
artifacts; it never creates a release or needs signing keys.

## 7. Publish binaries (optional)

The Windows installers were built locally under `release/`:

- `release/LocaCode Setup 0.1.0.exe` (NSIS)
- `release/LocaCode 0.1.0.exe` (portable)

Create a release for tag `v0.1.0` and attach those files by hand. Do not commit them. Mention in the
release notes that:

- the embedded llama.cpp runtime is not bundled; LocaCode supervises a user-supplied
  `llama-server` binary or a remote OpenAI-compatible endpoint;
- Windows SmartScreen may warn because the build is unsigned;
- the app collects no telemetry.

## 8. Security settings after publishing

- Enable **Dependabot alerts** and **secret scanning** (public repositories have these free).
- Protect `main`: require pull requests and the CI check before merging.
- Keep `SECURITY.md` as the disclosure path.
- Rotate any credential that was ever placed in a file by mistake; deleting it in a later commit does
  not remove it from history.

## 9. What must never be pushed

- `.env` files, API keys, tokens, private keys.
- Model weights (`*.gguf`) or downloaded runtimes.
- `node_modules/`, build output, installer binaries.
- User project data, `.locacode/` indexes, terminal logs or exported diagnostics.

## 10. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `git: command not found` | Install Git for Windows and reopen the terminal. |
| `remote origin already exists` | `git remote set-url origin <url>` |
| Push rejected: non-fast-forward | The GitHub repo was initialised with a README. Delete it or `git pull --rebase origin main` and resolve. |
| File exceeds 100 MB | A model or installer was staged. Remove it, add an ignore rule, and use a GitHub Release asset instead. |
| CI fails only on Linux | Check path casing and CRLF-sensitive fixtures; the suite is offline by design. |
