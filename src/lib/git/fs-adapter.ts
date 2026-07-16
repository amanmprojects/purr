/**
 * Promise-style fs for isomorphic-git over just-bash InMemoryFs.
 * Modeled after Burrow's GitFsAdapter (isomorphic-git 1.x requirements).
 */

import type { InMemoryFs } from 'just-bash/browser';

export type GitFsErrorCode = 'ENOENT' | 'EEXIST' | 'ENOTDIR' | 'ENOTEMPTY' | 'EINVAL' | 'EISDIR';

export interface GitFsError extends Error {
  code: GitFsErrorCode;
}

export function gitFsError(code: GitFsErrorCode, message: string): GitFsError {
  const error = new Error(message) as GitFsError;
  error.code = code;
  return error;
}

function isGitFsCode(code: unknown): code is GitFsErrorCode {
  return (
    typeof code === 'string' &&
    ['ENOENT', 'EEXIST', 'ENOTDIR', 'ENOTEMPTY', 'EINVAL', 'EISDIR'].includes(code)
  );
}

function coerce(error: unknown, fallback: GitFsErrorCode = 'EINVAL'): GitFsError {
  if (error instanceof Error) {
    if (isGitFsCode((error as Partial<GitFsError>).code)) return error as GitFsError;
    const prefix = /^(E[A-Z]+):/.exec(error.message)?.[1];
    if (isGitFsCode(prefix)) return gitFsError(prefix, error.message);
    // just-bash / generic messages
    const msg = error.message.toLowerCase();
    if (msg.includes('no such file') || msg.includes('not found') || msg.includes('enoent')) {
      return gitFsError('ENOENT', error.message);
    }
    if (msg.includes('already exists') || msg.includes('eexist')) {
      return gitFsError('EEXIST', error.message);
    }
    if (msg.includes('not a directory') || msg.includes('enotdir')) {
      return gitFsError('ENOTDIR', error.message);
    }
    if (msg.includes('not empty') || msg.includes('enotempty')) {
      return gitFsError('ENOTEMPTY', error.message);
    }
    if (msg.includes('is a directory') || msg.includes('eisdir')) {
      return gitFsError('EISDIR', error.message);
    }
    return gitFsError(fallback, error.message);
  }
  return gitFsError(fallback, String(error));
}

type ReadOpts = 'utf8' | { encoding?: string } | undefined;
type WriteOpts = { mode?: number; encoding?: string } | string | undefined;

function wantsUtf8(options: ReadOpts | WriteOpts): boolean {
  if (options === 'utf8') return true;
  return typeof options === 'object' && options !== null && (options as { encoding?: string }).encoding === 'utf8';
}

function dirname(path: string): string {
  const n = path.replace(/\/+$/, '') || '/';
  if (n === '/') return '/';
  const i = n.lastIndexOf('/');
  return i <= 0 ? '/' : n.slice(0, i);
}

export interface GitFsStats {
  isFile: () => boolean;
  isDirectory: () => boolean;
  isSymbolicLink: () => boolean;
  mode: number;
  size: number;
  ino: number;
  uid: number;
  gid: number;
  dev: number;
  mtimeMs: number;
  ctimeMs: number;
}

/**
 * Flat promise fs object — pass directly as `fs` to isomorphic-git (not `{ promises }`).
 */
export class GitFsAdapter {
  readonly #store: InMemoryFs;
  readonly #inodes = new Map<string, number>();
  #nextIno = 1;

  constructor(store: InMemoryFs) {
    this.#store = store;
  }

