# 0010 — Claude-Code-style shell (four anchors + control center)

## Context

The first UI exposed twelve equal nav destinations and a footer status bar. Every screen was
reachable, but the default view carried navigation weight that belongs to a chat-first tool. The
refactor reorganises the same functionality around four anchors without deleting any control.

## Decision

- **Anchors**: left sidebar (projects and session history), Work (transcript + composer),
  Models (two category cards), right rail (browser, terminal, files, changes, tasks, context).
  Settings becomes a ten-tab control center behind ⌘,.
- **Single source of truth** for the map: `src/ui/navigation.ts` holds the old→new screen table,
  the old→new control table with a `data-locator` per control, the reachability map, the nav
  inventory and the shortcut list. `tests/ui-coverage.test.ts` asserts every locator is rendered in
  the source tree, so a control cannot be dropped silently.
- **Buttons become menus**: the task board's 16 event buttons and 8 status buttons are now an
  "Advance state" menu (only transitions the deterministic state machine accepts from the current
  state, probed through `Orchestrator.canTransition`) and a status dropdown. Run gates / write
  ledger / delete live in an Actions menu, with delete confirmed in a second step.
- **Theme default is dark** (charcoal); light stays available in Settings → General and the palette.
  The calm teal/slate palette, emerald/sky/rose accents and the no-yellow/no-purple/no-gradient rule
  are unchanged.

## Consequences and honest limits

- **Session history is local-only.** Transcripts and session metadata live in `localStorage`
  (`src/ui/sessions.ts`). No backend session store was invented, and nothing leaves the machine.
- **Auto-accept is not offered.** The composer shows Plan / Act / Auto-accept, but Auto-accept is
  disabled: project policy keeps writes, exec, network, destructive and deploy behind approval.
  Settings → Permissions shows the enforced matrix and a fixed "reads only" auto-accept policy.
- **Deny list is enforced, allow list is not.** `AppSettings.commandDenyList` is checked in
  `AppController.requestApproval` before an approval is created, so a denied command never reaches
  the queue. There is no allow list that skips approvals; adding one would weaken a non-negotiable.
- **Connectors stay a registry.** The MCP backend is a bundled descriptor registry, so
  Settings → Connectors renders it read-only and `/mcp list|tools <id>` reads the same registry.
  Connector add/enable/remove is not faked; it needs a real runtime first.
- **Manual compaction** has no IPC in this build. "Compact now" opens the Context panel and states
  the automatic 0.70/0.80/0.90 policy instead of pretending to start a run.
- **Skills are fully conversational**: `/skill install|list|enable|disable|remove|view` uses the
  existing approval flow and the Settings → Skills panel reflects the same store.
