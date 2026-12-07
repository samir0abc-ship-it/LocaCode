# Security policy

LocaCode is a local-first desktop application. It collects no telemetry, has no account system and
does not contact a server unless you explicitly ask it to.

## Reporting a vulnerability

Do not open a public issue for a security bug. Send a private report to the maintainers with:

- the LocaCode version and your OS,
- a minimal reproduction (steps, command, or file content),
- the impact you believe it has.

You will get an acknowledgement, then an assessment and a fix timeline. Please give us a chance to
ship a fix before public disclosure.

## Threat model

Assets: your project files, your credentials, your machine.

In scope:

- Escaping the opened project folder (path traversal, symlinks, UNC paths).
- Bypassing an approval: writing without a reviewed diff, executing a command, network access,
  destructive operations, deploys, model downloads.
- Leaking a secret into the UI, logs, diagnostics, artifacts, `ProjectState.md` or the model prompt.
- A tool or plugin obtaining capabilities it was not granted.
- Unintended network egress in the default flow.

Out of scope (documented behaviour):

- A malicious model *suggestion*. The model cannot act on its own: every write and command still
  passes through the approval queue.
- A hostile native binary you choose to run in the terminal. Command execution is approval-gated, not
  virtualized.
- A hostile `llama-server` binary you point Settings → Engine at. LocaCode launches exactly the
  resolved path with a fixed argument list after an `exec` approval, and auto-start only reuses that
  approved path; it does not sandbox the process.
- Plugin code escaping its worker. The worker is **fault isolation**, not a security boundary; see
  `docs/decisions/0006-plugin-worker-sandbox.md`. Only install plugins you trust.

## Controls

| Area | Control |
| --- | --- |
| Filesystem | `WorkspaceSandbox` refuses traversal, absolute escapes and symlink escapes |
| Writes | Diff approval; a write is rejected unless its approval id is approved |
| Commands | `classifyCommand` risk tiers; exec/network/destructive/deploy always need approval |
| Secrets | Stored only via Electron `safeStorage`; never returned to the renderer; never in `settings.json` |
| Secret scanning | Critical/high findings block a write and are reported without the value |
| Tools | JSON schema validation, permission gate, hard timeout, redacted audit log |
| Plugins | Worker isolation with timeout + memory cap; install requires approval |
| Context | Secret-looking values are redacted before they enter logs or artifacts |
| Network | Off by default; only explicit downloads, skill installs, opt-in research and a provider you configure |
| Local engine | Launch is an `exec` approval showing the exact command; loopback bind only; the approved path is recorded and a changed path needs a new approval; the process tree is stopped on quit |

## Secrets in this repository

No credential belongs in the repository. `.env` is git-ignored; `.env.example` documents names only.
Reported leaked credentials are rotated, not just removed from history.

## Supported versions

The project is pre-1.0. Security fixes land on the default branch; there are no maintained release
branches yet.