  #normalize(path: string): string {
    return this.#store.resolvePath('/', path);
  }

  #ino(path: string): number {
    const key = this.#normalize(path);
    let ino = this.#inodes.get(key);
    if (ino === undefined) {
      ino = this.#nextIno++;
      this.#inodes.set(key, ino);
    }
    return ino;
  }

  async #lexists(path: string): Promise<boolean> {
    try {
      await this.#store.lstat(path);
      return true;
    } catch {
      return false;
    }
  }

  #toStats(path: string, stat: {
    isFile: boolean;
    isDirectory: boolean;
    isSymbolicLink: boolean;
    mode: number;
    size: number;
    mtime: Date;
  }): GitFsStats {
    const mode = stat.isDirectory
      ? 0o40755
      : stat.isSymbolicLink
        ? 0o120000
        : (stat.mode & 0o111) !== 0
          ? 0o100755
          : 0o100644;
    const mtimeMs = stat.mtime instanceof Date ? stat.mtime.getTime() : Number(stat.mtime) || 0;
    return {
      isFile: () => stat.isFile,
      isDirectory: () => stat.isDirectory,
      isSymbolicLink: () => stat.isSymbolicLink,
      mode,
      size: stat.size,
      ino: this.#ino(path),
      uid: 1,
      gid: 1,
      dev: 1,
      mtimeMs,
      ctimeMs: mtimeMs,
    };
  }

  // isomorphic-git probes with zero-arg readFile — must return a rejected thenable, not throw sync
  async readFile(path?: string, options?: ReadOpts): Promise<Uint8Array | string> {
    if (typeof path !== 'string') throw gitFsError('EINVAL', 'readFile: path must be a string');
    try {
      if (wantsUtf8(options)) {
        return await this.#store.readFile(path, 'utf8');
      }
      // Prefer raw bytes when available
      if (typeof this.#store.readFileBuffer === 'function') {
        return await this.#store.readFileBuffer(path);
      }
      const text = await this.#store.readFile(path, 'utf8');
      return new TextEncoder().encode(text);
    } catch (error) {
      throw coerce(error, 'ENOENT');
    }
  }

  async writeFile(path: string, data: Uint8Array | string, options?: WriteOpts): Promise<void> {
    try {
      const parent = dirname(this.#normalize(path));
      if (parent !== '/' && !(await this.#lexists(parent))) {
        // isomorphic-git creates parents itself usually; create if missing for robustness
        await this.#store.mkdir(parent, { recursive: true });
      }
      await this.#store.writeFile(path, data);
      const mode = typeof options === 'object' && options !== null ? options.mode : undefined;
      if (mode !== undefined && (mode & 0o111) !== 0 && typeof this.#store.chmod === 'function') {
        await this.#store.chmod(path, 0o755);
      }
    } catch (error) {
      throw coerce(error);
    }
  }

  /** Non-recursive by default (isomorphic-git contract). */
  async mkdir(path: string, _options?: { recursive?: boolean }): Promise<void> {
    // Support recursive when asked (node compat); iso-git usually uses non-recursive
    const recursive = _options?.recursive === true;
    if (recursive) {
      try {
        await this.#store.mkdir(path, { recursive: true });
        return;
      } catch (error) {
        throw coerce(error);
      }
    }
    if (await this.#lexists(path)) {
      throw gitFsError('EEXIST', `EEXIST: file already exists, mkdir '${path}'`);
    }
    const parent = dirname(this.#normalize(path));
    if (parent !== path && !(await this.#lexists(parent))) {
      throw gitFsError('ENOENT', `ENOENT: no such file or directory, mkdir '${path}'`);
    }
    try {
      await this.#store.mkdir(path);
    } catch (error) {
      throw coerce(error);
    }
  }

  async rmdir(path: string): Promise<void> {
    let stat;
    try {
      stat = await this.#store.lstat(path);
    } catch (error) {
      throw coerce(error, 'ENOENT');
    }
    if (!stat.isDirectory) {
      throw gitFsError('ENOTDIR', `ENOTDIR: not a directory, rmdir '${path}'`);
    }
    try {
      await this.#store.rm(path);
    } catch (error) {
      throw coerce(error);
    }
  }

  async unlink(path: string): Promise<void> {
    let stat;
    try {
      stat = await this.#store.lstat(path);
    } catch (error) {
      throw coerce(error, 'ENOENT');
    }
    if (stat.isDirectory) {
      throw gitFsError('EISDIR', `EISDIR: illegal operation on a directory, unlink '${path}'`);
    }
    try {
      await this.#store.rm(path);
    } catch (error) {
      throw coerce(error);
    }
  }

  async readdir(path: string): Promise<string[]> {
    try {
      const st = await this.#store.stat(path);
      if (!st.isDirectory) {
        throw gitFsError('ENOTDIR', `ENOTDIR: not a directory, scandir '${path}'`);
      }
      const names = await this.#store.readdir(path);
      return names.filter((n) => n !== '.' && n !== '..');
    } catch (error) {
      throw coerce(error);
    }
  }

  async stat(path: string): Promise<GitFsStats> {
    try {
      return this.#toStats(path, await this.#store.stat(path));
    } catch (error) {
      throw coerce(error, 'ENOENT');
    }
  }

  async lstat(path: string): Promise<GitFsStats> {
    try {
      return this.#toStats(path, await this.#store.lstat(path));
    } catch (error) {
      throw coerce(error, 'ENOENT');
    }
  }

  async readlink(path: string): Promise<string> {
    try {
      return await this.#store.readlink(path);
    } catch (error) {
      throw coerce(error);
    }
  }

  async symlink(target: string, path: string): Promise<void> {
    try {
      await this.#store.symlink(target, path);
    } catch (error) {
      throw coerce(error);
    }
  }

  async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    try {
      await this.#store.rm(path, { recursive: options?.recursive, force: options?.force });
    } catch (error) {
      const coerced = coerce(error);
      if (options?.force && coerced.code === 'ENOENT') return;
      throw coerced;
    }
  }
}
