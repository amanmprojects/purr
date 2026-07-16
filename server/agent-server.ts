/**
 * Pi coding-agent backend for Purr.
 * Embeds @earendil-works/pi-coding-agent with the pi-supergrok SuperGrok provider.
 * Browser VFS is mirrored into a temp workspace for Pi's real filesystem tools.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  getAgentDir,
} from '@earendil-works/pi-coding-agent';

const PORT = Number(process.env.PURR_AGENT_PORT || 8787);
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VFS_ROOT = '/home/user';
const MIRROR_ROOT = path.join(os.tmpdir(), 'purr-pi-workspace');

const PREFERRED_MODELS = [
  'grok-4.3',
  'grok-4.5',
  'grok-composer-2.5-fast',
  'grok-build-0.1',
  'grok-4.20-0309-reasoning',
  'grok-4.20-0309-non-reasoning',
];

type Json = Record<string, unknown>;

function sendJson(res: http.ServerResponse, status: number, body: Json) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(data);
}

function sendSseHeaders(res: http.ServerResponse) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  });
}

function sse(res: http.ServerResponse, event: string, data: unknown) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function vfsToRel(p: string): string {
  const normalized = p.replace(/\\/g, '/');
  if (normalized === VFS_ROOT || normalized === `${VFS_ROOT}/`) return '';
  if (normalized.startsWith(`${VFS_ROOT}/`)) return normalized.slice(VFS_ROOT.length + 1);
  if (normalized.startsWith('/')) return normalized.slice(1);
  return normalized;
}

function relToVfs(rel: string): string {
  const clean = rel.replace(/\\/g, '/').replace(/^\//, '');
  return `${VFS_ROOT}/${clean}`;
}

async function wipeDir(dir: string) {
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
}

async function materializeWorkspace(files: Record<string, string>): Promise<void> {
  await wipeDir(MIRROR_ROOT);
  for (const [vfsPath, content] of Object.entries(files)) {
    const rel = vfsToRel(vfsPath);
    if (!rel || rel.includes('..')) continue;
    const abs = path.join(MIRROR_ROOT, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
}

async function collectWorkspace(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(dir: string, relBase = '') {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        await walk(abs, rel);
      } else if (entry.isFile()) {
        try {
          out[relToVfs(rel)] = await fs.readFile(abs, 'utf8');
        } catch {
          /* skip binary/unreadable */
        }
      }
    }
  }
  await walk(MIRROR_ROOT);
  return out;
}

function diffFiles(
  before: Record<string, string>,
  after: Record<string, string>,
): { changed: Record<string, string>; deleted: string[] } {
  const changed: Record<string, string> = {};
  const deleted: string[] = [];
  for (const [p, content] of Object.entries(after)) {
    if (before[p] !== content) changed[p] = content;
  }
  for (const p of Object.keys(before)) {
    if (!(p in after)) deleted.push(p);
  }
  return { changed, deleted };
}

type RuntimeBundle = {
  modelRuntime: ModelRuntime;
  diagnostics: string[];
};

async function createRuntime(): Promise<RuntimeBundle> {
  await fs.mkdir(MIRROR_ROOT, { recursive: true });
  const modelRuntime = await ModelRuntime.create();
  const diagnostics: string[] = [];

  const settingsManager = SettingsManager.create(PROJECT_ROOT, getAgentDir());
  const resourceLoader = new DefaultResourceLoader({
    cwd: PROJECT_ROOT,
    agentDir: getAgentDir(),
    settingsManager,
    systemPromptOverride: () =>
      [
        'You are the Pi coding agent embedded in Purr, a browser IDE.',
        "Your tools operate on a mirror of the user's virtual workspace.",
        `Workspace root on disk: ${MIRROR_ROOT}`,
        'Paths the user sees start with /home/user/ — use relative paths or the mirror root.',
        'Create, edit, and explain code. Prefer TypeScript. Be concise.',
        'When done, briefly summarize what changed.',
      ].join('\n'),
  });
  await resourceLoader.reload();

  // Warm path: create a throwaway session so pi-supergrok registers the SuperGrok provider.
  try {
    const { session, modelFallbackMessage, extensionsResult } = await createAgentSession({
      cwd: MIRROR_ROOT,
      agentDir: getAgentDir(),
      modelRuntime,
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.inMemory(MIRROR_ROOT),
      tools: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'],
    });
    if (modelFallbackMessage) diagnostics.push(modelFallbackMessage);
    if (extensionsResult?.errors?.length) {
      for (const err of extensionsResult.errors) {
        diagnostics.push(`extension: ${err.path}: ${err.error}`);
      }
    }
    session.dispose();
  } catch (e) {
    diagnostics.push(`session warm-up: ${e instanceof Error ? e.message : String(e)}`);
  }

  return { modelRuntime, diagnostics };
}

