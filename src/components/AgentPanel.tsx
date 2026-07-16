import { useState, useRef, useEffect, type KeyboardEvent } from 'react';
import { marked } from 'marked';
import { runAgent, loadAgentSettings, fetchAgentStatus, type AgentStatus } from '../lib/agent';
import { useWorkspace } from '../store/workspace';

const MODELS = [
  {
    id: 'pi',
    name: 'Pi · SuperGrok',
    meta: 'pi-coding-agent + pi-supergrok OAuth',
    tag: 'default',
  },
  {
    id: 'offline',
    name: 'Offline',
    meta: 'Built-in heuristics · no network',
    tag: 'local',
  },
];

export function AgentPanel() {
  const agentOpen = useWorkspace((s) => s.agentOpen);
  const setAgentOpen = useWorkspace((s) => s.setAgentOpen);
  const messages = useWorkspace((s) => s.agentMessages);
  const pushAgentMessage = useWorkspace((s) => s.pushAgentMessage);
  const updateLastAssistant = useWorkspace((s) => s.updateLastAssistant);
  const agentBusy = useWorkspace((s) => s.agentBusy);
  const setAgentBusy = useWorkspace((s) => s.setAgentBusy);
  const setSettingsOpen = useWorkspace((s) => s.setSettingsOpen);
  const refreshFiles = useWorkspace((s) => s.refreshFiles);

  const [input, setInput] = useState('');
  const [model, setModel] = useState<'pi' | 'offline'>('pi');
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, agentBusy]);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      const s = await fetchAgentStatus();
      if (!cancelled) setStatus(s);
    };
    void poll();
    const id = window.setInterval(poll, 12_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  if (!agentOpen) return null;

  const authOk = !!status?.ok && !!status.supergrokAuth?.configured;
  const badge =
    model === 'offline' ? 'offline' : authOk ? 'supergrok' : status?.ok ? 'pi' : 'offline';

  const send = async () => {
    const text = input.trim();
    if (!text || agentBusy) return;
    setInput('');
    pushAgentMessage({ id: uid(), role: 'user', content: text, ts: Date.now() });
    pushAgentMessage({ id: uid(), role: 'assistant', content: '…', ts: Date.now() });
    setAgentBusy(true);
    try {
      const reply = await runAgent(text, messages, (partial) => {
        updateLastAssistant(partial);
      }, model);
      updateLastAssistant(reply);
      refreshFiles();
    } catch (e) {
      updateLastAssistant(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAgentBusy(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <aside className="agent-panel">
      <div className="agent-header">
        <h2>
          <span className={`status-dot ${agentBusy ? 'busy' : ''}`} />
          agent
          <span className="agent-badge">{badge}</span>
        </h2>
        <div style={{ display: 'flex', gap: 4 }}>
          <button type="button" className="btn-icon" title="Settings" onClick={() => setSettingsOpen(true)}>
            ⚙
          </button>
          <button type="button" className="btn-icon" title="Close" onClick={() => setAgentOpen(false)}>
            ×
          </button>
        </div>
      </div>

      <div className="agent-models">
        {MODELS.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`model-card ${model === m.id ? 'selected' : ''}`}
            onClick={() => {
              setModel(m.id as 'pi' | 'offline');
              if (m.id === 'pi' && status && !status.supergrokAuth?.configured) {
                setSettingsOpen(true);
              }
            }}
          >
            <div className="name">
              {m.name}
              <span className="tag">{m.tag}</span>
            </div>
            <div className="meta">{m.meta}</div>
          </button>
        ))}
      </div>

      {model === 'pi' && (
        <div
          style={{
            padding: '6px 12px',
            fontSize: 11,
            color: 'var(--muted)',
            borderBottom: '1px solid var(--border)',
            lineHeight: 1.4,
          }}
        >
          {!status?.ok && (
            <span>
              Pi server offline — run <code>npm run dev</code>. Using fallback when needed.
            </span>
          )}
          {status?.ok && !authOk && (
            <span>
              SuperGrok not logged in — open settings to authenticate (
              <a
                href="https://pi.dev/packages/pi-supergrok"
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--accent)' }}
              >
                pi-supergrok
              </a>
              ).
            </span>
          )}
          {status?.ok && authOk && (
            <span>
              Pi · SuperGrok ready
              {loadAgentSettings().model ? ` · ${loadAgentSettings().model}` : ''}
              {status.models?.length ? ` · ${status.models.length} models` : ''}
            </span>
          )}
        </div>
      )}

      <div className="agent-messages" ref={listRef}>
        {messages.map((msg) => (
          <div key={msg.id} className={`msg ${msg.role}`}>
            {msg.role === 'assistant' && <div className="msg-label">pi</div>}
            <div
              dangerouslySetInnerHTML={{
                __html: marked.parse(msg.content, { async: false }) as string,
              }}
            />
          </div>
        ))}
      </div>

      <div className="agent-input-row">
        <textarea
          className="agent-input"
          placeholder="Ask Pi to create or edit files…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
          rows={1}
          disabled={agentBusy}
        />
        <button type="button" className="btn-send" onClick={() => void send()} disabled={agentBusy || !input.trim()}>
          ↑
        </button>
      </div>
    </aside>
  );
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}
