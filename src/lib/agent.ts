/**
 * Coding agent — offline tool-using agent + optional xAI (Grok) backend.
 */

import { vfs, WORKSPACE_ROOT } from './vfs';

export type AgentMessage = {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  ts: number;
};

export type AgentSettings = {
  apiKey: string;
  model: string;
  baseUrl: string;
};

const DEFAULT_SETTINGS: AgentSettings = {
  apiKey: '',
  model: 'grok-4.5',
  baseUrl: 'https://api.x.ai/v1',
};

export function loadAgentSettings(): AgentSettings {
  try {
    const raw = localStorage.getItem('purr-agent-settings');
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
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

function toAbs(path: string): string {
  if (path.startsWith('/')) return path;
  return `${WORKSPACE_ROOT}/${path}`;
}

async function workspaceSummary(): Promise<string> {
  const tree = await vfs.tree(WORKSPACE_ROOT);
  const files = await vfs.listFiles(WORKSPACE_ROOT);
  return `Workspace tree:\n${tree}\n\nFiles: ${files.slice(0, 20).join(', ')}`;
}

/** Offline agent: pattern-based tools for create/edit/explain without API. */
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
      "I'm the **Purr agent** — a coding assistant that lives entirely in your browser.\n\n" +
      'I can create files, edit code, explain your workspace, and help you run things in the **just-bash** terminal.\n\n' +
      'Try:\n- *create a file fib.ts that prints fibonacci numbers*\n- *explain greet.ts*\n- *list files*\n\n' +
      'For stronger models, add an xAI API key in **settings** (uses Grok via api.x.ai).';
  } else if (/help|what can you/.test(lower)) {
    reply =
      'I can:\n' +
      '1. **Create files** — *create utils.ts with a clamp function*\n' +
      '2. **Read / explain** — *explain index.ts*\n' +
      '3. **Edit** — *edit greet.ts and add a shout function*\n' +
      '4. **Workspace** — *list files*\n\n' +
      'With an API key I use Grok for full multi-step coding. Without one I run offline heuristics.';
  } else {
    const tree = await vfs.tree(WORKSPACE_ROOT);
    reply =
      "I'm in **offline mode** (no API key). I understood your request loosely — here's the workspace context:\n\n" +
      `\`\`\`\n${tree}\n\`\`\`\n\n` +
      'Be more specific, e.g.:\n' +
      '- `create app.ts that logs hello`\n' +
      '- `explain greet.ts`\n' +
      '- `edit index.ts and add a comment`\n\n' +
      'Or open **settings** and paste an xAI API key for full Grok agent mode.';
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

/** Live agent via xAI chat completions (OpenAI-compatible). */
export async function runGrokAgent(
  messages: AgentMessage[],
  settings: AgentSettings,
  onChunk?: (text: string) => void,
): Promise<string> {
  const system = `You are Purr Agent, a coding assistant inside a browser-based IDE called Purr (inspired by burrow.page).
You help the user write, edit, and run code in a virtual filesystem (just-bash InMemoryFs) that never leaves the browser.

${await workspaceSummary()}

When you want to create or modify a file, respond with a fenced block like:
\`\`\`file:/home/user/path/to/file.ts
...contents...
\`\`\`

You can include multiple file blocks. Also explain what you did briefly.
Keep answers concise. Prefer TypeScript. Workspace root is ${WORKSPACE_ROOT}.`;

  const body = {
    model: settings.model || 'grok-4.5',
    stream: true,
    messages: [
      { role: 'system', content: system },
      ...messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role, content: m.content })),
    ],
  };

  const res = await fetch(`${settings.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`API ${res.status}: ${errText.slice(0, 300)}`);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    const json = await res.json();
    const text = json.choices?.[0]?.message?.content ?? '';
    await applyFileBlocks(text);
    return text;
  }

  const decoder = new TextDecoder();
  let full = '';
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const data = t.slice(5).trim();
      if (data === '[DONE]') continue;
      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta?.content ?? '';
        if (delta) {
          full += delta;
          onChunk?.(full);
        }
      } catch {
        /* skip partial */
      }
    }
  }

  await applyFileBlocks(full);
  return full;
}

async function applyFileBlocks(text: string) {
  const re = /```file:([^\n]+)\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const path = m[1].trim();
    const content = m[2];
    await vfs.write(toAbs(path), content);
  }
}

export async function runAgent(
  prompt: string,
  history: AgentMessage[],
  onChunk?: (text: string) => void,
): Promise<string> {
  const settings = loadAgentSettings();
  const messages: AgentMessage[] = [
    ...history,
    { id: uid(), role: 'user', content: prompt, ts: Date.now() },
  ];

  if (settings.apiKey) {
    return runGrokAgent(messages, settings, onChunk);
  }
  return runOfflineAgent(prompt, onChunk);
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}
