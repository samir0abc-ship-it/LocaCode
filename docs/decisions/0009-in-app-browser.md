# ADR 0009 — In-app browser and screenshots

**Status:** accepted · **Date:** 2026-12-08

## Context

Building a UI without seeing it is guesswork. Users need to open their dev server inside LocaCode,
look at the page, and hand what they see to the model as evidence. That requires (a) a browser view
inside the app, (b) a real screenshot pipeline, and (c) a safe way to attach an image to chat.

Three Electron options exist: `BrowserView` (deprecated), `WebContentsView` (main-owned, needs manual
bounds syncing from React), and `<webview>` (renderer-owned, needs `webviewTag`). Electron discourages
`<webview>` for general apps but it fits here: one tab, navigation controlled by the panel, and no
main-process layout coupling.

## Decision

- **One sandboxed `<webview>`** created imperatively in `BrowserPanel`, with
  `partition="persist:locacode-browser"`, `contextIsolation=yes`, `nodeIntegration=no`, `sandbox=yes`.
  It never loads a preload script. `window.open` and popups are redirected into the same view by the
  main process (`setWindowOpenHandler` on the attached guest).
- **http(s) only.** `normalizeBrowserUrl` front-loads `http://` for loopback hosts and `https://` for
  public hosts; `file:`, `javascript:`, `mailto:` and app schemes are rejected. The renderer never
  receives filesystem URLs through this panel.
- **Screenshots belong to the project.** Captures are written to `<project>/.locacode/screenshots`
  (already gitignored), or app-data artifacts when no project is open. The first capture also writes
  `<project>/.locacode/.gitignore` containing `*` (never overwriting an existing file), so screenshots
  cannot leak into a commit. Nothing is uploaded. Files are named `shot-YYYYMMDD-HHMMSS[-full].png`.
- **Viewport and full-page capture.** The viewport uses `webContents.capturePage()`. Full page uses
  `Page.captureScreenshot` with `captureBeyondViewport` and a `Page.getLayoutMetrics` clip; if the
  debugger is unavailable the call falls back to the viewport and says so in `note`.
- **Bounded images.** The longest edge is scaled to 4096 px and PNGs over 16 MB are refused, so a
  giant page cannot freeze the renderer.
- **Chat hand-off through a renderer store, not a second IPC path.** `chatBridge` holds up to six
  pending attachments; the Browser panel adds one and switches to Chat. Chat sends data URLs to the
  main process.
- **Vision is opt-in.** `visionEnabled` defaults to false. When off, the file is still saved and the
  model receives a text note with the path; when on, `toOpenAiMessages` emits OpenAI `image_url`
  content parts, which llama.cpp accepts only when the model was loaded with an `mmproj` projector.
  Text-only models would otherwise reject the whole request.
- **Only user messages carry images**, at most four per message, only PNG/JPEG/WebP data URLs under
  8 MB each.

## Consequences

- Switching panels does not reload the page: `ChatPanel` and `BrowserPanel` stay mounted and are
  hidden with CSS. Chat history now survives navigation too.
- The webview is a rendering surface, not a permission grant. It cannot reach Node, the filesystem or
  LocaCode tool permissions.
- The heuristic token counter does not price image tokens. The 4-image cap plus the 4096 px limit
  bounds the risk; a vision-aware counter is future work.
- Screenshot capture requires the panel to be visible (a hidden webview renders nothing). The UI
  disables capture until a page has loaded.
- `npm run verify:browser` runs `scripts/dev/browser-harness.cjs`: it serves a local page, embeds it
  in a real `<webview>`, captures viewport and full page, and validates the PNG sizes. This is a dev
  harness, not part of the offline unit suite.
