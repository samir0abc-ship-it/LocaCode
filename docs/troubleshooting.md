# Troubleshooting

## The window is blank or says the desktop APIs are unavailable

The renderer must run inside Electron, not a plain browser tab. Start it with:

```bash
npm run dev -- --mock
```

If it still fails, check the terminal for a main-process error. `scripts/dev.mjs` builds the main
process first; a TypeScript error there leaves the old build in `dist-electron/`.

## `npm run dev` hangs at "starting Vite"

Port 5273 is taken. Either free it or set another port:

```bash
LOCACODE_PORT=5274 npm run dev -- --mock
```

On Windows, find the owner with `netstat -ano | findstr :5273` and stop it with `taskkill /F /PID <pid>`.

## "Git unavailable"

LocaCode never claims a checkpoint it did not create. Without a `git` binary on `PATH`, checkpoints
are skipped and the UI says so. Install Git and reopen the project to enable status and checkpoints.
Everything else — indexing, gates, ledger — works without Git.

## A write was refused

Three common causes:

1. **No approval.** A write needs an approved request id. Use the Approve & write button, or approve
   it in the Approvals panel first.
2. **Secret detected.** The scanner blocks critical/high findings (private keys, provider tokens,
   connection strings with passwords, credential-looking assignments). Remove the value or move it to
   Settings → Secrets. The error never echoes the value.
3. **Sandbox violation.** The path escapes the opened project (traversal, symlink, UNC). Open the
   project root instead.

## A command did not run

Commands are approval-gated. If you approved in the Approvals panel but the terminal still refuses,
the approval id may not be the one the run used — click *Check approval & run* or approve again from
the Terminal panel.

Timeouts are deliberate: the terminal stops a command that exceeds the configured timeout and reports
exit code 124.

## Gates fail with "No verification gates detected"

LocaCode detects gates from the project's manifests (`package.json` scripts, `pyproject.toml`,
`Cargo.toml`, `go.mod`, `pubspec.yaml`). Add a lint/typecheck/test script, or run the commands
manually in the terminal. A task cannot reach `VERIFY_PASS` without a green gate run.

## "Cannot apply VERIFY_PASS: no passing gate result"

That is the ledger doing its job. Run gates for the task first. Model confidence is not evidence.

## A model download fails the fit check

The estimate says the model will not fit at the chosen context/quantization. Take the suggested
quantization, lower `--context`, or use `--force` and accept the warning. Fit checks are estimates;
`--force` records that you overrode them.

## Compaction stopped with `COMPACTION_INTEGRITY`

A required critical field was missing from the extracted state. Nothing was replaced: the previous
pack is still active. Add the missing task/acceptance criteria (or a ProjectState.md) and retry.

## Secrets will not save

The OS keychain is unavailable in this session (common on headless Linux without a keyring). LocaCode
refuses to write plaintext. Configure a keyring (for example `gnome-keyring` or `kwallet`) and retry.

## Diagnostics

Settings → System → *Export diagnostics JSON* produces a local bundle (hardware, catalog, settings,
logs). It is generated only when you click it, it includes no secrets, and it is never uploaded.
