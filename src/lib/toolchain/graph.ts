/**
 * Module graph builder: transpile each VFS module with bun.wasm, extract
 * import specifiers, resolve (VFS / esm.sh), mint blob: module URLs bottom-up.
 *
 * Adapted from Burrow's toolchain (MIT) — simplified for Purr (no CJS facade,
 * no node:* builtins, no Bun.serve yet).
 */

import { vfs, WORKSPACE_ROOT } from '../vfs';
import { dirname, joinPath, loaderForPath, normalizePath } from './paths';
import { findSpecifiers, rewriteSpecifiers } from './specifiers';
import { transpileSource, type TranspileResult } from './wasm';

const PROBE_SUFFIXES = [
  '',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
];

export interface BuildError {
  path: string;
  message: string;
}

export interface BuiltModule {
  path: string;
  blobUrl: string;
  deps: Record<string, string>;
}

export type BuildGraphResult =
  | { ok: true; entryBlobUrl: string; modules: BuiltModule[]; entryPath: string }
  | { ok: false; errors: BuildError[] };

interface Ctx {
  done: Map<string, string | null>;
  visiting: Set<string>;
  errors: BuildError[];
  built: BuiltModule[];
  blobUrls: string[];
  pkgCache: Map<string, Record<string, string> | null>;
  purrPackages: Record<string, string> | null;
}

function mintBlobUrl(code: string): string {
  return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function isVfsFile(path: string): Promise<boolean> {
  try {
    return (await vfs.store.stat(path)).isFile;
  } catch {
    return false;
  }
}

/** Probe x, x.ts, x.tsx, x.js, x.jsx, x/index.* */
export async function probeFile(base: string): Promise<string | null> {
  for (const suffix of PROBE_SUFFIXES) {
    const candidate = base + suffix;
    if (await isVfsFile(candidate)) return candidate;
  }
  return null;
}

function parseBare(spec: string): { pkg: string; subpath: string } | null {
  const parts = spec.split('/');
  if (spec.startsWith('@')) {
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    return {
      pkg: `${parts[0]}/${parts[1]}`,
      subpath: parts.length > 2 ? `/${parts.slice(2).join('/')}` : '',
    };
  }
  if (!parts[0]) return null;
  return {
    pkg: parts[0],
    subpath: parts.length > 1 ? `/${parts.slice(1).join('/')}` : '',
  };
}

/**
 * Walk up from importer dir; first package.json that names the package wins.
 * Falls back to .purr-packages.json meta.
 */
async function nearestVersion(pkg: string, fromDir: string, ctx: Ctx): Promise<string | null> {
  let dir = fromDir;
  for (;;) {
    const pkgPath = dir === '/' ? '/package.json' : `${dir}/package.json`;
    let deps = ctx.pkgCache.get(pkgPath);
    if (deps === undefined) {
      try {
        const parsed = JSON.parse(await vfs.store.readFile(pkgPath)) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        deps = { ...(parsed.devDependencies ?? {}), ...(parsed.dependencies ?? {}) };
      } catch {
        deps = null;
      }
      ctx.pkgCache.set(pkgPath, deps);
    }
    const version = deps?.[pkg];
    if (typeof version === 'string' && version.length > 0 && version !== '*') {
      return version;
    }
    if (typeof version === 'string' && version === '*') {
      // Prefer purr meta version if any
      break;
    }
    if (dir === '/') break;
    dir = dirname(dir);
  }

  if (ctx.purrPackages === null) {
    try {
      const meta = `${WORKSPACE_ROOT}/.purr-packages.json`;
      if (await isVfsFile(meta)) {
        ctx.purrPackages = JSON.parse(await vfs.store.readFile(meta)) as Record<
          string,
          string
        >;
      } else {
        ctx.purrPackages = {};
      }
    } catch {
      ctx.purrPackages = {};
    }
  }
  const packages = ctx.purrPackages ?? {};
  const ver = packages[pkg];
  return typeof ver === 'string' && ver.length > 0 ? ver : null;
}

type Resolved =
  | { kind: 'vfs'; path: string }
  | { kind: 'external'; url: string; rewrite: boolean }
  | { kind: 'fail'; message: string };

async function resolveSpecifier(spec: string, importer: string, ctx: Ctx): Promise<Resolved> {
  if (/^(https?:|blob:|data:)/.test(spec)) {
    return { kind: 'external', url: spec, rewrite: false };
  }

  if (spec.startsWith('node:') || spec.startsWith('bun:')) {
    return {
      kind: 'fail',
      message: `Node/Bun builtins are not available in the browser sandbox ("${spec}")`,
    };
  }

  if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
    const base = spec.startsWith('/') ? normalizePath(spec) : joinPath(dirname(importer), spec);
    const found = await probeFile(base);
    if (found === null) {
      return {
        kind: 'fail',
        message: `file not found (tried ${base}, +.ts/.tsx/.js/.jsx, +/index.*)`,
      };
    }
    return { kind: 'vfs', path: found };
  }

  // Bare specifier → esm.sh (CDN packages)
  const parsed = parseBare(spec);
  if (parsed === null) return { kind: 'fail', message: 'invalid module specifier' };
  const version = await nearestVersion(parsed.pkg, dirname(importer), ctx);
  const url = `https://esm.sh/${parsed.pkg}${version ? `@${encodeURIComponent(version)}` : ''}${parsed.subpath}`;
  return { kind: 'external', url, rewrite: true };
}

