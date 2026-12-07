# Building and publishing LocaCode

Everything here runs locally. Nothing is uploaded by these commands.

## 1. Verify before packaging

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run dev -- --mock
```

The mock run must boot with a live window and no stderr. `--mock` never loads a real model, so it
works on a machine without a GPU.

## 2. Build the installer

```bash
npm run icon:build   # regenerates build/icon.png + build/icon.ico (already committed)
npm run dist         # Windows: NSIS installer + portable exe in release/
```

Output:

- `release/LocaCode Setup 0.1.0.exe` — per-user installer, lets the user choose the folder.
- `release/LocaCode 0.1.0.exe` — portable single executable.
- `release/win-unpacked/LocaCode.exe` — unpacked app used for the smoke test below.

For other targets: `npx electron-builder --linux AppImage`, `npx electron-builder --mac dmg`.
Those targets are configured but have not been built or signed in this repository yet.

## 3. Smoke-test the packaged app

```bash
LOCACODE_DATA_DIR="$TEMP/locacode-smoke" "release/win-unpacked/LocaCode.exe" --mock
```

Check that the window opens, the rail renders, and Settings → Engine reports a state. Close it, then
delete the temporary data folder. A packaged build that cannot start is not a release.

## 4. Publishing (manual, deliberate)

The repository is not pushed by any script. To publish:

```bash
git init -b main            # once
git add -A
git commit -m "LocaCode v0.1.0"
git remote add origin https://github.com/<owner>/LocaCode.git
git push -u origin main
git tag -a v0.1.0 -m "LocaCode v0.1.0"
git push origin v0.1.0
```

Then create a GitHub release for `v0.1.0` and attach the installer and portable exe from `release/`.
Use `RELEASE_NOTES.md` as the body and keep the "preview / unsigned" warning.

## 5. Known limits to state in the release notes

- No code signing: Windows SmartScreen shows "Unknown publisher"; macOS builds are not notarised.
- No bundled runtime: real inference needs a `llama-server` build (set in Settings → Engine) or a
  remote OpenAI-compatible endpoint. `--mock` works everywhere but does not reason.
- The updater is manual-only: LocaCode tells you when a newer release exists; it never self-updates.
- Only Windows has been built and booted in this repository.
