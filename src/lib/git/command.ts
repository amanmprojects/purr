/**
 * Expanded `git` shell command backed by isomorphic-git.
 */

import type { ExecResult } from 'just-bash/browser';
import { defineCommand } from 'just-bash/browser';
import { gitApi, getCorsProxy } from './api';

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

const USAGE = `${C.bold}usage:${C.reset} git <command> [<args>]

${C.bold}local${C.reset}
   ${C.cyan}init${C.reset} [dir]                  create repository
   ${C.cyan}status${C.reset}                      working tree status
   ${C.cyan}add${C.reset} <path...|.|-A>          stage files
   ${C.cyan}rm${C.reset} --cached <path...>       unstage (reset index)
   ${C.cyan}commit${C.reset} [-a] [--amend] -m    record changes
   ${C.cyan}log${C.reset} [-n N] [ref]            history
   ${C.cyan}diff${C.reset} [path...]              worktree vs HEAD
   ${C.cyan}reset${C.reset} [--soft|--mixed|--hard] [ref]
   ${C.cyan}restore${C.reset} / ${C.cyan}checkout --${C.reset} <path...>  discard file changes

${C.bold}branches${C.reset}
   ${C.cyan}branch${C.reset} [-a] [-d|-D] [-m] [name]
   ${C.cyan}checkout${C.reset} <branch> | -b <name>
   ${C.cyan}switch${C.reset} <branch> | -c <name>
   ${C.cyan}merge${C.reset} <branch>
   ${C.cyan}cherry-pick${C.reset} <oid>
   ${C.cyan}merge${C.reset} --abort

${C.bold}remotes / network${C.reset}  ${C.dim}(set window.__purrGitProxy for CORS)${C.reset}
   ${C.cyan}remote${C.reset} [-v] | add | remove
   ${C.cyan}fetch${C.reset} [remote]
   ${C.cyan}pull${C.reset} [remote] [branch]
   ${C.cyan}push${C.reset} [-f] [remote] [branch]
   ${C.cyan}clone${C.reset} <url> [dir]

${C.bold}tags / stash / config${C.reset}
   ${C.cyan}tag${C.reset} [-d] [name]
   ${C.cyan}stash${C.reset} [push|pop|apply|drop|list|clear]
   ${C.cyan}config${C.reset} user.name | user.email | <key> [value]
`;

