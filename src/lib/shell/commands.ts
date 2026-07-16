/**
 * Custom shell commands registered into just-bash (Burrow-style defineCommand).
 */

import { defineCommand, type CustomCommand } from 'just-bash/browser';
import { vfs, WORKSPACE_ROOT } from '../vfs';
import { runFile } from '../runner';
import { createGitCommand } from '../git';

export type ShellUiHooks = {
  openFile: (path: string) => void;
  setPreview: (path: string | null, html?: string) => void;
  onRunStart?: () => void;
  onRunEnd?: () => void;
  refreshFiles?: () => void;
  /** Sync editor buffers → VFS before run */
  flushOpenFiles?: () => Promise<void>;
};

let hooks: ShellUiHooks = {
  openFile: () => {},
  setPreview: () => {},
};

export function setShellHooks(h: ShellUiHooks): void {
  hooks = h;
}

function resolveInCtx(cwd: string, path: string): string {
  return vfs.store.resolvePath(cwd, path);
}

export function createCustomCommands(): CustomCommand[] {
  const edit = defineCommand('edit', async (args, ctx) => {
    const targets = args.filter((a) => !a.startsWith('-'));
    if (!targets.length) {
      return { stdout: '', stderr: 'edit: usage: edit <file>\n', exitCode: 1 };
    }
    for (const t of targets) {
      const path = resolveInCtx(ctx.cwd, t);
      if (!(await vfs.store.exists(path))) {
        await vfs.write(path, '');
      }
      hooks.openFile(path);
    }
    hooks.refreshFiles?.();
    return { stdout: '', stderr: '', exitCode: 0 };
  });

  const open = defineCommand('open', async (args, ctx) => {
    return edit.execute(args, ctx);
  });

  const preview = defineCommand('preview', async (args, ctx) => {
    if (!args[0]) {
      return { stdout: '', stderr: 'preview: usage: preview <file.html>\n', exitCode: 1 };
    }
    const path = resolveInCtx(ctx.cwd, args[0]);
    try {
      const content = await vfs.store.readFile(path);
      hooks.setPreview(path, content);
      return { stdout: `previewing ${path}\n`, stderr: '', exitCode: 0 };
    } catch {
      return { stdout: '', stderr: `preview: ${args[0]}: No such file\n`, exitCode: 1 };
    }
  });

  type CmdResult = { stdout: string; stderr: string; exitCode: number };
  type BunCtx = { cwd: string; exec?: (command: string, options: { cwd: string }) => Promise<CmdResult> };

  const SOURCE_EXTS = new Set([
    '.ts',
    '.tsx',
    '.js',
    '.jsx',
    '.mjs',
    '.cjs',
    '.mts',
    '.cts',
    '.html',
  ]);

  /** Absolute / relative path, or a name with a source extension (real Bun rules). */
  function isSourceFileArg(arg: string): boolean {
    if (arg.startsWith('/') || arg.startsWith('./') || arg.startsWith('../')) return true;
    if (arg.includes('/')) return true;
    const dot = arg.lastIndexOf('.');
    if (dot <= 0) return false;
    return SOURCE_EXTS.has(arg.slice(dot).toLowerCase());
  }

  async function readPackageScripts(cwd: string): Promise<Record<string, string>> {
    // Walk up from cwd like a real project root search (stop at WORKSPACE_ROOT).
    let dir = cwd.startsWith(WORKSPACE_ROOT) ? cwd : WORKSPACE_ROOT;
    for (;;) {
      const pkgPath = `${dir}/package.json`;
      try {
        if (await vfs.store.exists(pkgPath)) {
          const json = JSON.parse(await vfs.store.readFile(pkgPath)) as {
            scripts?: Record<string, string>;
          };
          return json.scripts ?? {};
        }
      } catch {
        /* try parent */
      }
      if (dir === WORKSPACE_ROOT || dir === '/') break;
      const parent = dir.slice(0, dir.lastIndexOf('/')) || '/';
      if (parent === dir) break;
      dir = parent;
    }
    return {};
  }

  /** Run a source file through bun.wasm. */
  async function runSourceFile(file: string, ctx: BunCtx): Promise<CmdResult> {
    const path = resolveInCtx(ctx.cwd, file);
    hooks.onRunStart?.();
    try {
      await hooks.flushOpenFiles?.();
      const result = await runFile(path);
      const lines = [...result.logs];
      if (!result.ok) {
        hooks.onRunEnd?.();
        return {
          stdout: lines.length ? lines.join('\n') + '\n' : '',
          stderr: (result.error ?? 'run failed') + '\n',
          exitCode: 1,
        };
      }
      if (path.endsWith('.html')) {
        const html = await vfs.read(path);
        if (html) hooks.setPreview(path, html);
      }
      hooks.onRunEnd?.();
      hooks.refreshFiles?.();
      const body = lines.length ? lines.join('\n') + '\n' : '';
      return { stdout: body + '✓ done\n', stderr: '', exitCode: 0 };
    } catch (e) {
      hooks.onRunEnd?.();
      return { stdout: '', stderr: String(e) + '\n', exitCode: 1 };
    }
  }

  /**
   * Execute a package.json script body via the shell interpreter
   * (so `bun index.ts`, pipes, etc. work).
   */
  async function runPackageScript(
    name: string,
    body: string,
    ctx: BunCtx,
  ): Promise<CmdResult> {
    if (!ctx.exec) {
      return {
        stdout: '',
        stderr: `bun run ${name}: shell exec unavailable to run script body\n`,
        exitCode: 1,
      };
    }
    // Real bun prints the script name dimly; keep it light.
    const r = await ctx.exec(body, { cwd: ctx.cwd });
    return {
      stdout: `$ ${body}\n${r.stdout ?? ''}`,
      stderr: r.stderr ?? '',
      exitCode: r.exitCode ?? 0,
    };
  }

  /**
   * `bun run <target>` resolution (matches Bun):
   *   1. package.json scripts
   *   2. source files
   */
  async function bunRun(target: string, ctx: BunCtx): Promise<CmdResult> {
    const scripts = await readPackageScripts(ctx.cwd);
    if (Object.prototype.hasOwnProperty.call(scripts, target)) {
      return runPackageScript(target, scripts[target]!, ctx);
    }
    // Absolute / ./ paths, or anything that exists as a file (with probing).
    if (isSourceFileArg(target)) {
      return runSourceFile(target, ctx);
    }
    // Bare name: try as file (index.ts style only if it exists).
    const path = resolveInCtx(ctx.cwd, target);
    try {
      const st = await vfs.store.stat(path);
      if (st.isFile) return runSourceFile(target, ctx);
    } catch {
      /* not a file */
    }
    const names = Object.keys(scripts);
    const hint =
      names.length > 0
        ? `Available scripts: ${names.join(', ')}\n`
        : 'No package.json scripts found.\n';
    return {
      stdout: '',
      stderr: `error: Script not found "${target}"\n${hint}`,
      exitCode: 1,
    };
  }

  const bun = defineCommand('bun', async (args, ctx) => {
    const bunCtx: BunCtx = {
      cwd: ctx.cwd,
      exec: ctx.exec
        ? (command, options) => ctx.exec!(command, options)
        : undefined,
    };

    const sub = args[0];
    if (!sub || sub === '--help' || sub === '-h') {
      return {
        stdout:
          'Bun-compatible runner in this tab (bun.wasm + host JS)\n\n' +
          '  bun <file>           Run a TypeScript/JavaScript file\n' +
          '  bun run <script>     Run a package.json script\n' +
          '  bun run <file>       Run a file (if no script matches)\n' +
          '  bun add <pkg>        Register a package (esm.sh at runtime)\n' +
          '  bun install <pkg>    Same as bun add\n',
        stderr: '',
        exitCode: 0,
      };
    }

    // ── package manager ──────────────────────────────────────────
    if (sub === 'add' || sub === 'install' || sub === 'i') {
      const pkg = args[1];
      if (!pkg) {
        return {
          stdout: '',
          stderr: 'usage: bun add <package>\n',
          exitCode: 1,
        };
      }
      const pkgPath = `${WORKSPACE_ROOT}/package.json`;
      try {
        if (await vfs.store.exists(pkgPath)) {
          const raw = await vfs.store.readFile(pkgPath);
          const json = JSON.parse(raw) as { dependencies?: Record<string, string> };
          json.dependencies = json.dependencies ?? {};
          json.dependencies[pkg] = '*';
          await vfs.write(pkgPath, JSON.stringify(json, null, 2) + '\n');
        }
      } catch {
        /* ignore */
      }
      const metaPath = `${WORKSPACE_ROOT}/.purr-packages.json`;
      let packages: Record<string, string> = {};
      try {
        if (await vfs.store.exists(metaPath)) {
          packages = JSON.parse(await vfs.store.readFile(metaPath));
        }
      } catch {
        /* ignore */
      }
      packages[pkg] = 'latest';
      await vfs.write(metaPath, JSON.stringify(packages, null, 2) + '\n');
      hooks.refreshFiles?.();
      return {
        stdout: `+ ${pkg}  (resolved via esm.sh at runtime)\n`,
        stderr: '',
        exitCode: 0,
      };
    }

    // ── bun run <script|file> ────────────────────────────────────
    if (sub === 'run' || sub === 'r') {
      const target = args[1];
      if (!target) {
        return {
          stdout: '',
          stderr: 'usage: bun run <script|file>\n',
          exitCode: 1,
        };
      }
      return bunRun(target, bunCtx);
    }

    // ── bun <file> — primary way to run source ───────────────────
    if (!sub.startsWith('-') && isSourceFileArg(sub)) {
      return runSourceFile(sub, bunCtx);
    }

    // ── bun <script> — lifecycle-style (e.g. bun start) ──────────
    if (!sub.startsWith('-')) {
      const scripts = await readPackageScripts(ctx.cwd);
      if (Object.prototype.hasOwnProperty.call(scripts, sub)) {
        return runPackageScript(sub, scripts[sub]!, bunCtx);
      }
    }

    return {
      stdout: '',
      stderr: `bun: unknown command '${sub}'\nTry 'bun --help'\n`,
      exitCode: 1,
    };
  });

  const node = defineCommand('node', async (args, ctx) => {
    if (!args[0]) {
      return { stdout: '', stderr: 'usage: node <file>\n', exitCode: 1 };
    }
    // node always runs a file, never package.json scripts
    return bun.execute([args[0]], ctx);
  });

  const workspace = defineCommand('workspace', async (args) => {
    if (args[0] === 'info') {
      const files = await vfs.listFiles();
      return {
        stdout:
          `files: ${files.length}\n` +
          `root:  ${WORKSPACE_ROOT}\n` +
          `shell: just-bash (browser)\n` +
          `runtime: bun.wasm (transpile) + host JS\n` +
          `git:   isomorphic-git\n` +
          `storage: IndexedDB (persists across reloads)\n`,
        stderr: '',
        exitCode: 0,
      };
    }
    if (args[0] === 'reset') {
      await vfs.resetDemo();
      hooks.refreshFiles?.();
      return { stdout: 'workspace reset to demo files\n', stderr: '', exitCode: 0 };
    }
    return {
      stdout: '',
      stderr: 'usage: workspace info | workspace reset\n',
      exitCode: 1,
    };
  });

  const git = createGitCommand();

  return [edit, open, preview, bun, node, workspace, git];
}
