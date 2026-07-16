/**
 * Purr agent client — Pi coding agent (SuperGrok) via local backend,
 * with offline heuristics when the Pi server is unavailable.
 */

import { vfs, WORKSPACE_ROOT } from './vfs';

export type AgentMessage = {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  ts: number;
};

export type AgentSettings = {
  /** Optional preferred model id, e.g. "supergrok/grok-4.3" or "grok-4.3" */
  model: string;
  /** Agent backend base URL (Vite proxies /api/agent in dev) */
  baseUrl: string;
};

const DEFAULT_SETTINGS: AgentSettings = {
  model: 'supergrok/grok-4.3',
  baseUrl: '',
};

export function loadAgentSettings(): AgentSettings {
  try {
    const raw = localStorage.getItem('purr-agent-settings');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AgentSettings> & { apiKey?: string };
      // Drop legacy apiKey field; SuperGrok uses OAuth via pi-supergrok.
      const { apiKey: _drop, ...rest } = parsed;
      return { ...DEFAULT_SETTINGS, ...rest };
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_SETTINGS };
}

export function saveAgentSettings(s: Partial<AgentSettings>) {
  const next = { ...loadAgentSettings(), ...s };
  localStorage.setItem('purr-agent-settings', JSON.stringify(next));
  return next;
}

function agentUrl(path: string): string {
  const settings = loadAgentSettings();
  const base = (settings.baseUrl || '').replace(/\/$/, '');
  return `${base}${path}`;
}

export type AgentStatus = {
  ok: boolean;
  engine?: string;
  package?: string;
  supergrokAuth?: { configured: boolean; type?: string; source?: string };
  models?: Array<{ id: string; provider: string; name: string; reasoning?: boolean }>;
  diagnostics?: string[];
  loginHint?: string;
  error?: string;
};

