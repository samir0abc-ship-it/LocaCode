# ADR 0007 — The app manages `llama-server` itself

- Status: accepted
- Date: 2026-12-07

## Context

v0.1 could only talk to an OpenAI-compatible endpoint the user had already started. The rule "no
separate backend setup; any sidecar is auto-managed by the app" was therefore unmet: a user who
pulled a GGUF had to find a llama.cpp build, open a terminal, start `llama-server` with the right
flags, and copy the URL into Settings. That is exactly the setup this project exists to avoid.

At the same time, launching a process is an `exec` action and the project's permission model says
exec needs approval. Bundling a compiled llama.cpp runtime was rejected earlier (ADR 0002 /
ProjectState): weights and large native binaries are not shipped, and the embedded runtime stays
honestly unavailable in this build.

## Decision

Add a supervisor in the main process (`electron/main/services/llamaServer.ts`) that:

1. Resolves a `llama-server` executable in a fixed order — the path configured in Settings, then
   `<app-data>/runtime/`, then `PATH` — and never guesses a download URL.
2. Starts it with a fixed, minimal argument set: `--model`, `--alias`, `--host 127.0.0.1`,
   `--port`, `--ctx-size`, `--n-gpu-layers`, optional `--threads`. It binds loopback only.
3. Picks a free port in 18080–18180 unless the user pinned one, so a stale process is never reused.
4. Polls `/health` (falling back to `/v1/models`) until the model is loaded, then reports `running`
   with the base URL and PID. Load time is bounded (90 s default) and a timeout stops the process.
5. Streams stdout/stderr into a bounded in-memory ring and `<app-data>/logs/llama-server.log`,
   surfaced in Settings → Engine.
6. Stops the process tree on Stop, on model switch, and on `before-quit`, so no orphan keeps a
   model loaded.

Starting is gated: the first `start` returns an `exec` approval containing the exact command line.
Approving it records `llamaServer.trustedBinary`. `autoStart` is opt-in and only ever launches that
exact path; changing the path clears the trust and requires a new approval.

Engine preference (`auto` | `llama-server` | `remote` | `mock`) decides routing. `auto` prefers a
running local engine, then a configured remote provider; an explicit preference never silently
falls back to a different engine, and the chat reply explains which state blocked it.

## Consequences

- A user who has a llama.cpp build gets a working local model from the UI: pick the model, press
  Start, approve once. No terminal.
- LocaCode still does not ship or download the runtime. Without a build the status is `unavailable`
  with an install hint — honest, not a silent mock.
- The supervisor is plain Node (no Electron imports), so its argument building, binary discovery,
  port selection, health probe and full start/stop lifecycle are covered by tests with a fixture
  server.
- Process supervision is best-effort: a hard kill of the Electron main process can leave the child
  running. The next start picks a different free port and the UI shows the old PID, so this is
  visible rather than silently wrong.
- Downloading a verified llama.cpp build from a pinned release remains future work; it needs a
  checksum catalogue before it can be offered.
