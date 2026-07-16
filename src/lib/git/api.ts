/**
 * isomorphic-git API over the shared VFS — expanded surface for a real-ish CLI.
 */
import './polyfill';

import * as git from 'isomorphic-git';
import http from 'isomorphic-git/http/web';
import { vfs, WORKSPACE_ROOT } from '../vfs';
import { GitFsAdapter } from './fs-adapter';

export type GitAuthor = {
  name: string;
  email: string;
  timestamp?: number;
  timezoneOffset?: number;
};

export type GitLogEntry = {
  oid: string;
  message: string;
  parent: string[];
  author: {
    name: string;
    email: string;
    timestamp: number;
    timezoneOffset: number;
  };
};

/** [filepath, HEAD, WORKDIR, STAGE] */
export type GitStatusRow = [string, 0 | 1, 0 | 1 | 2, 0 | 1 | 2 | 3];

const DEFAULT_AUTHOR: GitAuthor = { name: 'purr', email: 'purr@localhost' };

let adapter: GitFsAdapter | null = null;
const caches = new Map<string, object>();
let author: GitAuthor = { ...DEFAULT_AUTHOR };

export function getGitFs(): GitFsAdapter {
  if (!adapter) adapter = new GitFsAdapter(vfs.store);
  return adapter;
}

function cacheFor(dir: string): object {
  let c = caches.get(dir);
  if (!c) {
    c = {};
    caches.set(dir, c);
  }
  return c;
}

/** Drop object cache after ref/HEAD moves so subsequent reads stay correct. */
function bustCache(dir: string): void {
  caches.delete(dir);
}

function fs() {
  return getGitFs() as unknown as Parameters<typeof git.statusMatrix>[0]['fs'];
}

function notify(): void {
  vfs.notify();
}

export function getCorsProxy(): string | undefined {
  if (typeof globalThis === 'undefined') return undefined;
  return (globalThis as { __purrGitProxy?: string }).__purrGitProxy;
}

function authorFields(who: GitAuthor = author) {
  return {
    name: who.name,
    email: who.email,
    timestamp: who.timestamp,
    timezoneOffset: who.timezoneOffset,
  };
}

async function resolveOid(ref: string, dir: string): Promise<string> {
  try {
    return await git.expandOid({ fs: fs(), dir, oid: ref, cache: cacheFor(dir) });
  } catch {
    return await git.resolveRef({ fs: fs(), dir, ref });
  }
}

