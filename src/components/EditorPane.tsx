import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';
import { marked } from 'marked';
import { WORKSPACE_ROOT } from '../lib/vfs';
import { useWorkspace } from '../store/workspace';

function languageFor(path: string): string {
  if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'typescript';
  if (path.endsWith('.js') || path.endsWith('.jsx')) return 'javascript';
  if (path.endsWith('.json')) return 'json';
  if (path.endsWith('.html')) return 'html';
  if (path.endsWith('.css')) return 'css';
  if (path.endsWith('.md')) return 'markdown';
  if (path.endsWith('.svg')) return 'xml';
  return 'plaintext';
}

function Welcome() {
  const openFile = useWorkspace((s) => s.openFile);
  const focusTerminal = useWorkspace((s) => s.focusTerminal);

  const hints = [
    { label: 'bun index.ts', action: () => focusTerminal() },
    { label: 'edit README.md', action: () => openFile(`${WORKSPACE_ROOT}/README.md`) },
    { label: 'preview demo/hello.html', action: () => openFile(`${WORKSPACE_ROOT}/demo/hello.html`) },
    { label: 'ls -la | head', action: () => focusTerminal() },
  ];

  return (
    <div className="welcome">
      <svg className="welcome-mark" viewBox="0 0 88 88" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="44" cy="44" r="42" stroke="#2a261f" strokeWidth="1.5" />
        <path
          d="M28 38c-6-12-3-24 3-27 3 9 6 15 9 18M60 38c6-12 3-24-3-27-3 9-6 15-9 18"
          stroke="#f0a050"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <ellipse cx="44" cy="50" rx="18" ry="15" fill="#f0a050" />
        <circle cx="38" cy="47" r="2.5" fill="#0c0c0e" />
        <circle cx="50" cy="47" r="2.5" fill="#0c0c0e" />
        <path d="M41 55c1.5 2 4.5 2 6 0" stroke="#0c0c0e" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      <h1>purr</h1>
      <p className="subtitle">
        a whole dev machine in a browser tab · <em>phones home to nobody</em>
      </p>
      <p className="welcome-desc">
        <strong>just-bash</strong> for real pipes, globs, and unix tools · <strong>bun.wasm</strong> for TypeScript ·
        Monaco · virtual git · coding agent — all local to this tab.
      </p>
      <div className="welcome-hints">
        {hints.map((h) => (
          <button key={h.label} type="button" className="hint-chip" onClick={h.action}>
            {h.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function EditorPane() {
  const activeFile = useWorkspace((s) => s.activeFile);
  const openFiles = useWorkspace((s) => s.openFiles);
  const dirty = useWorkspace((s) => s.dirty);
  const fileContents = useWorkspace((s) => s.fileContents);
  const loadingFiles = useWorkspace((s) => s.loadingFiles);
  const closeFile = useWorkspace((s) => s.closeFile);
  const setActiveFile = useWorkspace((s) => s.setActiveFile);
  const markDirty = useWorkspace((s) => s.markDirty);
  const setFileContent = useWorkspace((s) => s.setFileContent);
  const fileTick = useWorkspace((s) => s.fileTick);
  const reloadFromVfsIfClean = useWorkspace((s) => s.reloadFromVfsIfClean);

  const [viewMode, setViewMode] = useState<'edit' | 'preview'>('preview');
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;

  // Reload clean files when VFS changes (shell wrote something). Never if dirty.
  useEffect(() => {
    if (!activeFile) return;
    if (dirty[activeFile]) return;
    void reloadFromVfsIfClean(activeFile);
  }, [activeFile, fileTick, dirty, reloadFromVfsIfClean]);

  useEffect(() => {
    if (activeFile?.endsWith('.md')) setViewMode('preview');
    else setViewMode('edit');
  }, [activeFile]);

  const isLoading = activeFile ? !!loadingFiles[activeFile] : false;
  const hasBuffer = activeFile ? fileContents[activeFile] !== undefined : false;
  const localContent = activeFile && hasBuffer ? fileContents[activeFile]! : '';

  const onChange = useCallback(
    (value: string | undefined) => {
      if (!activeFile) return;
      // Ignore spurious empty onChange while loading / before first buffer
      if (loadingFiles[activeFile]) return;
      if (fileContents[activeFile] === undefined && (value === undefined || value === '')) return;
      const v = value ?? '';
      setFileContent(activeFile, v);
      markDirty(activeFile, true);
    },
    [activeFile, fileContents, loadingFiles, markDirty, setFileContent],
  );

  /** Always read latest state — never a stale React closure. */
  const saveNow = useCallback(async () => {
    // Prefer Monaco model text (source of truth for what's on screen)
    const ed = editorRef.current;
    const path = activeFileRef.current;
    if (!path) return;

    let text: string | undefined;
    if (ed) {
      text = ed.getValue();
    } else {
      text = useWorkspace.getState().fileContents[path];
    }

    if (text === undefined) return;
    if (useWorkspace.getState().loadingFiles[path]) return;

    // Sync store then persist
    useWorkspace.getState().setFileContent(path, text);
    await useWorkspace.getState().saveFile(path, text);
  }, []);

  // Global Ctrl/Cmd+S — always uses saveNow (stable, reads latest)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        e.stopPropagation();
        void saveNow();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [saveNow]);

  const onMount: OnMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    monaco.editor.setTheme('purr-dark');
    // Bind save to latest getValue() — never a closed-over path/content
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      void saveNow();
    });
  }, [saveNow]);

  const isMd = activeFile?.endsWith('.md');
  const mdHtml = useMemo(() => {
    if (!isMd) return '';
    return marked.parse(localContent, { async: false }) as string;
  }, [isMd, localContent]);

  if (!activeFile) {
    return (
      <div className="editor-area">
        <Welcome />
      </div>
    );
  }

  return (
    <div className="editor-area">
      <div className="tabs">
        {openFiles.map((f) => {
          const name = f.split('/').pop() ?? f;
          return (
            <div
              key={f}
              className={`tab ${f === activeFile ? 'active' : ''}`}
              onClick={() => setActiveFile(f)}
            >
              {dirty[f] && <span className="dirty" />}
              <span>{name}</span>
              <button
                type="button"
                className="close"
                onClick={(e) => {
                  e.stopPropagation();
                  closeFile(f);
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      {isLoading && !hasBuffer ? (
        <div
          style={{
            flex: 1,
            display: 'grid',
            placeItems: 'center',
            color: 'var(--text-mute)',
            fontSize: 12,
          }}
        >
          loading…
        </div>
      ) : isMd && viewMode === 'preview' ? (
        <>
          <div className="editor-toolbar">
            <button type="button" className="btn btn-ghost" onClick={() => setViewMode('edit')}>
              ✎ edit
            </button>
          </div>
          <div className="markdown-view" dangerouslySetInnerHTML={{ __html: mdHtml }} />
        </>
      ) : (
        <>
          {isMd && (
            <div className="editor-toolbar">
              <button type="button" className="btn btn-ghost" onClick={() => setViewMode('preview')}>
                preview
              </button>
              {dirty[activeFile] && (
                <button type="button" className="btn btn-ghost" onClick={() => void saveNow()}>
                  save
                </button>
              )}
            </div>
          )}
          {!isMd && dirty[activeFile] && (
            <div className="editor-toolbar">
              <button type="button" className="btn btn-ghost" onClick={() => void saveNow()}>
                save ⌘S
              </button>
            </div>
          )}
          <div style={{ flex: 1, minHeight: 0 }}>
            {/* Only mount Monaco once we have a buffer — avoids flashing empty + saving empty */}
            {hasBuffer && (
              <Editor
                height="100%"
                path={activeFile}
                language={languageFor(activeFile)}
                value={localContent}
                onChange={onChange}
                theme="vs-dark"
                options={{
                  fontSize: 13,
                  fontFamily: "'IBM Plex Mono', 'SF Mono', ui-monospace, monospace",
                  minimap: { enabled: false },
                  padding: { top: 12 },
                  scrollBeyondLastLine: false,
                  renderLineHighlight: 'line',
                  overviewRulerLanes: 0,
                  hideCursorInOverviewRuler: true,
                  scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
                  smoothScrolling: true,
                  cursorBlinking: 'smooth',
                  wordWrap: 'on',
                  tabSize: 2,
                  automaticLayout: true,
                  bracketPairColorization: { enabled: true },
                }}
                beforeMount={(monaco) => {
                  monaco.editor.defineTheme('purr-dark', {
                    base: 'vs-dark',
                    inherit: true,
                    rules: [],
                    colors: {
                      'editor.background': '#0a0a0c',
                      'editor.foreground': '#e8e2d6',
                      'editorLineNumber.foreground': '#5c5548',
                      'editorLineNumber.activeForeground': '#8a8070',
                      'editor.selectionBackground': '#f0a05033',
                      'editor.lineHighlightBackground': '#141311',
                      'editorCursor.foreground': '#f0a050',
                      'editorIndentGuide.background': '#1e1b17',
                      'editorIndentGuide.activeBackground': '#2a261f',
                    },
                  });
                }}
                onMount={onMount}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
