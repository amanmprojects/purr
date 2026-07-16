import { useWorkspace } from '../store/workspace';
import { vfs, WORKSPACE_ROOT } from '../lib/vfs';

export function TitleBar() {
  const agentOpen = useWorkspace((s) => s.agentOpen);
  const setAgentOpen = useWorkspace((s) => s.setAgentOpen);
  const running = useWorkspace((s) => s.running);
  const setRunning = useWorkspace((s) => s.setRunning); // stop button
  const activeFile = useWorkspace((s) => s.activeFile);
  const setPreview = useWorkspace((s) => s.setPreview);
  const setBottomTab = useWorkspace((s) => s.setBottomTab);
  const focusTerminal = useWorkspace((s) => s.focusTerminal);
  const setSettingsOpen = useWorkspace((s) => s.setSettingsOpen);

  const onRun = async () => {
    const target =
      activeFile && !activeFile.endsWith('.md') && !activeFile.endsWith('.svg')
        ? activeFile
        : `${WORKSPACE_ROOT}/index.ts`;

    setBottomTab('terminal');
    focusTerminal();

    if (target.endsWith('.html')) {
      const html = await vfs.read(target);
      setPreview(target, html ?? '');
      window.dispatchEvent(
        new CustomEvent('purr:shell-exec', {
          detail: { line: `preview ${JSON.stringify(target)}` },
        }),
      );
      return;
    }

    // Run through just-bash terminal (output + hooks live there)
    window.dispatchEvent(
      new CustomEvent('purr:shell-exec', {
        detail: { line: `bun ${JSON.stringify(target)}` },
      }),
    );
  };

  return (
    <header className="titlebar">
      <div className="titlebar-left">
        <div className="titlebar-logo">
          <span className="cat">🐱</span>
          <span>purr</span>
        </div>
        <span className="titlebar-tagline">
          a whole dev machine in a browser tab · <em>phones home to nobody</em>
        </span>
      </div>
      <div className="titlebar-actions">
        <button type="button" className="btn btn-ghost" onClick={() => setSettingsOpen(true)} title="Settings">
          settings
        </button>
        <button
          type="button"
          className={`btn-icon ${agentOpen ? 'active' : ''}`}
          title="Toggle agent"
          onClick={() => setAgentOpen(!agentOpen)}
        >
          ✦
        </button>
        <button type="button" className="btn btn-run" onClick={() => void onRun()} disabled={running}>
          {running ? '…' : '▸ run'}
        </button>
        <button
          type="button"
          className="btn btn-stop"
          disabled={!running}
          onClick={() => setRunning(false)}
          title="Stop"
        >
          ■ stop
        </button>
      </div>
    </header>
  );
}
