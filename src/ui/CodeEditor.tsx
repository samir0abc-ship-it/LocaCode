import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';

/**
 * Monaco is bundled locally (no CDN), so the editor works offline and the CSP allows it.
 * Only the core editor is imported; code is shown as plain text, so no language workers load.
 */
(self as unknown as { MonacoEnvironment: { getWorker: () => Worker } }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

let themeReady = false;

function ensureTheme() {
  if (themeReady) return;
  monaco.editor.defineTheme('locacode', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: 'cbd5e1', background: '0b0f14' },
      { token: 'comment', foreground: '64748b', fontStyle: 'italic' },
      { token: 'string', foreground: '5eead4' },
      { token: 'keyword', foreground: '7dd3fc' },
      { token: 'number', foreground: '6ee7b7' },
    ],
    colors: {
      'editor.background': '#0b0f14',
      'editor.foreground': '#cbd5e1',
      'editorLineNumber.foreground': '#334155',
      'editorLineNumber.activeForeground': '#94a3b8',
      'editor.lineHighlightBackground': '#111820',
      'editor.selectionBackground': '#14b8a633',
      'editorCursor.foreground': '#2dd4bf',
      'editorIndentGuide.background1': '#1e293b',
      'editorGutter.background': '#0b0f14',
      'scrollbarSlider.background': '#33415566',
      'scrollbarSlider.hoverBackground': '#47556988',
      'diffEditor.insertedTextBackground': '#10b9811f',
      'diffEditor.removedTextBackground': '#f43f5e1f',
      'diffEditor.insertedLineBackground': '#10b98114',
      'diffEditor.removedLineBackground': '#f43f5e14',
    },
  });
  themeReady = true;
}

const BASE_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  theme: 'locacode',
  automaticLayout: true,
  minimap: { enabled: false },
  fontSize: 11.5,
  lineHeight: 1.55,
  fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  fontLigatures: true,
  scrollBeyondLastLine: false,
  renderLineHighlight: 'line',
  smoothScrolling: true,
  cursorBlinking: 'smooth',
  padding: { top: 8, bottom: 8 },
  scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9, useShadows: false },
  overviewRulerLanes: 0,
  guides: { indentation: false },
  wordWrap: 'off',
  tabSize: 2,
};

export function CodeEditor({
  value,
  onChange,
  readOnly = false,
  className,
}: {
  value: string;
  onChange?: (next: string) => void;
  readOnly?: boolean;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!hostRef.current) return;
    ensureTheme();
    const editor = monaco.editor.create(hostRef.current, {
      ...BASE_OPTIONS,
      value,
      readOnly,
      domReadOnly: readOnly,
    });
    editorRef.current = editor;
    const subscription = editor.onDidChangeModelContent(() => {
      onChangeRef.current?.(editor.getValue());
    });
    return () => {
      subscription.dispose();
      editor.dispose();
      editorRef.current = null;
    };
    // Created once per mount; value/readOnly sync below.
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (editor.getValue() !== value) editor.setValue(value);
  }, [value]);

  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly, domReadOnly: readOnly });
  }, [readOnly]);

  return <div ref={hostRef} className={`min-h-0 overflow-hidden rounded-lg border border-ink-800 ${className ?? ''}`} />;
}

/** Side-by-side diff for approving a write. Read-only: approval happens with an explicit button. */
export function MonacoDiff({
  original,
  modified,
  className,
}: {
  original: string;
  modified: string;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    ensureTheme();
    const diff = monaco.editor.createDiffEditor(hostRef.current, {
      ...BASE_OPTIONS,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: false,
      ignoreTrimWhitespace: false,
      renderOverviewRuler: false,
    });
    diffRef.current = diff;
    return () => {
      diff.dispose();
      diffRef.current = null;
    };
  }, []);

  useEffect(() => {
    const diff = diffRef.current;
    if (!diff) return;
    const originalModel = monaco.editor.createModel(original, 'plaintext');
    const modifiedModel = monaco.editor.createModel(modified, 'plaintext');
    const previous = diff.getModel();
    diff.setModel({ original: originalModel, modified: modifiedModel });
    previous?.original.dispose();
    previous?.modified.dispose();
  }, [original, modified]);

  return <div ref={hostRef} className={`min-h-0 overflow-hidden rounded-lg border border-ink-800 ${className ?? ''}`} />;
}
