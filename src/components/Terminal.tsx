import { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { attachShellDriver, setShellHooks, type ShellDriver } from '../lib/shell';
import { useWorkspace } from '../store/workspace';

const GREETING: readonly string[] = [
  '\x1b[1;38;5;214mpurr\x1b[0m \x1b[2m— a dev machine in this tab. just-bash, bun.wasm, nothing leaves the browser.\x1b[0m',
  '\x1b[2mtry \x1b[0m\x1b[36mbun index.ts\x1b[0m\x1b[2m · \x1b[0m\x1b[36mbun run start\x1b[0m\x1b[2m · \x1b[0m\x1b[36mls -la\x1b[0m\x1b[2m · \x1b[0m\x1b[36medit README.md\x1b[0m',
  '',
];

export function TerminalPane() {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const driverRef = useRef<ShellDriver | null>(null);

  const openFile = useWorkspace((s) => s.openFile);
  const setPreview = useWorkspace((s) => s.setPreview);
  const setRunning = useWorkspace((s) => s.setRunning);
  const refreshFiles = useWorkspace((s) => s.refreshFiles);
  const terminalFocusToken = useWorkspace((s) => s.terminalFocusToken);
  const bottomTab = useWorkspace((s) => s.bottomTab);
  const bottomPanelOpen = useWorkspace((s) => s.bottomPanelOpen);

  useEffect(() => {
    if (!hostRef.current || termRef.current) return;

    const term = new XTerm({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 12.5,
      fontFamily: "'IBM Plex Mono', 'SF Mono', ui-monospace, monospace",
      lineHeight: 1.35,
      theme: {
        background: '#0f0e0d',
        foreground: '#e8e2d6',
        cursor: '#f0a050',
        cursorAccent: '#0f0e0d',
        selectionBackground: '#f0a05044',
        black: '#0a0a0c',
        red: '#e86c6c',
        green: '#6dca8c',
        yellow: '#f0a050',
        blue: '#6a9eff',
        magenta: '#b794f4',
        cyan: '#6ec6c6',
        white: '#e8e2d6',
        brightBlack: '#5c5548',
        brightRed: '#e86c6c',
        brightGreen: '#6dca8c',
        brightYellow: '#f0a050',
        brightBlue: '#6a9eff',
        brightMagenta: '#b794f4',
        brightCyan: '#6ec6c6',
        brightWhite: '#ffffff',
      },
      allowProposedApi: true,
      scrollback: 5000,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(hostRef.current);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

    setShellHooks({
      openFile: (path) => {
        openFile(path);
        refreshFiles();
      },
      setPreview: (path, html) => setPreview(path, html),
      onRunStart: () => setRunning(true),
      onRunEnd: () => {
        setRunning(false);
        refreshFiles();
      },
      refreshFiles,
      flushOpenFiles: () => useWorkspace.getState().flushOpenFiles(),
    });

    const driver = attachShellDriver({
      write: (data) => term.write(data),
      onFsChanged: () => refreshFiles(),
      greeting: GREETING,
    });
    driverRef.current = driver;
    driver.start();

    term.onData((data) => {
      void driver.handleInput(data);
    });

    const onRunResult = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as {
        target: string;
        ok: boolean;
        logs: string[];
        error?: string;
      };
      // Prefer shell exec so cwd/env stay consistent
      void driver.exec(`bun ${JSON.stringify(detail.target)}`, { echo: true });
    };
    // Title bar dispatches purr:run-result after running itself — skip double run.
    // Instead listen for purr:shell-exec
    const onShellExec = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as { line: string };
      if (detail?.line) void driver.exec(detail.line, { echo: true });
    };
    window.addEventListener('purr:shell-exec', onShellExec);
    // Keep run-result for status only (no re-exec)
    void onRunResult;

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        /* ignore */
      }
    });
    ro.observe(hostRef.current);

    return () => {
      window.removeEventListener('purr:shell-exec', onShellExec);
      ro.disconnect();
      term.dispose();
      termRef.current = null;
      driverRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (bottomTab === 'terminal' && bottomPanelOpen) {
      try {
        fitRef.current?.fit();
      } catch {
        /* ignore */
      }
      termRef.current?.focus();
    }
  }, [bottomTab, terminalFocusToken, bottomPanelOpen]);

  return <div className="terminal-host" ref={hostRef} />;
}