class GitCmdError extends Error {
  exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

function ok(stdout = ''): ExecResult {
  return { stdout, stderr: '', exitCode: 0 };
}

function normalizePath(path: string): string {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return '/' + out.join('/');
}

function dirnameOf(path: string): string {
  const normalized = normalizePath(path);
  const i = normalized.lastIndexOf('/');
  return i <= 0 ? '/' : normalized.slice(0, i);
}

function joinPath(a: string, b: string): string {
  if (b === '.' || b === '') return normalizePath(a);
  return normalizePath(`${a}/${b}`);
}

function toRepoRel(root: string, abs: string): string {
  const nRoot = normalizePath(root);
  const nAbs = normalizePath(abs);
  if (nAbs === nRoot) return '.';
  const prefix = nRoot === '/' ? '/' : `${nRoot}/`;
  if (!nAbs.startsWith(prefix)) {
    throw new GitCmdError(`fatal: '${abs}' is outside repository at '${root}'`, 128);
  }
  return nAbs.slice(prefix.length);
}

async function findRepoRoot(cwd: string, exists: (p: string) => Promise<boolean>): Promise<string> {
  let dir = normalizePath(cwd);
  for (;;) {
    if (await exists(joinPath(dir, '.git'))) return dir;
    if (dir === '/') return normalizePath(cwd);
    dir = dirnameOf(dir);
  }
}

async function requireRepoRoot(
  cwd: string,
  exists: (p: string) => Promise<boolean>,
): Promise<string> {
  const root = await findRepoRoot(cwd, exists);
  if (!(await exists(joinPath(root, '.git')))) {
    throw new GitCmdError(
      'fatal: not a git repository (or any of the parent directories): .git',
      128,
    );
  }
  return root;
}

function repoNameFromUrl(url: string): string {
  const tail = url.replace(/\/+$/, '').split('/').pop() ?? 'repo';
  return tail.replace(/\.git$/, '') || 'repo';
}

function networkHint(msg: string): string {
  if (getCorsProxy()) return msg;
  return (
    `${msg}\n` +
    `${C.dim}hint: browsers block many remotes (CORS). In the console set:\n` +
    `  window.__purrGitProxy = 'https://cors.isomorphic-git.org'${C.reset}`
  );
}

function simpleDiff(a: string, b: string, filepath: string): string {
  if (a === b) return '';
  const aLines = a.split('\n');
  const bLines = b.split('\n');
  const out: string[] = [
    `${C.bold}diff --git a/${filepath} b/${filepath}${C.reset}`,
    `--- a/${filepath}`,
    `+++ b/${filepath}`,
  ];
  const max = Math.max(aLines.length, bLines.length);
  const hunk: string[] = [];
  for (let i = 0; i < max; i++) {
    const L = aLines[i];
    const R = bLines[i];
    if (L === R) {
      if (L !== undefined) hunk.push(` ${L}`);
    } else {
      if (L !== undefined) hunk.push(`${C.red}-${L}${C.reset}`);
      if (R !== undefined) hunk.push(`${C.green}+${R}${C.reset}`);
    }
  }
  if (hunk.length) {
    out.push(`@@ -1,${aLines.length} +1,${bLines.length} @@`);
    out.push(...hunk);
  }
  return out.join('\n') + '\n';
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function fmtGitDate(author: { timestamp: number; timezoneOffset: number }): string {
  const local = new Date((author.timestamp - author.timezoneOffset * 60) * 1000);
  const p = (n: number): string => String(n).padStart(2, '0');
  const abs = Math.abs(author.timezoneOffset);
  const tz = `${author.timezoneOffset <= 0 ? '+' : '-'}${p(Math.floor(abs / 60))}${p(abs % 60)}`;
  return (
    `${DAYS[local.getUTCDay()]} ${MONTHS[local.getUTCMonth()]} ${local.getUTCDate()} ` +
    `${p(local.getUTCHours())}:${p(local.getUTCMinutes())}:${p(local.getUTCSeconds())} ${local.getUTCFullYear()} ${tz}`
  );
}

function takeFlag(rest: string[], ...flags: string[]): boolean {
  return flags.some((f) => rest.includes(f));
}

function takeOpt(rest: string[], flag: string): string | undefined {
  const i = rest.indexOf(flag);
  if (i >= 0) return rest[i + 1];
  const pref = rest.find((a) => a.startsWith(flag + '='));
  if (pref) return pref.slice(flag.length + 1);
  return undefined;
}

export function createGitCommand() {
  return defineCommand('git', async (args, ctx) => {
    const exists = (p: string) => ctx.fs.exists(p);
    const sub = args[0];
    const rest = args.slice(1);

    try {
      switch (sub) {
        case undefined:
        case 'help':
        case '--help':
          return ok(USAGE);

        // ── init ─────────────────────────────────────────────
        case 'init': {
          const target = rest[0] ? ctx.fs.resolvePath(ctx.cwd, rest[0]) : normalizePath(ctx.cwd);
          await gitApi.init(target);
          return ok(`Initialized empty Git repository in ${target}/.git/\n`);
        }

        // ── status ───────────────────────────────────────────
        case 'status': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const branch = await gitApi.currentBranch(root);
          const rows = await gitApi.statusMatrix(root);

          const staged: Array<[string, string]> = [];
          const unstaged: Array<[string, string]> = [];
          const untracked: string[] = [];

          for (const [filepath, head, workdir, stage] of rows) {
            if (head === 1 && workdir === 1 && stage === 1) continue;
            if (head === 0 && stage === 0) {
              if (workdir === 2) untracked.push(filepath);
              continue;
            }
            if (head === 0 && stage >= 2) staged.push(['new file', filepath]);
            else if (head === 1 && stage === 0) staged.push(['deleted', filepath]);
            else if (head === 1 && stage >= 2) staged.push(['modified', filepath]);

            if (workdir === 0 && stage !== 0) unstaged.push(['deleted', filepath]);
            else if (workdir === 2 && (stage === 1 || stage === 3)) unstaged.push(['modified', filepath]);
          }

          const out: string[] = [`On branch ${C.bold}${branch ?? 'HEAD (detached)'}${C.reset}`];
          const pad = (label: string) => `${label}:`.padEnd(12);
          if (staged.length) {
            out.push('', 'Changes to be committed:');
            for (const [label, filepath] of staged) {
              out.push(`\t${C.green}${pad(label)}${filepath}${C.reset}`);
            }
          }
          if (unstaged.length) {
            out.push('', 'Changes not staged for commit:');
            for (const [label, filepath] of unstaged) {
              out.push(`\t${C.red}${pad(label)}${filepath}${C.reset}`);
            }
          }
          if (untracked.length) {
            out.push('', 'Untracked files:');
            for (const filepath of untracked) out.push(`\t${C.red}${filepath}${C.reset}`);
          }
          if (!staged.length && !unstaged.length && !untracked.length) {
            out.push('', 'nothing to commit, working tree clean');
          }
          return ok(out.join('\n') + '\n');
        }

        // ── add ──────────────────────────────────────────────
        case 'add': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          if (takeFlag(rest, '-A', '--all') || rest.includes('.')) {
            if (takeFlag(rest, '-A', '--all') || (rest.length === 1 && rest[0] === '.')) {
              await gitApi.stageAll(root);
              return ok();
            }
          }
          const paths = rest.filter((a) => !a.startsWith('-'));
          if (!paths.length) {
            throw new GitCmdError(
              "Nothing specified, nothing added.\nhint: use 'git add .' or 'git add -A'",
              1,
            );
          }
          if (paths.includes('.')) {
            await gitApi.stageAll(root);
            return ok();
          }
          const rels = paths.map((p) => toRepoRel(root, ctx.fs.resolvePath(ctx.cwd, p)));
          await gitApi.stage(rels.length === 1 ? rels[0]! : rels, root);
          return ok();
        }

        // ── rm --cached (unstage) ────────────────────────────
        case 'rm': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          if (!takeFlag(rest, '--cached')) {
            throw new GitCmdError(
              'usage: git rm --cached <path>...\n(working-tree rm: use the shell `rm` command)',
              129,
            );
          }
          const paths = rest.filter((a) => !a.startsWith('-'));
          if (!paths.length) throw new GitCmdError('usage: git rm --cached <path>...', 129);
          const rels = paths.map((p) => toRepoRel(root, ctx.fs.resolvePath(ctx.cwd, p)));
          await gitApi.unstage(rels, root);
          return ok();
        }

        // ── commit ───────────────────────────────────────────
        case 'commit': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          let message: string | undefined;
          let stageFirst = false;
          let amend = false;
          for (let i = 0; i < rest.length; i++) {
            const arg = rest[i]!;
            if (arg === '-m' || arg === '--message' || arg === '-am' || arg === '-ma') {
              if (arg === '-am' || arg === '-ma') stageFirst = true;
              message = rest[i + 1];
              i++;
            } else if (arg.startsWith('--message=')) {
              message = arg.slice('--message='.length);
            } else if (arg === '-a' || arg === '--all') {
              stageFirst = true;
            } else if (arg === '--amend') {
              amend = true;
            }
          }
          if (!message && !amend) {
            throw new GitCmdError('usage: git commit [-a] [--amend] -m <message>', 129);
          }
          if (stageFirst) await gitApi.stageAll(root);

          if (!amend) {
            const rows = await gitApi.statusMatrix(root);
            const hasStaged = rows.some(
              ([, head, , stage]) => (head === 0 && stage >= 2) || (head === 1 && stage !== 1),
            );
            if (!hasStaged) throw new GitCmdError('nothing to commit, working tree clean', 1);
          }

          // amend without -m: reuse previous message
          if (amend && !message) {
            const log = await gitApi.log({ depth: 1, dir: root });
            message = log[0]?.message ?? 'amend';
          }

          const branch = (await gitApi.currentBranch(root)) ?? 'HEAD';
          const sha = await gitApi.commit(message!, { amend }, root);
          const firstLine = message!.split('\n')[0]!;
          const who = gitApi.getAuthor();
          return ok(
            `[${C.green}${branch}${C.reset} ${C.yellow}${sha.slice(0, 7)}${C.reset}${amend ? ' (amend)' : ''}] ${firstLine}\n` +
              `${C.dim} Author: ${who.name} <${who.email}>${C.reset}\n`,
          );
        }

        // ── log ──────────────────────────────────────────────
        case 'log': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          let depth = 20;
          const nIdx = rest.indexOf('-n');
          if (nIdx !== -1 && rest[nIdx + 1]) {
            const parsed = Number.parseInt(rest[nIdx + 1]!, 10);
            if (Number.isNaN(parsed) || parsed <= 0) {
              throw new GitCmdError(`fatal: invalid -n value: ${rest[nIdx + 1]}`, 129);
            }
            depth = parsed;
          }
          const ref = rest.find((a) => !a.startsWith('-') && rest[rest.indexOf(a) - 1] !== '-n');
          let entries;
          try {
            entries = await gitApi.log({ depth, dir: root, ref });
          } catch {
            throw new GitCmdError('fatal: your current branch does not have any commits yet', 128);
          }
          if (!entries.length) {
            throw new GitCmdError('fatal: your current branch does not have any commits yet', 128);
          }
          const blocks = entries.map((entry) => {
            const msg = entry.message
              .trimEnd()
              .split('\n')
              .map((l) => `    ${l}`)
              .join('\n');
            return [
              `${C.yellow}commit ${entry.oid}${C.reset}`,
              `Author: ${entry.author.name} <${entry.author.email}>`,
              `Date:   ${fmtGitDate(entry.author)}`,
              '',
              msg,
            ].join('\n');
          });
          return ok(blocks.join('\n\n') + '\n');
        }

        // ── branch ───────────────────────────────────────────
        case 'branch': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const current = await gitApi.currentBranch(root);

          // delete
          if (takeFlag(rest, '-d', '-D', '--delete')) {
            const name = rest.find((a) => !a.startsWith('-'));
            if (!name) throw new GitCmdError('usage: git branch -d <name>', 129);
            if (name === current) {
              throw new GitCmdError(`error: cannot delete branch '${name}' used by worktree`, 1);
            }
            await gitApi.deleteBranch(name, root);
            return ok(`Deleted branch ${name}.\n`);
          }

          // rename
          if (takeFlag(rest, '-m', '-M', '--move')) {
            const names = rest.filter((a) => !a.startsWith('-'));
            if (names.length === 1 && current) {
              await gitApi.renameBranch(current, names[0]!, root);
              return ok();
            }
            if (names.length >= 2) {
              await gitApi.renameBranch(names[0]!, names[1]!, root);
              return ok();
            }
            throw new GitCmdError('usage: git branch -m [<old>] <new>', 129);
          }

          // create
          const createName = rest.find((a) => !a.startsWith('-'));
          if (createName && !takeFlag(rest, '-a', '--all', '-v', '-vv')) {
            await gitApi.createBranch(createName, { checkout: false }, root);
            return ok();
          }

          // list
          const showRemote = takeFlag(rest, '-a', '--all', '-r', '--remotes');
          const locals = await gitApi.listBranches(root);
          const lines: string[] = [];
          for (const b of locals) {
            lines.push(b === current ? `* ${C.green}${b}${C.reset}` : `  ${b}`);
          }
          if (showRemote) {
            try {
              const remotes = await gitApi.listRemotes(root);
              for (const { remote } of remotes) {
                const rbs = await gitApi.listBranches(root, remote);
                for (const b of rbs) {
                  lines.push(`  ${C.red}remotes/${remote}/${b}${C.reset}`);
                }
              }
            } catch {
              /* no remotes */
            }
          }
          if (!lines.length) return ok(`${C.dim}(no branches)${C.reset}\n`);
          return ok(lines.join('\n') + '\n');
        }

