import { useState, useEffect } from 'react';
import { loadAgentSettings, saveAgentSettings } from '../lib/agent';
import { useWorkspace } from '../store/workspace';

export function SettingsModal() {
  const open = useWorkspace((s) => s.settingsOpen);
  const setOpen = useWorkspace((s) => s.setSettingsOpen);
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('grok-4.5');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (open) {
      const s = loadAgentSettings();
      setApiKey(s.apiKey);
      setModel(s.model);
      setSaved(false);
    }
  }, [open]);

  if (!open) return null;

  const onSave = () => {
    saveAgentSettings({ apiKey: apiKey.trim(), model: model.trim() || 'grok-4.5' });
    setSaved(true);
    setTimeout(() => setOpen(false), 400);
  };

  return (
    <div className="modal-backdrop" onClick={() => setOpen(false)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Agent settings</h3>
        <p>
          Optional xAI API key enables Grok for multi-step coding. The key is stored only in this
          browser's localStorage — never sent anywhere except api.x.ai. For production apps, proxy
          through a backend.
        </p>
        <div className="field">
          <label>xAI API key</label>
          <input
            type="password"
            placeholder="xai-…"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
          />
        </div>
        <div className="field">
          <label>Model</label>
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="grok-4.5" />
        </div>
        <p style={{ fontSize: 11.5, marginBottom: 0 }}>
          Get a key at{' '}
          <a href="https://console.x.ai" target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>
            console.x.ai
          </a>
          . Leave blank to use the offline agent.
        </p>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={onSave}>
            {saved ? 'Saved' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
