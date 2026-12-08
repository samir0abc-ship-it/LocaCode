# ADR 0008 — Agentic chat: tool loop with resumable approvals

**Status:** accepted · **Date:** 2026-12-08

## Context

The chat panel streamed a single model completion. The JSON-schema tool registry already existed
(`read_file`, `list_files`, `search_text`, `write_file`, `run_command`) but the model could not use
it. "Full agentic" means the model must be able to inspect the real project, act, observe the
result, and continue — without ever bypassing the approval model.

A write or command cannot block an Electron IPC call until a human clicks. The turn therefore has
to pause durably and resume from the exact same transcript.

## Decision

- `src/core/agent/loop.ts` owns the loop. It is pure: the caller supplies the engine, the tool
  descriptors and an `executeTool` callback. No Electron, filesystem or permission imports.
- The model may request several tools per step. Read tools run immediately. Write and exec tools
  return `approval-required`, and the loop returns a `PendingToolCall` with the full message list.
- `AppController` stores the paused session (adapter, model id, messages, pending call). The pending
  approval carries a real diff (for `write_file`) or the exact command (for `run_command`), so the
  user reviews what will happen, not a generic "allow tool" prompt.
- `chat:resume` appends the approved tool result and continues the same turn. `chat:cancel` appends
  a rejection result so the model can choose another approach.
- Step budget is 10 by default. Tool output is capped at 12,000 characters with an explicit
  truncation marker. Invalid JSON arguments are returned to the model as a tool error.
- Only `read`, `write` and `exec` tools are exposed to the engine. Network, deploy and destructive
  capabilities stay outside the chat tool surface.
- A new user turn discards an unanswered approval; there is no hidden queue of stale actions.
- Models that do not support tool calling still work: they return plain text and the loop completes
  after one step.

## Consequences

- `--mock` demonstrates the loop with a real, read-only `list_files` call once a project is open;
  no inference is faked.
- The approval diff for `write_file` is preview-only. The actual write still goes through
  `WorkspaceService` sandboxing and `assertNoSecrets`.
- Approvals decided from the separate Approvals panel do not auto-resume the chat. The inline
  Approve/Reject buttons in the chat are the canonical continuation path; this keeps streaming
  ownership in one place.
- The loop never retries a failed tool call by itself. Bounded repair remains an orchestrator
  concern, not a transport concern.
