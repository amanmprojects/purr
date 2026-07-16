/**
 * In-browser TypeScript/JavaScript runner powered by bun.wasm.
 *
 * Pipeline (Burrow-style):
 *   1. Transpile each module with Bun's real Rust transpiler (WASM)
 *   2. Build a module graph with blob: URLs + rewritten imports
 *   3. Execute the entry on the host JS engine (dynamic import)
 */

import { buildGraph, ready, revokeGraph } from './toolchain';
import { vfs, WORKSPACE_ROOT } from './vfs';

export { ready as ensureBunWasm } from './toolchain';

export interface RunResult {
  ok: boolean;
  logs: string[];
  error?: string;
  code?: string;
}

function extOf(path: string): string {
  const i = path.lastIndexOf('.');
  return i >= 0 ? path.slice(i) : '';
}

export async function runFile(entryPath: string): Promise<RunResult> {
  const logs: string[] = [];
  let abs = entryPath;
  if (!entryPath.startsWith('/')) {
    abs = vfs.store.resolvePath(WORKSPACE_ROOT, entryPath);
  }

  try {
    const st = await vfs.store.stat(abs);
    if (!st.isFile) {
      return { ok: false, logs, error: `Not a file: ${entryPath}` };
    }
  } catch {
    return { ok: false, logs, error: `File not found: ${entryPath}` };
  }

  const ext = extOf(abs);
  if (ext === '.html') {
    const content = await vfs.store.readFile(abs);
    return { ok: true, logs: [`[preview] Open ${abs} in the preview tab`], code: content };
  }

  if (ext === '.md' || ext === '.json' || ext === '.css' || ext === '.svg') {
    return {
      ok: false,
      logs,
      error: `Cannot execute ${ext} files. Open them in the editor or preview.`,
    };
  }

  try {
    await ready();
  } catch (e) {
    return { ok: false, logs, error: `Failed to load bun.wasm: ${e}` };
  }

  let graph: Awaited<ReturnType<typeof buildGraph>>;
  try {
    graph = await buildGraph(abs);
  } catch (e) {
    return { ok: false, logs, error: String(e) };
  }

  if (!graph.ok) {
    const msg = graph.errors.map((e) => `${e.path}: ${e.message}`).join('\n');
    return { ok: false, logs, error: msg };
  }

  const built = graph;

  // Grab entry module source for optional inspection in the UI
  const entryMod = built.modules.find((m) => m.path === built.entryPath);
  let entryCode: string | undefined;
  try {
    if (entryMod) {
      const res = await fetch(entryMod.blobUrl);
      entryCode = await res.text();
    }
  } catch {
    /* optional */
  }

  try {
    const captured = await executeModule(built.entryBlobUrl, logs);
    return { ok: captured.ok, logs, error: captured.error, code: entryCode };
  } finally {
    // Delay revoke so the module graph can finish evaluating
    queueMicrotask(() => revokeGraph(built));
  }
}

/**
 * Execute the entry module on the host browser JS engine (V8 / SpiderMonkey / JSC).
 * Graph modules are already blob: URLs with rewritten imports — import the entry.
 */
async function executeModule(
  entryBlobUrl: string,
  logs: string[],
): Promise<{ ok: boolean; error?: string }> {
  const original = {
    log: console.log.bind(console),
    error: console.error.bind(console),
    warn: console.warn.bind(console),
    info: console.info.bind(console),
  };

  const format = (...args: unknown[]) =>
    args
      .map((a) => {
        if (typeof a === 'string') return a;
        if (a instanceof Error) return a.stack || a.message;
        try {
          return JSON.stringify(a, null, 2);
        } catch {
          return String(a);
        }
      })
      .join(' ');

  const capture =
    (level: string) =>
    (...args: unknown[]) => {
      const line = format(...args);
      logs.push(level === 'log' ? line : `[${level}] ${line}`);
      original[level as keyof typeof original](...args);
    };

  console.log = capture('log');
  console.error = capture('error');
  console.warn = capture('warn');
  console.info = capture('info');

  // Cache-bust so re-runs aren't sticky in the module graph (entry may share
  // the same blob URL only for this session; query keeps import() fresh).
  const url = entryBlobUrl + `#purr-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  try {
    await import(/* @vite-ignore */ url);
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.stack || e.message : String(e);
    logs.push(msg);
    return { ok: false, error: msg };
  } finally {
    console.log = original.log;
    console.error = original.error;
    console.warn = original.warn;
    console.info = original.info;
  }
}