let runtimePromise: Promise<RuntimeBundle> | null = null;

function getRuntime() {
  if (!runtimePromise) runtimePromise = createRuntime();
  return runtimePromise;
}

async function pickModel(
  modelRuntime: ModelRuntime,
  preferred?: string,
): Promise<{ model: Awaited<ReturnType<ModelRuntime['getAvailable']>>[number]; label: string } | null> {
  const available = await modelRuntime.getAvailable('supergrok').catch(async () => {
    return modelRuntime.getAvailable();
  });
  const list = [...available];
  if (list.length === 0) return null;

  const pref = (preferred || '').trim();
  if (pref) {
    // Accept "supergrok/id", "id", or bare provider match
    const bare = pref.includes('/') ? pref.split('/').slice(1).join('/') : pref;
    const found =
      list.find((m) => m.id === bare || `${m.provider}/${m.id}` === pref) ||
      list.find((m) => m.id.includes(bare));
    if (found) return { model: found, label: `${found.provider}/${found.id}` };
  }

  for (const id of PREFERRED_MODELS) {
    const found = list.find((m) => m.provider === 'supergrok' && m.id === id);
    if (found) return { model: found, label: `${found.provider}/${found.id}` };
  }

  const supergrok = list.find((m) => m.provider === 'supergrok');
  const chosen = supergrok || list[0];
  return { model: chosen, label: `${chosen.provider}/${chosen.id}` };
}

