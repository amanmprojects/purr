import { useState, useRef, useEffect, type KeyboardEvent } from 'react';
import { marked } from 'marked';
import { runAgent, loadAgentSettings } from '../lib/agent';
import { useWorkspace } from '../store/workspace';

const MODELS = [
  {
    id: 'offline',
    name: 'Offline agent',
    meta: 'Built-in · free · works offline',
    tag: 'default',
  },
  {
    id: 'grok',
    name: 'Grok (xAI)',
    meta: 'Requires API key · streaming · file tools',
    tag: 'cloud',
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
  const [model, setModel] = useState(() => (loadAgentSettings().apiKey ? 'grok' : 'offline'));
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, agentBusy]);

  if (!agentOpen) return null;

  const send = async () => {
    const text = input.trim();
    if (!text || agentBusy) return;
    setInput('');
    pushAgentMessage({ id: uid(), role: 'user', content: text, ts: Date.now() });
    pushAgentMessage({ id: uid(), role: 'assistant', content: '…', ts: Date.now() });
    setAgentBusy(true);
    try {
      // If user selected grok but no key, offline will still run (runAgent checks key)
      const reply = await runAgent(text, messages, (partial) => {
        updateLastAssistant(partial);
      });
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
          <span className="agent-badge">{model === 'grok' ? 'grok' : 'offline'}</span>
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
              setModel(m.id);
              if (m.id === 'grok' && !loadAgentSettings().apiKey) {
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

      <div className="agent-messages" ref={listRef}>
        {messages.map((msg) => (
          <div key={msg.id} className={`msg ${msg.role}`}>
            {msg.role === 'assistant' && <div className="msg-label">purr</div>}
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
          placeholder="Ask the agent to create or edit files…"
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