        // ── checkout / switch ────────────────────────────────
        case 'checkout':
        case 'switch': {
          const root = await requireRepoRoot(ctx.cwd, exists);

          // discard paths: checkout -- <paths>  OR  restore <paths>
          const sep = rest.indexOf('--');
          if (sub === 'checkout' && sep !== -1) {
            const paths = rest.slice(sep + 1);
            if (!paths.length) {
              throw new GitCmdError('usage: git checkout -- <path>...', 129);
            }
            const rels = paths.map((p) => toRepoRel(root, ctx.fs.resolvePath(ctx.cwd, p)));
            await gitApi.discard(rels, root);
            return ok(`Updated ${rels.length} path${rels.length === 1 ? '' : 's'} from HEAD\n`);
          }

          // create + switch: -b / -c
          const createFlag = takeFlag(rest, '-b', '-c', '--create');
          if (createFlag) {
            const name = rest.find((a) => !a.startsWith('-'));
            if (!name) throw new GitCmdError(`usage: git ${sub} -b <name>`, 129);
            await gitApi.createBranch(name, { checkout: true }, root);
            return ok(`Switched to a new branch '${C.green}${name}${C.reset}'\n`);
          }

          const ref = rest.find((a) => !a.startsWith('-'));
          if (!ref) {
            throw new GitCmdError(
              `usage: git ${sub} <branch>\n       git ${sub} -b <new-branch>\n       git checkout -- <path>...`,
              129,
            );
          }
          await gitApi.checkout({ ref, force: takeFlag(rest, '-f', '--force'), dir: root });
          return ok(`Switched to branch '${C.green}${ref}${C.reset}'\n`);
        }

