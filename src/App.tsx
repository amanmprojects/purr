import { useEffect } from 'react';
import { useWorkspace } from './store/workspace';
import { TitleBar } from './components/TitleBar';
import { FileTree } from './components/FileTree';
import { EditorPane } from './components/EditorPane';
import { BottomPanel } from './components/BottomPanel';
import { AgentPanel } from './components/AgentPanel';
import { SettingsModal } from './components/SettingsModal';
import { ensureBunWasm } from './lib/runner';

export default function App() {
  const ready = useWorkspace((s) => s.ready);
  const init = useWorkspace((s) => s.init);
  const bottomPanelOpen = useWorkspace((s) => s.bottomPanelOpen);
  const toggleBottomPanel = useWorkspace((s) => s.toggleBottomPanel);

  useEffect(() => {
    void init();
    // warm bun.wasm in background (first transpile is instant after this)
    void ensureBunWasm().catch(() => {
      /* will retry on first run */
    });
  }, [init]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Ctrl+` / Cmd+` — toggle bottom panel (terminal)
      if ((e.ctrlKey || e.metaKey) && e.key === '`' && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        toggleBottomPanel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleBottomPanel]);

  if (!ready) {
    return (
      <div className="loading-screen">
        <div>
          <div className="spin" />
          <div>booting purr…</div>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <TitleBar />
      <div className="main">
        <FileTree />
        <div className={`center ${bottomPanelOpen ? '' : 'bottom-collapsed'}`.trim()}>
          <EditorPane />
          <div className={`bottom-slot ${bottomPanelOpen ? '' : 'hidden'}`.trim()} aria-hidden={!bottomPanelOpen}>
            <BottomPanel />
          </div>
        </div>
        <AgentPanel />
      </div>
      <SettingsModal />
    </div>
  );
}