export async function fetchAgentStatus(): Promise<AgentStatus> {
  try {
    const res = await fetch(agentUrl('/api/agent/status'));
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return (await res.json()) as AgentStatus;
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

function toAbs(path: string): string {
  if (path.startsWith('/')) return path;
  return `${WORKSPACE_ROOT}/${path}`;
}

/** Offline agent: pattern-based tools for create/edit/explain without Pi. */
export async function runOfflineAgent(
  prompt: string,
  onChunk?: (text: string) => void,
): Promise<string> {
  const lower = prompt.toLowerCase();
  let reply = '';

  const writeMatch =
    prompt.match(/(?:create|write|make|add)\s+(?:a\s+)?(?:file\s+)?[`']?([^\s`']+\.\w+)[`']?/i) ||
    prompt.match(/(?:create|write)\s+[`']?([^\s`']+\.\w+)[`']?\s+with/i);

  const readMatch = prompt.match(
    /(?:read|show|open|explain|what(?:'s| is) in)\s+[`']?([^\s`']+\.\w+)[`']?/i,
  );

  const editMatch = prompt.match(/(?:edit|update|change|fix)\s+[`']?([^\s`']+\.\w+)[`']?/i);

  if (/list|tree|files|workspace/.test(lower) && !writeMatch && !readMatch) {
    const tree = await vfs.tree(WORKSPACE_ROOT);
    const files = await vfs.listFiles(WORKSPACE_ROOT);
    reply = `Here's your workspace:\n\n\`\`\`\n${tree}\n\`\`\`\n\n${files.length} files. Ask me to create, edit, or explain any of them.`;
  } else if (writeMatch) {
    const path = toAbs(writeMatch[1]);
    const body = synthesizeFile(path, prompt);
    await vfs.write(path, body);
    reply = `Created \`${path}\`:\n\n\`\`\`${extLang(path)}\n${body}\n\`\`\`\n\nOpen it with \`edit ${path.replace(WORKSPACE_ROOT + '/', '')}\` or run it if it's a script.`;
  } else if (readMatch || editMatch) {
    const raw = (readMatch || editMatch)![1];
    const path = toAbs(raw);
    const content = await vfs.read(path);
    if (content === null) {
      const tree = await vfs.tree(WORKSPACE_ROOT);
      reply = `I couldn't find \`${raw}\`. Current files:\n\`\`\`\n${tree}\n\`\`\``;
    } else if (editMatch && /add|insert|append|change|replace|rename|fix/.test(lower)) {
      const updated = applySimpleEdit(content, prompt, path);
      await vfs.write(path, updated);
      reply = `Updated \`${path}\`:\n\n\`\`\`${extLang(path)}\n${updated}\n\`\`\``;
    } else {
      reply = `Contents of \`${path}\`:\n\n\`\`\`${extLang(path)}\n${content}\n\`\`\`\n\n${explainBrief(path, content)}`;
    }
  } else if (/hello|hi\b|hey|who are you/.test(lower)) {
    reply =
      "I'm **Pi** (via SuperGrok) when the local agent server is running, or an offline helper otherwise.\n\n" +
      'Start with `npm run dev` so the Pi backend boots. Then authenticate SuperGrok once:\n' +
      '- Settings → **Login SuperGrok**, or\n' +
      '- Terminal: `npx pi` → `/login supergrok` → `/model supergrok/grok-4.3`\n\n' +
      'Offline I can still create/edit simple files in the browser VFS.';
  } else if (/help|what can you/.test(lower)) {
    reply =
      '**Pi coding agent** (SuperGrok):\n' +
      '1. Multi-step coding with real tools (read/edit/write/bash)\n' +
      '2. Powered by [pi-supergrok](https://pi.dev/packages/pi-supergrok)\n\n' +
      '**Offline fallback** (no server):\n' +
      '- create / explain / list files with simple heuristics';
  } else {
    const tree = await vfs.tree(WORKSPACE_ROOT);
    reply =
      "I'm in **offline mode** (Pi agent server unreachable). Workspace:\n\n" +
      `\`\`\`\n${tree}\n\`\`\`\n\n` +
      'Start the full stack with `npm run dev`, then log in to SuperGrok.\n' +
      'Or be specific offline: `create app.ts that logs hello`, `explain greet.ts`.';
  }

  if (onChunk) {
    const words = reply.split(/(?=\s)/);
    let acc = '';
    for (const w of words) {
      acc += w;
      onChunk(acc);
      await sleep(8);
    }
  }
  return reply;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function extLang(path: string): string {
  if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'typescript';
  if (path.endsWith('.js') || path.endsWith('.jsx')) return 'javascript';
  if (path.endsWith('.json')) return 'json';
  if (path.endsWith('.html')) return 'html';
  if (path.endsWith('.css')) return 'css';
  if (path.endsWith('.md')) return 'markdown';
  return '';
}

function synthesizeFile(path: string, prompt: string): string {
  const name = path.split('/').pop() ?? 'file';
  if (path.endsWith('.html')) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${name}</title>
  <style>
    body { font-family: system-ui; background: #0c0c0e; color: #f5f0e8;
           display: grid; place-items: center; min-height: 100vh; }
  </style>
</head>
<body>
  <h1>Created by Purr agent</h1>
  <p>${escapeHtml(prompt.slice(0, 120))}</p>
</body>
</html>
`;
  }
  if (path.endsWith('.json')) {
    return '{\n  "name": "purr-generated",\n  "version": "0.0.1"\n}\n';
  }
  if (path.endsWith('.md')) {
    return `# ${name.replace(/\.md$/, '')}\n\nGenerated by Purr agent.\n\n> ${prompt.slice(0, 200)}\n`;
  }
  if (path.endsWith('.css')) {
    return `/* ${name} — generated by Purr */\n:root {\n  --bg: #0c0c0e;\n  --fg: #f5f0e8;\n  --accent: #f0a050;\n}\n\nbody {\n  background: var(--bg);\n  color: var(--fg);\n  font-family: system-ui, sans-serif;\n}\n`;
  }

  const isTs = path.endsWith('.ts') || path.endsWith('.tsx');
  if (/fibonacci|fib\b/i.test(prompt)) {
    return `${isTs ? '/** Fibonacci demo */\n' : ''}function fib(n${isTs ? ': number' : ''})${isTs ? ': number' : ''} {
  if (n <= 1) return n;
  return fib(n - 1) + fib(n - 2);
}

for (let i = 0; i < 10; i++) {
  console.log(i, fib(i));
}
`;
  }
  if (/counter/i.test(prompt)) {
    return `export class Counter {
  private value = 0;
  inc() { return ++this.value; }
  dec() { return --this.value; }
  get() { return this.value; }
}

const c = new Counter();
console.log(c.inc(), c.inc(), c.get());
`;
  }
  if (/clamp/i.test(prompt)) {
    return `/** Clamp a number between min and max. */
export function clamp(n${isTs ? ': number' : ''}, min${isTs ? ': number' : ''}, max${isTs ? ': number' : ''})${isTs ? ': number' : ''} {
  return Math.min(max, Math.max(min, n));
}

console.log(clamp(15, 0, 10)); // 10
console.log(clamp(-5, 0, 10)); // 0
`;
  }

  return `// ${name} — generated by Purr agent
// prompt: ${prompt.replace(/\n/g, ' ').slice(0, 100)}

export function main() {
  console.log("Hello from ${name}");
}

main();
`;
}

function applySimpleEdit(content: string, prompt: string, path: string): string {
  if (/shout|uppercase|yell/i.test(prompt) && path.includes('greet')) {
    if (!content.includes('shout')) {
      return (
        content.trimEnd() +
        `\n\nexport function shout(name: string): string {\n  return greet(name).toUpperCase();\n}\n`
      );
    }
  }
  if (/comment|header/i.test(prompt)) {
    return `// Edited by Purr agent\n` + content;
  }
  if (/append|add line|log/i.test(prompt)) {
    return content.trimEnd() + `\nconsole.log("edited by purr agent");\n`;
  }
  return content.trimEnd() + `\n// TODO: ${prompt.slice(0, 80)}\n`;
}

function explainBrief(path: string, content: string): string {
  const lines = content.split('\n').length;
  const exports = (content.match(/export\s+(function|class|const|async)/g) || []).length;
  return `_${path}_ — ${lines} lines, ${exports} export(s).`;
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function applyVfsChanges(changed: Record<string, string>, deleted: string[]) {
  for (const [p, content] of Object.entries(changed || {})) {
    await vfs.write(toAbs(p), content);
  }
  for (const p of deleted || []) {
    try {
      await vfs.rm(toAbs(p), true);
    } catch {
      /* ignore missing */
    }
  }
}

type SseHandler = {
  onDelta?: (text: string) => void;
  onTool?: (info: { phase: string; name: string; isError?: boolean }) => void;
  onStatus?: (info: Record<string, unknown>) => void;
  onAuthUrl?: (url: string, instructions?: string) => void;
  onError?: (message: string) => void;
  onDone?: (payload: Record<string, unknown>) => void;
  onFiles?: (changed: Record<string, string>, deleted: string[]) => void;
};

async function consumeSse(res: Response, handlers: SseHandler): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('No response body');
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop() ?? '';

    for (const line of parts) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        if (!raw) continue;
        let data: Record<string, unknown> = {};
        try {
          data = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (eventName === 'delta' && typeof data.text === 'string') {
          handlers.onDelta?.(data.text);
        } else if (eventName === 'tool') {
          handlers.onTool?.(data as { phase: string; name: string; isError?: boolean });
        } else if (eventName === 'status') {
          handlers.onStatus?.(data);
        } else if (eventName === 'auth_url' && typeof data.url === 'string') {
          handlers.onAuthUrl?.(data.url, typeof data.instructions === 'string' ? data.instructions : undefined);
        } else if (eventName === 'files') {
          handlers.onFiles?.(
            (data.changed as Record<string, string>) || {},
            (data.deleted as string[]) || [],
          );
        } else if (eventName === 'error') {
          handlers.onError?.(String(data.message || 'Unknown error'));
        } else if (eventName === 'done') {
          handlers.onDone?.(data);
        } else if (eventName === 'info' && typeof data.message === 'string') {
          handlers.onStatus?.({ info: data.message });
        }
        eventName = 'message';
      } else if (line.trim() === '') {
        eventName = 'message';
      }
    }
  }
}

/** Stream SuperGrok OAuth login via the Pi agent server. */
export async function loginSuperGrok(
  onEvent?: (kind: string, payload: Record<string, unknown>) => void,
): Promise<void> {
  const res = await fetch(agentUrl('/api/agent/login'), { method: 'POST' });
  if (!res.ok) throw new Error(`Login failed: HTTP ${res.status}`);

  await consumeSse(res, {
    onAuthUrl: (url, instructions) => {
      onEvent?.('auth_url', { url, instructions });
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    onStatus: (info) => onEvent?.('status', info),
    onError: (message) => {
      throw new Error(message);
    },
    onDone: (payload) => onEvent?.('done', payload),
  });
}

/** Live agent via Pi coding agent + SuperGrok (local backend). */
export async function runPiAgent(
  prompt: string,
  history: AgentMessage[],
  onChunk?: (text: string) => void,
): Promise<string> {
  const settings = loadAgentSettings();
  const files = await vfs.dumpFiles();

  const res = await fetch(agentUrl('/api/agent/prompt'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      model: settings.model,
      files,
      history: history
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ role: m.role, content: m.content })),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Pi agent HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  let finalText = '';
  let lastError: string | null = null;
  const toolLines: string[] = [];

  await consumeSse(res, {
    onDelta: (text) => {
      finalText = text;
      const prefix = toolLines.length
        ? toolLines.slice(-6).join('\n') + '\n\n'
        : '';
      onChunk?.(prefix + text);
    },
    onTool: (info) => {
      if (info.phase === 'start') {
        toolLines.push(`▸ \`${info.name}\``);
      } else if (info.phase === 'end') {
        toolLines.push(info.isError ? `✗ \`${info.name}\` failed` : `✓ \`${info.name}\``);
      }
      const prefix = toolLines.slice(-8).join('\n') + (finalText ? '\n\n' + finalText : '');
      onChunk?.(prefix);
    },
    onFiles: async (changed, deleted) => {
      await applyVfsChanges(changed, deleted);
    },
    onError: (message) => {
      lastError = message;
    },
    onDone: (payload) => {
      if (typeof payload.text === 'string' && payload.text) {
        finalText = payload.text;
      }
    },
  });

  if (lastError && !finalText) {
    throw new Error(lastError);
  }
  if (lastError && finalText) {
    return `${finalText}\n\n_(warning: ${lastError})_`;
  }
  return finalText || '_Pi finished with no text output._';
}

export async function runAgent(
  prompt: string,
  history: AgentMessage[],
  onChunk?: (text: string) => void,
  mode: 'pi' | 'offline' = 'pi',
): Promise<string> {
  if (mode === 'offline') {
    return runOfflineAgent(prompt, onChunk);
  }

  try {
    return await runPiAgent(prompt, history, onChunk);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Fall back to offline with a clear notice if the Pi backend is down.
    if (/Failed to fetch|NetworkError|ECONNREFUSED|HTTP 5/i.test(msg)) {
      const notice =
        `_(Pi agent server unavailable — ${msg}. Falling back to offline mode.)_\n\n`;
      let offline = '';
      const result = await runOfflineAgent(prompt, (partial) => {
        offline = partial;
        onChunk?.(notice + partial);
      });
      return notice + (offline || result);
    }
    throw e;
  }
}