        // ── restore (alias for checkout --) ──────────────────
        case 'restore': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const paths = rest.filter((a) => a !== '--' && !a.startsWith('-'));
          if (!paths.length) throw new GitCmdError('usage: git restore <path>...', 129);
          const rels = paths.map((p) => toRepoRel(root, ctx.fs.resolvePath(ctx.cwd, p)));
          await gitApi.discard(rels, root);
          return ok(`Updated ${rels.length} path${rels.length === 1 ? '' : 's'} from HEAD\n`);
        }

        // ── merge ────────────────────────────────────────────
        case 'merge': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          if (takeFlag(rest, '--abort')) {
            await gitApi.abortMerge(root);
            return ok('Merge aborted.\n');
          }
          const theirs = rest.find((a) => !a.startsWith('-'));
          if (!theirs) throw new GitCmdError('usage: git merge <branch>\n       git merge --abort', 129);
          const result = await gitApi.merge(theirs, root);
          if (result.alreadyMerged) {
            return ok(`Already up to date.\n`);
          }
          return ok(
            `Merge made${result.oid ? ` (${C.yellow}${result.oid.slice(0, 7)}${C.reset})` : ''}.\n`,
          );
        }

        // ── cherry-pick ──────────────────────────────────────
        case 'cherry-pick': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const oid = rest.find((a) => !a.startsWith('-'));
          if (!oid) throw new GitCmdError('usage: git cherry-pick <commit>', 129);
          const full = await gitApi.resolveRef(oid, root);
          await gitApi.cherryPick(full, root);
          return ok(`[cherry-pick ${C.yellow}${full.slice(0, 7)}${C.reset}] done\n`);
        }

        // ── reset ────────────────────────────────────────────
        case 'reset': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          let mode: 'soft' | 'mixed' | 'hard' = 'mixed';
          if (takeFlag(rest, '--soft')) mode = 'soft';
          if (takeFlag(rest, '--mixed')) mode = 'mixed';
          if (takeFlag(rest, '--hard')) mode = 'hard';

          // git reset [--soft] HEAD~1  or  git reset HEAD -- file
          const pathsAfter = (() => {
            const i = rest.indexOf('--');
            return i >= 0 ? rest.slice(i + 1) : [];
          })();
          if (pathsAfter.length) {
            const rels = pathsAfter.map((p) => toRepoRel(root, ctx.fs.resolvePath(ctx.cwd, p)));
            await gitApi.unstage(rels, root);
            return ok();
          }

          const target =
            rest.find((a) => !a.startsWith('-') && a !== '--') ?? 'HEAD';
          const oid = await gitApi.reset(target, mode, root);
          return ok(`HEAD is now at ${C.yellow}${oid.slice(0, 7)}${C.reset} (${mode})\n`);
        }

        // ── remote ───────────────────────────────────────────
        case 'remote': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const action = rest[0];
          if (!action || action === '-v' || action === '--verbose') {
            const remotes = await gitApi.listRemotes(root);
            if (!remotes.length) return ok();
            const verbose = action === '-v' || action === '--verbose' || rest.includes('-v');
            const lines = remotes.map((r) =>
              verbose
                ? `${r.remote}\t${r.url} (fetch)\n${r.remote}\t${r.url} (push)`
                : r.remote,
            );
            return ok(lines.join('\n') + '\n');
          }
          if (action === 'add') {
            const name = rest[1];
            const url = rest[2];
            if (!name || !url) throw new GitCmdError('usage: git remote add <name> <url>', 129);
            await gitApi.addRemote(name, url, root);
            return ok();
          }
          if (action === 'remove' || action === 'rm') {
            const name = rest[1];
            if (!name) throw new GitCmdError('usage: git remote remove <name>', 129);
            await gitApi.deleteRemote(name, root);
            return ok();
          }
          throw new GitCmdError('usage: git remote [-v] | add <name> <url> | remove <name>', 129);
        }

        // ── fetch / pull / push ──────────────────────────────
        case 'fetch': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const remote = rest.find((a) => !a.startsWith('-')) ?? 'origin';
          try {
            await gitApi.fetch({ remote, dir: root });
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            throw new GitCmdError(networkHint(`fatal: fetch failed: ${msg}`), 128);
          }
          return ok(`From ${remote}\n * fetch complete\n`);
        }

        case 'pull': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const positional = rest.filter((a) => !a.startsWith('-'));
          const remote = positional[0] ?? 'origin';
          const remoteRef = positional[1];
          try {
            await gitApi.pull({ remote, remoteRef, dir: root });
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            throw new GitCmdError(networkHint(`fatal: pull failed: ${msg}`), 128);
          }
          return ok(`Already up to date / pull complete from ${remote}.\n`);
        }

        case 'push': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const force = takeFlag(rest, '-f', '--force');
          const positional = rest.filter((a) => !a.startsWith('-'));
          const remote = positional[0] ?? 'origin';
          const ref = positional[1];
          try {
            await gitApi.push({ remote, ref, force, dir: root });
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            throw new GitCmdError(networkHint(`fatal: push failed: ${msg}`), 128);
          }
          return ok(`To ${remote}\n * push complete${force ? ' (forced)' : ''}\n`);
        }

        // ── clone ────────────────────────────────────────────
        case 'clone': {
          const positional = rest.filter((a) => !a.startsWith('-'));
          const url = positional[0];
          if (!url) throw new GitCmdError('usage: git clone <url> [dir]', 129);
          const name = positional[1] ?? repoNameFromUrl(url);
          const dir = ctx.fs.resolvePath(ctx.cwd, name);
          if (await ctx.fs.exists(dir)) {
            const entries = await ctx.fs.readdir(dir).catch(() => null);
            if (entries === null || entries.length > 0) {
              throw new GitCmdError(
                `fatal: destination path '${name}' already exists and is not an empty directory.`,
                128,
              );
            }
          }
          try {
            await gitApi.clone({ url, dir });
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            throw new GitCmdError(networkHint(`fatal: clone failed: ${msg}`), 128);
          }
          const branch = await gitApi.currentBranch(dir);
          return ok(
            `Cloning into '${C.bold}${name}${C.reset}'...\n` +
              (branch
                ? `done. checked out branch ${C.green}${branch}${C.reset}\n`
                : 'done.\n'),
          );
        }

        // ── tag ──────────────────────────────────────────────
        case 'tag': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          if (takeFlag(rest, '-d', '--delete')) {
            const name = rest.find((a) => !a.startsWith('-'));
            if (!name) throw new GitCmdError('usage: git tag -d <name>', 129);
            await gitApi.deleteTag(name, root);
            return ok(`Deleted tag '${name}'\n`);
          }
          const name = rest.find((a) => !a.startsWith('-'));
          if (!name) {
            const tags = await gitApi.listTags(root);
            return ok(tags.length ? tags.join('\n') + '\n' : '');
          }
          await gitApi.createTag(name, { force: takeFlag(rest, '-f', '--force') }, root);
          return ok();
        }

        // ── stash ────────────────────────────────────────────
        case 'stash': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const opRaw = rest[0] ?? 'push';
          const map: Record<string, 'push' | 'pop' | 'apply' | 'drop' | 'list' | 'clear'> = {
            push: 'push',
            save: 'push',
            pop: 'pop',
            apply: 'apply',
            drop: 'drop',
            list: 'list',
            clear: 'clear',
            '': 'push',
          };
          const op = map[opRaw];
          if (!op) {
            throw new GitCmdError(
              'usage: git stash [push|pop|apply|drop|list|clear] [-m msg]',
              129,
            );
          }
          const message = takeOpt(rest, '-m') ?? takeOpt(rest, '--message');
          const result = await gitApi.stash(op, { message }, root);
          if (op === 'list') {
            return ok(typeof result === 'string' && result ? result + (result.endsWith('\n') ? '' : '\n') : '');
          }
          if (op === 'push') return ok('Saved working directory and index state.\n');
          if (op === 'pop' || op === 'apply') return ok(`stash ${op} complete.\n`);
          if (op === 'drop') return ok('Dropped stash entry.\n');
          if (op === 'clear') return ok('Cleared stash.\n');
          return ok();
        }

        // ── config ───────────────────────────────────────────
        case 'config': {
          const root = await requireRepoRoot(ctx.cwd, exists).catch(async () => {
            // allow config before init? use WORKSPACE as best-effort
            return normalizePath(ctx.cwd);
          });
          const global = takeFlag(rest, '--global', '--local');
          void global;
          const key = rest.find((a) => !a.startsWith('-'));
          if (!key) {
            throw new GitCmdError(
              'usage: git config <key> [value]\n' +
                'common: user.name, user.email\n' +
                'example: git config user.name "Ada"',
              129,
            );
          }
          const valueIdx = rest.indexOf(key);
          const value = rest[valueIdx + 1];
          if (value === undefined) {
            const v = await gitApi.getConfig(key, root);
            if (v === undefined) {
              throw new GitCmdError(`error: key does not contain a section: ${key}`, 1);
            }
            return ok(String(v) + '\n');
          }
          await gitApi.setConfig(key, value, root);
          return ok();
        }

        // ── diff ─────────────────────────────────────────────
        case 'diff': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          const pathArgs = rest.filter((a) => a !== '--' && !a.startsWith('-'));
          let targets: string[];
          if (pathArgs.length) {
            targets = pathArgs.map((p) => toRepoRel(root, ctx.fs.resolvePath(ctx.cwd, p)));
          } else {
            const rows = await gitApi.statusMatrix(root);
            targets = rows
              .filter(
                ([, head, workdir, stage]) =>
                  (head === 1 && workdir !== 1) || (head === 0 && stage >= 2 && workdir !== 0),
              )
              .map((row) => row[0]);
          }
          let out = '';
          const dec = new TextDecoder();
          for (const rel of targets) {
            const abs = joinPath(root, rel);
            const headBytes = await gitApi.headContent(rel, root);
            const inWorkdir = await ctx.fs.exists(abs);
            if (headBytes === null && !inWorkdir) continue;
            const headText = headBytes ? dec.decode(headBytes) : '';
            let workText = '';
            if (inWorkdir) {
              try {
                workText = await ctx.fs.readFile(abs);
              } catch {
                workText = '';
              }
            }
            if (headText.includes('\0') || workText.includes('\0')) {
              if (headText !== workText) out += `Binary files a/${rel} and b/${rel} differ\n`;
              continue;
            }
            out += simpleDiff(headText, workText, rel);
          }
          return ok(out);
        }

        // ── rev-parse (useful plumbing) ──────────────────────
        case 'rev-parse': {
          const root = await requireRepoRoot(ctx.cwd, exists);
          if (takeFlag(rest, '--abbrev-ref') && rest.includes('HEAD')) {
            const b = await gitApi.currentBranch(root);
            return ok((b ?? 'HEAD') + '\n');
          }
          if (takeFlag(rest, '--show-toplevel')) {
            return ok(root + '\n');
          }
          const ref = rest.find((a) => !a.startsWith('-')) ?? 'HEAD';
          const oid = await gitApi.resolveRef(ref, root);
          return ok(oid + '\n');
        }

        default:
          return {
            stdout: '',
            stderr: `git: '${sub}' is not a git command. See 'git help'.\n`,
            exitCode: 1,
          };
      }
    } catch (error) {
      if (error instanceof GitCmdError) {
        return { stdout: '', stderr: `${error.message}\n`, exitCode: error.exitCode };
      }
      const message = error instanceof Error ? error.message || String(error) : String(error);
      return { stdout: '', stderr: `fatal: ${message}\n`, exitCode: 1 };
    }
  });
}