async function handleStatus(_req: http.IncomingMessage, res: http.ServerResponse) {
  try {
    const { modelRuntime, diagnostics } = await getRuntime();
    const providers = modelRuntime.getProviders().map((p) => ({
      id: p.id,
      name: p.name,
    }));
    const auth = await modelRuntime.checkAuth('supergrok').catch(() => undefined);
    const available = await modelRuntime.getAvailable().catch(() => []);
    const models = available
      .filter((m) => m.provider === 'supergrok' || m.provider === 'xai')
      .map((m) => ({
        id: m.id,
        provider: m.provider,
        name: m.name,
        reasoning: m.reasoning,
      }));

    sendJson(res, 200, {
      ok: true,
      engine: 'pi-coding-agent',
      package: 'pi-supergrok',
      version: '0.80.9',
      projectRoot: PROJECT_ROOT,
      mirrorRoot: MIRROR_ROOT,
      providers,
      supergrokAuth: auth
        ? { configured: true, type: auth.type, source: auth.source }
        : { configured: false },
      models,
      diagnostics,
      loginHint:
        'Run `npx pi` in this project, then `/login supergrok`, then `/model supergrok/grok-4.3`. Or POST /api/agent/login.',
    });
  } catch (e) {
    sendJson(res, 500, {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

async function handleLogin(req: http.IncomingMessage, res: http.ServerResponse) {
  sendSseHeaders(res);
  try {
    const { modelRuntime } = await getRuntime();
    sse(res, 'status', { phase: 'starting', provider: 'supergrok' });

    await modelRuntime.login('supergrok', 'oauth', {
      notify(event) {
        if (event.type === 'auth_url') {
          sse(res, 'auth_url', {
            url: event.url,
            instructions:
              event.instructions ||
              'Open this URL to authorize SuperGrok. Return here when the browser finishes.',
          });
        } else if (event.type === 'info') {
          sse(res, 'info', { message: event.message, links: event.links });
        } else if (event.type === 'progress') {
          sse(res, 'progress', { message: event.message });
        } else if (event.type === 'device_code') {
          sse(res, 'device_code', event);
        }
      },
      async prompt(prompt) {
        // Auto-empty for manual code — callback server should win for SuperGrok.
        // If user must paste a code, they can use the Pi TUI `/login supergrok`.
        if (prompt.type === 'manual_code') {
          sse(res, 'info', {
            message:
              'Waiting for browser OAuth callback. If nothing happens, run `npx pi` and `/login supergrok` instead.',
          });
          // Hang until aborted rather than sending empty code immediately
          await new Promise((resolve) => setTimeout(resolve, 180_000));
          throw new Error('Timed out waiting for OAuth. Use `npx pi` → /login supergrok');
        }
        if (prompt.type === 'select' && prompt.options[0]) {
          return prompt.options[0].id;
        }
        return '';
      },
    });

    // Refresh so models list updates after login
    runtimePromise = null;
    const next = await getRuntime();
    const picked = await pickModel(next.modelRuntime);
    sse(res, 'done', {
      ok: true,
      model: picked?.label ?? null,
      message: 'SuperGrok OAuth complete. You can use the Pi agent now.',
    });
  } catch (e) {
    sse(res, 'error', { message: e instanceof Error ? e.message : String(e) });
  } finally {
    res.end();
  }
}

async function handlePrompt(req: http.IncomingMessage, res: http.ServerResponse) {
  sendSseHeaders(res);
  let body: {
    prompt?: string;
    model?: string;
    files?: Record<string, string>;
    history?: Array<{ role: string; content: string }>;
  };

  try {
    body = JSON.parse(await readBody(req));
  } catch {
    sse(res, 'error', { message: 'Invalid JSON body' });
    res.end();
    return;
  }

  const prompt = (body.prompt || '').trim();
  if (!prompt) {
    sse(res, 'error', { message: 'Missing prompt' });
    res.end();
    return;
  }

  const files = body.files || {};
  try {
    await materializeWorkspace(files);
    const before = await collectWorkspace();

    const { modelRuntime, diagnostics } = await getRuntime();
    const picked = await pickModel(modelRuntime, body.model);
    if (!picked) {
      sse(res, 'error', {
        message:
          'No SuperGrok model available. Authenticate first: run `npx pi` then `/login supergrok`, or use Login SuperGrok in settings.',
        diagnostics,
      });
      res.end();
      return;
    }

    const auth = await modelRuntime.checkAuth('supergrok').catch(() => undefined);
    if (!auth) {
      sse(res, 'error', {
        message:
          'SuperGrok is not authenticated. Open settings → Login SuperGrok, or run `npx pi` and `/login supergrok`.',
      });
      res.end();
      return;
    }

    sse(res, 'status', {
      model: picked.label,
      files: Object.keys(before).length,
      diagnostics,
    });

    const settingsManager = SettingsManager.create(PROJECT_ROOT, getAgentDir());
    const resourceLoader = new DefaultResourceLoader({
      cwd: PROJECT_ROOT,
      agentDir: getAgentDir(),
      settingsManager,
      systemPromptOverride: () =>
        [
          'You are the Pi coding agent embedded in Purr (browser IDE).',
          'Tools edit a mirror of the virtual workspace.',
          `Disk workspace: ${MIRROR_ROOT}`,
          'User-facing paths look like /home/user/...',
          'Prefer TypeScript. Be concise. Summarize file changes at the end.',
        ].join('\n'),
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd: MIRROR_ROOT,
      agentDir: getAgentDir(),
      model: picked.model,
      modelRuntime,
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.inMemory(MIRROR_ROOT),
      tools: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'],
      thinkingLevel: 'off',
    });

    let text = '';
    const unsub = session.subscribe((event) => {
      if (event.type === 'message_update') {
        const ev = event.assistantMessageEvent;
        if (ev.type === 'text_delta') {
          text += ev.delta;
          sse(res, 'delta', { text });
        } else if (ev.type === 'thinking_delta') {
          sse(res, 'thinking', { delta: ev.delta });
        }
      } else if (event.type === 'tool_execution_start') {
        sse(res, 'tool', {
          phase: 'start',
          name: event.toolName,
          args: event.args,
        });
      } else if (event.type === 'tool_execution_end') {
        sse(res, 'tool', {
          phase: 'end',
          name: event.toolName,
          isError: event.isError,
        });
      }
    });

    // Replay short history as context (last few user/assistant turns)
    const history = (body.history || []).slice(-8);
    if (history.length > 0) {
      const contextBlock = history
        .map((m) => `${m.role.toUpperCase()}: ${m.content}`)
        .join('\n\n');
      await session.prompt(
        `Prior conversation (for context only; answer the latest user message after this):\n\n${contextBlock}\n\nLATEST USER MESSAGE:\n${prompt}`,
      );
    } else {
      await session.prompt(prompt);
    }

    unsub();
    session.dispose();

    const after = await collectWorkspace();
    const { changed, deleted } = diffFiles(before, after);
    sse(res, 'files', { changed, deleted });
    sse(res, 'done', {
      ok: true,
      text,
      model: picked.label,
      changedCount: Object.keys(changed).length,
      deletedCount: deleted.length,
    });
  } catch (e) {
    sse(res, 'error', { message: e instanceof Error ? e.message : String(e) });
  } finally {
    res.end();
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && url.pathname === '/api/agent/status') {
      await handleStatus(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/agent/login') {
      await handleLogin(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/agent/prompt') {
      await handlePrompt(req, res);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[purr-agent] Pi + SuperGrok listening on http://127.0.0.1:${PORT}`);
  console.log(`[purr-agent] project: ${PROJECT_ROOT}`);
  console.log(`[purr-agent] packages: npm:pi-supergrok (via .pi/settings.json)`);
});
