import { useWorkspace } from '../store/workspace';
import { TerminalPane } from './Terminal';

export function BottomPanel() {
  const bottomTab = useWorkspace((s) => s.bottomTab);
  const setBottomTab = useWorkspace((s) => s.setBottomTab);
  const previewHtml = useWorkspace((s) => s.previewHtml);
  const previewPath = useWorkspace((s) => s.previewPath);

  return (
    <div className="bottom-panel">
      <div className="bottom-tabs">
        {(['terminal', 'console', 'preview'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            className={`bottom-tab ${bottomTab === tab ? 'active' : ''}`}
            onClick={() => setBottomTab(tab)}
          >
            {tab}
          </button>
        ))}
        {previewPath && bottomTab === 'preview' && (
          <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-mute)', fontFamily: 'var(--font-mono)' }}>
            {previewPath}
          </span>
        )}
      </div>
      <div className="bottom-body">
        <div style={{ display: bottomTab === 'terminal' ? 'block' : 'none', height: '100%' }}>
          <TerminalPane />
        </div>
        {bottomTab === 'console' && (
          <div className="console-view">
            Console output from <code>bun</code> appears in the terminal.
            <br />
            <br />
            Use the terminal tab for interactive commands and program logs.
          </div>
        )}
        {bottomTab === 'preview' && (
          previewHtml ? (
            <iframe
              className="preview-frame"
              title="preview"
              sandbox="allow-scripts"
              srcDoc={previewHtml}
            />
          ) : (
            <div className="preview-empty">
              No preview yet.
              <br />
              Run <code style={{ color: 'var(--accent)' }}>preview demo/hello.html</code> in the terminal
              <br />
              or open an HTML file and preview it.
            </div>
          )
        )}
      </div>
    </div>
  );
}