export const gitApi = {
  // ── setup ──────────────────────────────────────────────────────
  async init(dir = WORKSPACE_ROOT): Promise<void> {
    await git.init({ fs: fs(), dir, defaultBranch: 'main' });
    notify();
  },

  async clone(options: {
    url: string;
    dir: string;
    depth?: number;
    corsProxy?: string;
    singleBranch?: boolean;
    onMessage?: (msg: string) => void;
  }): Promise<void> {
    const dir = options.dir;
    const cloneCache = {};
    try {
      await git.clone({
        fs: fs(),
        http,
        dir,
        cache: cloneCache,
        url: options.url,
        corsProxy: options.corsProxy ?? getCorsProxy(),
        singleBranch: options.singleBranch ?? true,
        depth: options.depth ?? 1,
        noTags: false,
        onMessage: options.onMessage,
      });
    } finally {
      caches.delete(dir);
      notify();
    }
  },

  // ── status / stage / commit ────────────────────────────────────
  async statusMatrix(dir = WORKSPACE_ROOT): Promise<GitStatusRow[]> {
    const rows = await git.statusMatrix({ fs: fs(), dir, cache: cacheFor(dir) });
    return rows as GitStatusRow[];
  },

  async stage(filepath: string | string[], dir = WORKSPACE_ROOT): Promise<void> {
    await git.add({ fs: fs(), dir, filepath, cache: cacheFor(dir) });
    notify();
  },

  async stageAll(dir = WORKSPACE_ROOT): Promise<void> {
    const rows = await gitApi.statusMatrix(dir);
    const cache = cacheFor(dir);
    const toAdd: string[] = [];
    for (const [filepath, head, workdir, stage] of rows) {
      if (head === 1 && workdir === 1 && stage === 1) continue;
      if (workdir === 0) {
        await git.remove({ fs: fs(), dir, filepath, cache });
      } else {
        toAdd.push(filepath);
      }
    }
    if (toAdd.length > 0) {
      await git.add({ fs: fs(), dir, filepath: toAdd, cache });
    }
    notify();
  },

  async unstage(filepath: string | string[], dir = WORKSPACE_ROOT): Promise<void> {
    const paths = Array.isArray(filepath) ? filepath : [filepath];
    for (const p of paths) {
      await git.resetIndex({ fs: fs(), dir, filepath: p, cache: cacheFor(dir) });
    }
    notify();
  },

  async commit(
    message: string,
    options: { amend?: boolean; author?: GitAuthor } = {},
    dir = WORKSPACE_ROOT,
  ): Promise<string> {
    const who = options.author ?? author;
    const oid = await git.commit({
      fs: fs(),
      dir,
      cache: cacheFor(dir),
      message,
      amend: options.amend,
      author: authorFields(who),
      committer: authorFields(who),
    });
    notify();
    return oid;
  },

  async log(options: { depth?: number; dir?: string; ref?: string } = {}): Promise<GitLogEntry[]> {
    const dir = options.dir ?? WORKSPACE_ROOT;
    const entries = await git.log({
      fs: fs(),
      dir,
      depth: options.depth,
      ref: options.ref,
      cache: cacheFor(dir),
    });
    return entries.map((entry) => ({
      oid: entry.oid,
      message: entry.commit.message,
      parent: entry.commit.parent,
      author: {
        name: entry.commit.author.name,
        email: entry.commit.author.email,
        timestamp: entry.commit.author.timestamp,
        timezoneOffset: entry.commit.author.timezoneOffset,
      },
    }));
  },

  // ── branches ───────────────────────────────────────────────────
  async currentBranch(dir = WORKSPACE_ROOT): Promise<string | undefined> {
    const branch = await git.currentBranch({ fs: fs(), dir });
    return branch ?? undefined;
  },

  async listBranches(dir = WORKSPACE_ROOT, remote?: string): Promise<string[]> {
    return git.listBranches({ fs: fs(), dir, remote });
  },

  async createBranch(ref: string, options: { checkout?: boolean; force?: boolean } = {}, dir = WORKSPACE_ROOT) {
    await git.branch({
      fs: fs(),
      dir,
      ref,
      checkout: options.checkout ?? false,
      force: options.force,
    });
    bustCache(dir);
    notify();
  },

  async deleteBranch(ref: string, dir = WORKSPACE_ROOT) {
    await git.deleteBranch({ fs: fs(), dir, ref });
    bustCache(dir);
    notify();
  },

  async renameBranch(oldref: string, ref: string, dir = WORKSPACE_ROOT) {
    await git.renameBranch({ fs: fs(), dir, oldref, ref });
    bustCache(dir);
    notify();
  },

  async checkout(options: {
    ref?: string;
    filepaths?: string[];
    force?: boolean;
    dir?: string;
  }): Promise<void> {
    const dir = options.dir ?? WORKSPACE_ROOT;
    await git.checkout({
      fs: fs(),
      dir,
      ref: options.ref,
      filepaths: options.filepaths,
      force: options.force ?? false,
      cache: cacheFor(dir),
    });
    bustCache(dir);
    notify();
  },

  async discard(filepaths: string[], dir = WORKSPACE_ROOT): Promise<void> {
    await git.checkout({ fs: fs(), dir, filepaths, force: true, cache: cacheFor(dir) });
    notify();
  },

  // ── merge / cherry-pick ────────────────────────────────────────
  async merge(theirs: string, dir = WORKSPACE_ROOT): Promise<{ oid?: string; alreadyMerged?: boolean }> {
    const result = await git.merge({
      fs: fs(),
      dir,
      theirs,
      author: authorFields(),
      committer: authorFields(),
      cache: cacheFor(dir),
    });
    bustCache(dir);
    notify();
    return result as { oid?: string; alreadyMerged?: boolean };
  },

  async cherryPick(oid: string, dir = WORKSPACE_ROOT): Promise<void> {
    await git.cherryPick({
      fs: fs(),
      dir,
      oid,
      committer: authorFields(),
      cache: cacheFor(dir),
    });
    bustCache(dir);
    notify();
  },

  async abortMerge(dir = WORKSPACE_ROOT): Promise<void> {
    await git.abortMerge({ fs: fs(), dir, cache: cacheFor(dir) });
    bustCache(dir);
    notify();
  },

  // ── reset ──────────────────────────────────────────────────────
  /**
   * Soft / mixed / hard reset to a ref or OID.
   * soft  — move branch tip only  
   * mixed — move tip + unstage (default)  
   * hard  — move tip + reset working tree
   */
  async reset(
    target: string,
    mode: 'soft' | 'mixed' | 'hard' = 'mixed',
    dir = WORKSPACE_ROOT,
  ): Promise<string> {
    const oid = await resolveOid(target, dir);
    const branch = await git.currentBranch({ fs: fs(), dir });

    if (branch) {
      await git.writeRef({
        fs: fs(),
        dir,
        ref: `refs/heads/${branch}`,
        value: oid,
        force: true,
      });
    } else {
      // detached HEAD
      await git.writeRef({
        fs: fs(),
        dir,
        ref: 'HEAD',
        value: oid,
        force: true,
      });
    }

    bustCache(dir);

    if (mode === 'soft') {
      notify();
      return oid;
    }

    // mixed: unstage everything to match HEAD
    const files = await git.listFiles({ fs: fs(), dir, cache: cacheFor(dir) });
    for (const filepath of files) {
      try {
        await git.resetIndex({ fs: fs(), dir, filepath, ref: 'HEAD', cache: cacheFor(dir) });
      } catch {
        /* ignore missing */
      }
    }

    if (mode === 'hard') {
      // force working tree to HEAD
      await git.checkout({
        fs: fs(),
        dir,
        force: true,
        cache: cacheFor(dir),
      });
    }

    bustCache(dir);
    notify();
    return oid;
  },

  // ── remotes / network ──────────────────────────────────────────
  async listRemotes(dir = WORKSPACE_ROOT): Promise<Array<{ remote: string; url: string }>> {
    return git.listRemotes({ fs: fs(), dir });
  },

  async addRemote(remote: string, url: string, dir = WORKSPACE_ROOT): Promise<void> {
    await git.addRemote({ fs: fs(), dir, remote, url });
    notify();
  },

  async deleteRemote(remote: string, dir = WORKSPACE_ROOT): Promise<void> {
    await git.deleteRemote({ fs: fs(), dir, remote });
    notify();
  },

  async fetch(options: {
    remote?: string;
    ref?: string;
    depth?: number;
    dir?: string;
    corsProxy?: string;
  } = {}): Promise<void> {
    const dir = options.dir ?? WORKSPACE_ROOT;
    await git.fetch({
      fs: fs(),
      http,
      dir,
      remote: options.remote ?? 'origin',
      ref: options.ref,
      depth: options.depth,
      corsProxy: options.corsProxy ?? getCorsProxy(),
      singleBranch: false,
      tags: true,
      cache: cacheFor(dir),
    });
    bustCache(dir);
    notify();
  },

  async pull(options: {
    remote?: string;
    remoteRef?: string;
    dir?: string;
    corsProxy?: string;
  } = {}): Promise<void> {
    const dir = options.dir ?? WORKSPACE_ROOT;
    await git.pull({
      fs: fs(),
      http,
      dir,
      remote: options.remote ?? 'origin',
      remoteRef: options.remoteRef,
      corsProxy: options.corsProxy ?? getCorsProxy(),
      singleBranch: true,
      author: authorFields(),
      committer: authorFields(),
      cache: cacheFor(dir),
    });
    bustCache(dir);
    notify();
  },

  async push(options: {
    remote?: string;
    ref?: string;
    remoteRef?: string;
    force?: boolean;
    dir?: string;
    corsProxy?: string;
  } = {}): Promise<void> {
    const dir = options.dir ?? WORKSPACE_ROOT;
    await git.push({
      fs: fs(),
      http,
      dir,
      remote: options.remote ?? 'origin',
      ref: options.ref,
      remoteRef: options.remoteRef,
      force: options.force,
      corsProxy: options.corsProxy ?? getCorsProxy(),
      cache: cacheFor(dir),
    });
    notify();
  },

  // ── tags ───────────────────────────────────────────────────────
  async listTags(dir = WORKSPACE_ROOT): Promise<string[]> {
    return git.listTags({ fs: fs(), dir });
  },

  async createTag(ref: string, options: { object?: string; force?: boolean } = {}, dir = WORKSPACE_ROOT) {
    await git.tag({
      fs: fs(),
      dir,
      ref,
      object: options.object,
      force: options.force,
    });
    notify();
  },

  async deleteTag(ref: string, dir = WORKSPACE_ROOT) {
    await git.deleteTag({ fs: fs(), dir, ref });
    notify();
  },

  // ── stash ──────────────────────────────────────────────────────
  async stash(
    op: 'push' | 'pop' | 'apply' | 'drop' | 'list' | 'clear',
    options: { message?: string; refIdx?: number } = {},
    dir = WORKSPACE_ROOT,
  ): Promise<string | void> {
    const result = await git.stash({
      fs: fs(),
      dir,
      op,
      message: options.message,
      refIdx: options.refIdx,
    });
    bustCache(dir);
    notify();
    return result as string | void;
  },

  // ── config ─────────────────────────────────────────────────────
  async getConfig(path: string, dir = WORKSPACE_ROOT): Promise<string | number | boolean | undefined> {
    return git.getConfig({ fs: fs(), dir, path });
  },

  async setConfig(path: string, value: string | number | boolean | undefined, dir = WORKSPACE_ROOT) {
    await git.setConfig({ fs: fs(), dir, path, value });
    // Keep in-memory author in sync for common keys
    if (path === 'user.name' && typeof value === 'string') {
      author = { ...author, name: value };
    }
    if (path === 'user.email' && typeof value === 'string') {
      author = { ...author, email: value };
    }
    notify();
  },

  // ── blobs / misc ───────────────────────────────────────────────
  async headContent(filepath: string, dir = WORKSPACE_ROOT): Promise<Uint8Array | null> {
    try {
      const oid = await git.resolveRef({ fs: fs(), dir, ref: 'HEAD' });
      const { blob } = await git.readBlob({
        fs: fs(),
        dir,
        oid,
        filepath,
        cache: cacheFor(dir),
      });
      return blob;
    } catch (error) {
      if (error instanceof git.Errors.NotFoundError) return null;
      const msg = error instanceof Error ? error.message : String(error);
      if (/Could not find|does not exist|ENOENT|NotFound/i.test(msg)) return null;
      throw error;
    }
  },

  async resolveRef(ref: string, dir = WORKSPACE_ROOT): Promise<string> {
    return resolveOid(ref, dir);
  },

  async listFiles(dir = WORKSPACE_ROOT, ref?: string): Promise<string[]> {
    return git.listFiles({ fs: fs(), dir, ref, cache: cacheFor(dir) });
  },

  setAuthor(next: GitAuthor): void {
    author = { ...next };
  },

  getAuthor(): GitAuthor {
    return { ...author };
  },
};
