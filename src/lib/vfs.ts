/**
 * Shared virtual filesystem — just-bash InMemoryFs as the source of truth
 * (same spine as burrow.page). IndexedDB snapshots keep the workspace across reloads.
 */

import { InMemoryFs } from 'just-bash/browser';
import { get, set } from 'idb-keyval';
import { DEMO_FILES } from './demoWorkspace';

export const WORKSPACE_ROOT = '/home/user';
const SNAPSHOT_KEY = 'purr-vfs-v2';

export type FsListener = () => void;

class PurrVfs {
  readonly store = new InMemoryFs();
  private listeners = new Set<FsListener>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private ready = false;

  async init(): Promise<void> {
    if (this.ready) return;
    this.store.mkdirSync(WORKSPACE_ROOT, { recursive: true });

    try {
      const snap = await get<Record<string, string>>(SNAPSHOT_KEY);
      if (snap && Object.keys(snap).length > 0) {
        for (const [path, content] of Object.entries(snap)) {
          const parent = path.slice(0, path.lastIndexOf('/')) || '/';
          if (parent !== '/') {
            try {
              this.store.mkdirSync(parent, { recursive: true });
            } catch {
              /* exists */
            }
          }
          this.store.writeFileSync(path, content);
        }
      } else {
        this.seedDemo(false);
      }
    } catch {
      this.seedDemo(false);
    }

    this.ready = true;
    this.notify();
  }

  /** Seed demo project under WORKSPACE_ROOT. */
  seedDemo(emit = true): void {
    for (const [rel, content] of Object.entries(DEMO_FILES)) {
      const path = `${WORKSPACE_ROOT}/${rel.replace(/^\//, '')}`;
      const parent = path.slice(0, path.lastIndexOf('/'));
      try {
        this.store.mkdirSync(parent, { recursive: true });
      } catch {
        /* exists */
      }
      this.store.writeFileSync(path, content);
    }
    if (emit) {
      this.schedulePersist();
      this.notify();
    }
  }

  async resetDemo(): Promise<void> {
    // Remove everything under workspace root
    try {
      const names = await this.store.readdir(WORKSPACE_ROOT);
      for (const name of names) {
        await this.store.rm(`${WORKSPACE_ROOT}/${name}`, { recursive: true, force: true });
      }
    } catch {
      /* empty */
    }
    this.seedDemo(true);
    await this.persistNow();
  }

  subscribe(fn: FsListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(): void {
    this.schedulePersist();
    for (const l of this.listeners) l();
  }

  private schedulePersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      void this.persistNow();
    }, 350);
  }

  async persistNow(): Promise<void> {
    const snap: Record<string, string> = {};
    for (const path of this.store.getAllPaths()) {
      try {
        const st = await this.store.stat(path);
        if (st.isFile) {
          snap[path] = await this.store.readFile(path);
        }
      } catch {
        /* skip */
      }
    }
    await set(SNAPSHOT_KEY, snap);
  }

  // ── helpers used by UI ──────────────────────────────────────────

  resolve(path: string, cwd = WORKSPACE_ROOT): string {
    return this.store.resolvePath(cwd, path);
  }

  async exists(path: string): Promise<boolean> {
    return this.store.exists(path);
  }

  async isFile(path: string): Promise<boolean> {
    try {
      const st = await this.store.stat(path);
      return st.isFile;
    } catch {
      return false;
    }
  }

  async isDir(path: string): Promise<boolean> {
    try {
      const st = await this.store.stat(path);
      return st.isDirectory;
    } catch {
      return false;
    }
  }

  async read(path: string): Promise<string | null> {
    try {
      if (!(await this.isFile(path))) return null;
      return await this.store.readFile(path);
    } catch {
      return null;
    }
  }

  async write(path: string, content: string): Promise<void> {
    const parent = path.slice(0, path.lastIndexOf('/'));
    if (parent && parent !== '/') {
      try {
        await this.store.mkdir(parent, { recursive: true });
      } catch {
        /* exists */
      }
    }
    await this.store.writeFile(path, content);
    this.notify();
  }

  writeFileSync(path: string, content: string): void {
    const parent = path.slice(0, path.lastIndexOf('/'));
    if (parent && parent !== '/') {
      try {
        this.store.mkdirSync(parent, { recursive: true });
      } catch {
        /* exists */
      }
    }
    this.store.writeFileSync(path, content);
    this.notify();
  }

  async mkdir(path: string): Promise<void> {
    await this.store.mkdir(path, { recursive: true });
    this.notify();
  }

  async rm(path: string, recursive = false): Promise<void> {
    await this.store.rm(path, { recursive, force: true });
    this.notify();
  }

  async rename(from: string, to: string): Promise<void> {
    await this.store.mv(from, to);
    this.notify();
  }

  async readdir(path: string): Promise<Array<{ name: string; type: 'file' | 'dir' }>> {
    try {
      const entries = await this.store.readdirWithFileTypes(path);
      return entries
        .filter((e) => e.name !== '.' && e.name !== '..')
        .map((e) => ({
          name: e.name,
          type: e.isDirectory ? ('dir' as const) : ('file' as const),
        }))
        .sort((a, b) => {
          if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
    } catch {
      return [];
    }
  }

  /** Paths under workspace (may include directory markers depending on store). */
  allFiles(): string[] {
    return this.store
      .getAllPaths()
      .filter((p) => p.startsWith(WORKSPACE_ROOT + '/') || p === WORKSPACE_ROOT)
      .sort();
  }

  /** File paths only (isFile). Async. */
  async listFiles(root = WORKSPACE_ROOT): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string) => {
      let names: string[];
      try {
        names = await this.store.readdir(dir);
      } catch {
        return;
      }
      for (const name of names) {
        if (name === '.' || name === '..') continue;
        const full = dir === '/' ? `/${name}` : `${dir}/${name}`;
        try {
          const st = await this.store.stat(full);
          if (st.isDirectory) await walk(full);
          else if (st.isFile) out.push(full);
        } catch {
          /* skip */
        }
      }
    };
    await walk(root);
    return out.sort();
  }

  async tree(path = WORKSPACE_ROOT): Promise<string> {
    const lines: string[] = [];
    const walk = async (dir: string, indent: string) => {
      const entries = await this.readdir(dir);
      for (const e of entries) {
        const full = `${dir}/${e.name}`;
        if (e.type === 'dir') {
          lines.push(`${indent}${e.name}/`);
          await walk(full, indent + '  ');
        } else {
          lines.push(`${indent}${e.name}`);
        }
      }
    };
    await walk(path, '');
    return lines.join('\n') || '(empty)';
  }

  /** Snapshot file contents for runner / agent. */
  async dumpFiles(): Promise<Record<string, string>> {
    const files = await this.listFiles();
    const out: Record<string, string> = {};
    for (const p of files) {
      out[p] = await this.store.readFile(p);
    }
    return out;
  }
}

export const vfs = new PurrVfs();
