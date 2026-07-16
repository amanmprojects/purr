import { useState, useEffect } from 'react';
import {
  loadAgentSettings,
  saveAgentSettings,
  fetchAgentStatus,
  loginSuperGrok,
  type AgentStatus,
} from '../lib/agent';
import { useWorkspace } from '../store/workspace';

export function SettingsModal() {
  const open = useWorkspace((s) => s.settingsOpen);
  const setOpen = useWorkspace((s) => s.setSettingsOpen);
  const [model, setModel] = useState('supergrok/grok-4.3');
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginMsg, setLoginMsg] = useState('');

  useEffect(() => {
    if (open) {
      const s = loadAgentSettings();
      setModel(s.model);
      setSaved(false);
      setLoginMsg('');
      void fetchAgentStatus().then(setStatus);
    }
  }, [open]);

  if (!open) return null;

  const onSave = () => {
    saveAgentSettings({ model: model.trim() || 'supergrok/grok-4.3' });
    setSaved(true);
    setTimeout(() => setOpen(false), 400);
  };

  const onLogin = async () => {
    setLoginBusy(true);
    setLoginMsg('Starting SuperGrok OAuth… a browser window should open.');
    try {
      await loginSuperGrok((kind, payload) => {
        if (kind === 'auth_url') {
          setLoginMsg(
            `Authorize at the opened tab${payload.instructions ? ` — ${payload.instructions}` : ''}`,
          );
        } else if (kind === 'done') {
          setLoginMsg(
            typeof payload.message === 'string'
              ? payload.message
              : 'Login complete. SuperGrok is ready.',
          );
        } else if (kind === 'status' && typeof payload.info === 'string') {
          setLoginMsg(payload.info);
        }
      });
      const next = await fetchAgentStatus();
      setStatus(next);
      if (!loginMsg.includes('complete')) {
        setLoginMsg('Login flow finished. Check status above.');
      }
    } catch (e) {
      setLoginMsg(
        (e instanceof Error ? e.message : String(e)) +
          ' — or run `npx pi` then `/login supergrok`.',
      );
    } finally {
      setLoginBusy(false);
    }
  };

  const authConfigured = !!status?.supergrokAuth?.configured;

  return (
    <div className="modal-backdrop" onClick={() => setOpen(false)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Agent settings</h3>
        <p>
          Purr embeds the{' '}
          <strong>Pi coding agent</strong> with{' '}
          <a
            href="https://pi.dev/packages/pi-supergrok"
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--accent)' }}
          >
            pi-supergrok
          </a>{' '}
          for SuperGrok / xAI OAuth models. No API key is stored in the browser — auth lives in
          Pi&apos;s <code>~/.pi/agent/auth.json</code>.
        </p>

        <div className="field">
          <label>Status</label>
          <div style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--muted)' }}>
            {!status && <span>Checking…</span>}
            {status && !status.ok && (
              <span>
                Pi server unreachable ({status.error}). Start with <code>npm run dev</code>.
              </span>
            )}
            {status?.ok && (
              <span>
                Engine: {status.engine}
                {status.package ? ` · package ${status.package}` : ''}
                <br />
                SuperGrok: {authConfigured ? 'authenticated' : 'not logged in'}
                {status.models?.length ? ` · ${status.models.length} models` : ''}
              </span>
            )}
          </div>
        </div>

        <div className="field">
          <label>Model</label>
          <input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="supergrok/grok-4.3"
            list="supergrok-models"
          />
          <datalist id="supergrok-models">
            {(status?.models || []).map((m) => (
              <option key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>
                {m.name}
              </option>
            ))}
            <option value="supergrok/grok-4.3" />
            <option value="supergrok/grok-4.5" />
            <option value="supergrok/grok-composer-2.5-fast" />
          </datalist>
        </div>

        <div className="field">
          <label>SuperGrok OAuth</label>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void onLogin()}
            disabled={loginBusy || !status?.ok}
            style={{ width: '100%' }}
          >
            {loginBusy ? 'Waiting for browser…' : authConfigured ? 'Re-login SuperGrok' : 'Login SuperGrok'}
          </button>
          {loginMsg && (
            <p style={{ fontSize: 11.5, margin: '8px 0 0', color: 'var(--muted)' }}>{loginMsg}</p>
          )}
          <p style={{ fontSize: 11.5, margin: '8px 0 0', color: 'var(--muted)' }}>
            Alternative: <code>npx pi</code> → <code>/login supergrok</code> →{' '}
            <code>/model supergrok/grok-4.3</code>
          </p>
        </div>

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