async function buildModule(path: string, ctx: Ctx): Promise<string | null> {
  const memo = ctx.done.get(path);
  if (memo !== undefined) return memo;
  if (ctx.visiting.has(path)) {
    ctx.errors.push({
      path,
      message: `import cycles are unsupported: ${[...ctx.visiting, path].join(' -> ')}`,
    });
    return null;
  }
  ctx.visiting.add(path);
  try {
    const blobUrl = await buildModuleInner(path, ctx);
    ctx.done.set(path, blobUrl);
    return blobUrl;
  } finally {
    ctx.visiting.delete(path);
  }
}

async function buildModuleInner(path: string, ctx: Ctx): Promise<string | null> {
  let source: string;
  try {
    source = await vfs.store.readFile(path);
  } catch (error) {
    ctx.errors.push({ path, message: `cannot read file: ${errorMessage(error)}` });
    return null;
  }

  if (path.toLowerCase().endsWith('.json')) {
    try {
      JSON.parse(source);
    } catch (error) {
      ctx.errors.push({ path, message: `invalid JSON: ${errorMessage(error)}` });
      return null;
    }
    const blobUrl = mintTracked(`export default JSON.parse(${JSON.stringify(source)});\n`, ctx);
    ctx.built.push({ path, blobUrl, deps: {} });
    return blobUrl;
  }

  if (path.toLowerCase().endsWith('.css')) {
    // Inject CSS into document when imported
    const blobUrl = mintTracked(
      `const s = document.createElement("style"); s.textContent = ${JSON.stringify(source)}; document.head.appendChild(s); export default s;\n`,
      ctx,
    );
    ctx.built.push({ path, blobUrl, deps: {} });
    return blobUrl;
  }

  const transpiled: TranspileResult = await transpileSource(source, loaderForPath(path));
  if (!transpiled.ok) {
    ctx.errors.push({ path, message: transpiled.error });
    return null;
  }

  const occurrences = findSpecifiers(transpiled.code);
  const deps: Record<string, string> = {};
  const mapping = new Map<string, string>();
  let failed = false;

  for (const spec of new Set(occurrences.map((o) => o.spec))) {
    const resolved = await resolveSpecifier(spec, path, ctx);
    switch (resolved.kind) {
      case 'fail':
        ctx.errors.push({ path, message: `cannot resolve "${spec}": ${resolved.message}` });
        failed = true;
        break;
      case 'external':
        deps[spec] = resolved.url;
        if (resolved.rewrite) mapping.set(spec, resolved.url);
        break;
      case 'vfs': {
        deps[spec] = resolved.path;
        const childUrl = await buildModule(resolved.path, ctx);
        if (childUrl === null) failed = true;
        else mapping.set(spec, childUrl);
        break;
      }
    }
  }

  if (failed) return null;

  const blobUrl = mintTracked(rewriteSpecifiers(transpiled.code, occurrences, mapping), ctx);
  ctx.built.push({ path, blobUrl, deps });
  return blobUrl;
}

function mintTracked(code: string, ctx: Ctx): string {
  const url = mintBlobUrl(code);
  ctx.blobUrls.push(url);
  return url;
}

/** Resolve + transpile the whole graph, rewrite specifiers, mint blob: URLs. */
export async function buildGraph(entryPath: string): Promise<BuildGraphResult> {
  const ctx: Ctx = {
    done: new Map(),
    visiting: new Set(),
    errors: [],
    built: [],
    blobUrls: [],
    pkgCache: new Map(),
    purrPackages: null,
  };

  const base = entryPath.startsWith('/')
    ? normalizePath(entryPath)
    : joinPath(WORKSPACE_ROOT, entryPath);
  const entryFile = await probeFile(base);
  if (entryFile === null) {
    return { ok: false, errors: [{ path: base, message: 'entry not found' }] };
  }

  const entryBlobUrl = await buildModule(entryFile, ctx);
  if (entryBlobUrl === null || ctx.errors.length > 0) {
    for (const url of ctx.blobUrls) URL.revokeObjectURL(url);
    return {
      ok: false,
      errors:
        ctx.errors.length > 0
          ? ctx.errors
          : [{ path: entryFile, message: 'build failed' }],
    };
  }
  return { ok: true, entryBlobUrl, modules: ctx.built, entryPath: entryFile };
}

/** Revoke all blob URLs from a successful build (call after run finishes). */
export function revokeGraph(result: Extract<BuildGraphResult, { ok: true }>): void {
  for (const mod of result.modules) {
    URL.revokeObjectURL(mod.blobUrl);
  }
}
