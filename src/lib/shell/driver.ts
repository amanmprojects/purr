/**
 * Interactive shell driver for just-bash — adapted from burrow.page.
 * Threads {cwd, env} across exec() calls (just-bash resets shell state each time).
 */

import type { Bash, BashExecResult } from 'just-bash/browser';
import { WORKSPACE_ROOT } from '../vfs';

export const BASE_ENV: Record<string, string> = {
  SHELL: '/bin/bash',
  TERM: 'xterm-256color',
  HOME: WORKSPACE_ROOT,
  USER: 'user',
  HOSTNAME: 'purr',
  PWD: WORKSPACE_ROOT,
  PATH: '/usr/local/bin:/usr/bin:/bin',
};

export type ShellDriverOptions = {
  bash: Bash;
  write: (data: string) => void;
  greeting?: readonly string[];
  onFsChanged?: () => void;
};

const RED = '\x1b[31m';
const RESET = '\x1b[0m';

function toCrlf(text: string): string {
  return text.replace(/\r?\n/g, '\r\n');
}

/** just-bash "bytes" stdout is latin1-shaped — decode as UTF-8. */
function decodeByteString(bytes: string): string {
  return new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0) & 0xff));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class ShellDriver {
  private readonly bash: Bash;
  private readonly write: (data: string) => void;
  private readonly greeting: readonly string[];
  private readonly onFsChanged?: () => void;

  private line = '';
  private cursor = 0;
  private continuation = '';
  private history: string[] = [];
  private historyPos = -1;

  private cwd = WORKSPACE_ROOT;
  private env: Record<string, string> = { ...BASE_ENV };
  private busy = false;
  private currentAbort: AbortController | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private inputQueue: Promise<void> = Promise.resolve();

  constructor(options: ShellDriverOptions) {
    this.bash = options.bash;
    this.write = options.write;
    this.greeting = options.greeting ?? [];
    this.onFsChanged = options.onFsChanged;
  }

  start(): void {
    if (this.greeting.length > 0) {
      this.write(this.greeting.join('\r\n') + '\r\n');
    }
    this.write(this.prompt());
  }

  getCwd(): string {
    return this.cwd;
  }

  getEnv(): Readonly<Record<string, string>> {
    return this.env;
  }

  prompt(): string {
    const display =
      this.cwd === WORKSPACE_ROOT || this.cwd === this.env.HOME
        ? '~'
        : this.cwd.startsWith(WORKSPACE_ROOT + '/')
          ? '~' + this.cwd.slice(WORKSPACE_ROOT.length)
          : this.cwd;
    return `\x1b[1;32muser@purr${RESET}:\x1b[1;34m${display}${RESET}$ `;
  }

  /** Programmatic exec (e.g. Run button). */
  exec(line: string, options?: { echo?: boolean; signal?: AbortSignal }): Promise<BashExecResult> {
    return this.enqueue(async () => {
      const echo = options?.echo ?? false;
      if (echo) {
        this.write(`\r\x1b[K${this.prompt()}${line}\r\n`);
        if (line.trim() && this.history[this.history.length - 1] !== line) {
          this.history.push(line);
        }
        this.historyPos = -1;
      }
      try {
        const result = await this.runCommand(line, options?.signal);
        if (echo) {
          this.printResult(result);
          this.write(this.prompt() + this.line);
        }
        return result;
      } catch (err) {
        if (echo) {
          this.write(`${RED}${toCrlf(errorMessage(err))}${RESET}\r\n`);
          this.write(this.prompt() + this.line);
        }
        throw err;
      }
    });
  }

  handleInput(data: string): Promise<void> {
    if (data.length > 1) {
      data = data.replace(/\x1b\[20[01]~/g, '').replace(/\r\n|\n/g, '\r');
    }
    if (data.length === 0) return Promise.resolve();

    if (this.busy) {
      if (data.includes('\x03')) this.interrupt();
      return Promise.resolve();
    }

    const run = this.inputQueue.then(() => this.process(data));
    this.inputQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  interrupt(): void {
    if (this.currentAbort) {
      this.write('^C\r\n');
      this.currentAbort.abort();
    }
  }

  private async process(data: string): Promise<void> {
    if (this.busy) {
      if (data.includes('\x03')) this.interrupt();
      return;
    }

    switch (data) {
      case '\t':
        await this.tabComplete();
        return;
      case '\r':
        await this.acceptLine();
        return;
      case '\x7f':
      case '\b':
        this.backspace();
        return;
      case '\x1b[3~':
        this.deleteForward();
        return;
      case '\x1b[A':
        this.historyPrev();
        return;
      case '\x1b[B':
        this.historyNext();
        return;
      case '\x1b[D':
        if (this.cursor > 0) {
          this.cursor--;
          this.write('\x1b[D');
        }
        return;
      case '\x1b[C':
        if (this.cursor < this.line.length) {
          this.cursor++;
          this.write('\x1b[C');
        }
        return;
      case '\x01':
      case '\x1b[H':
      case '\x1b[1~':
        if (this.cursor > 0) {
          this.write(`\x1b[${this.cursor}D`);
          this.cursor = 0;
        }
        return;
      case '\x05':
      case '\x1b[F':
      case '\x1b[4~':
        if (this.cursor < this.line.length) {
          this.write(`\x1b[${this.line.length - this.cursor}C`);
          this.cursor = this.line.length;
        }
        return;
      case '\x15':
        if (this.line.length > 0) {
          if (this.cursor > 0) this.write(`\x1b[${this.cursor}D`);
          this.write('\x1b[K');
          this.line = '';
          this.cursor = 0;
        }
        return;
      case '\x17':
        this.killWordBack();
        return;
      case '\x03':
        this.line = '';
        this.cursor = 0;
        this.continuation = '';
        this.historyPos = -1;
        this.write('^C\r\n');
        this.write(this.prompt());
        return;
      case '\x0c':
        this.write('\x1b[2J\x1b[H');
        this.write(this.prompt());
        this.write(this.line);
        if (this.cursor < this.line.length) {
          this.write(`\x1b[${this.line.length - this.cursor}D`);
        }
        return;
    }

    if (data.length === 1 && data >= ' ') {
      this.insert(data);
    } else if (data.length > 1 && !data.startsWith('\x1b')) {
      for (const ch of data) {
        await this.process(ch);
      }
    }
  }

  private insert(data: string): void {
    const tail = this.line.slice(this.cursor);
    this.line = this.line.slice(0, this.cursor) + data + tail;
    this.cursor += data.length;
    if (tail.length === 0) {
      this.write(data);
    } else {
      this.write(data + tail + '\x1b[K');
      this.write(`\x1b[${tail.length}D`);
    }
  }

  private backspace(): void {
    if (this.cursor === 0) return;
    const tail = this.line.slice(this.cursor);
    this.line = this.line.slice(0, this.cursor - 1) + tail;
    this.cursor--;
    this.write('\b' + tail + '\x1b[K');
    if (tail.length > 0) this.write(`\x1b[${tail.length}D`);
  }

  private deleteForward(): void {
    if (this.cursor >= this.line.length) return;
    const tail = this.line.slice(this.cursor + 1);
    this.line = this.line.slice(0, this.cursor) + tail;
    this.write(tail + '\x1b[K');
    if (tail.length > 0) this.write(`\x1b[${tail.length}D`);
  }

  private killWordBack(): void {
    if (this.cursor === 0) return;
    const head = this.line.slice(0, this.cursor);
    const cut = head.replace(/\S+\s*$/, '');
    const removed = head.length - cut.length;
    if (removed === 0) return;
    const tail = this.line.slice(this.cursor);
    this.line = cut + tail;
    this.cursor = cut.length;
    this.write(`\x1b[${removed}D` + tail + '\x1b[K');
    if (tail.length > 0) this.write(`\x1b[${tail.length}D`);
  }

  private setLine(text: string): void {
    this.line = text;
    this.cursor = text.length;
    this.write(`\r${this.prompt()}\x1b[K${text}`);
  }

  private historyPrev(): void {
    if (this.history.length === 0) return;
    if (this.historyPos < 0) this.historyPos = this.history.length;
    if (this.historyPos > 0) {
      this.historyPos--;
      this.setLine(this.history[this.historyPos]!);
    }
  }

  private historyNext(): void {
    if (this.historyPos < 0) return;
    this.historyPos++;
    if (this.historyPos >= this.history.length) {
      this.historyPos = -1;
      this.setLine('');
    } else {
      this.setLine(this.history[this.historyPos]!);
    }
  }

  private async acceptLine(): Promise<void> {
    const current = this.line;
    this.line = '';
    this.cursor = 0;
    this.write('\r\n');

    if (current.endsWith('\\')) {
      this.continuation += current.slice(0, -1) + '\n';
      this.write('> ');
      return;
    }

    const cmd = this.continuation + current;
    this.continuation = '';

    if (!cmd.trim()) {
      this.write(this.prompt());
      return;
    }

    if (this.history[this.history.length - 1] !== cmd) {
      this.history.push(cmd);
    }
    this.historyPos = -1;

    try {
      const result = await this.enqueue(() => this.runCommand(cmd));
      this.printResult(result);
    } catch (err) {
      this.write(`${RED}${toCrlf(errorMessage(err))}${RESET}\r\n`);
    }
    this.write(this.prompt());
  }

  private async runCommand(cmd: string, externalSignal?: AbortSignal): Promise<BashExecResult> {
    const ac = new AbortController();
    const onExternalAbort = () => ac.abort();
    if (externalSignal) {
      if (externalSignal.aborted) ac.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    this.currentAbort = ac;
    this.busy = true;
    try {
      const result = await this.bash.exec(cmd, {
        cwd: this.cwd,
        env: this.env,
        signal: ac.signal,
      });
      this.env = { ...result.env };
      const nextCwd = result.env.PWD ?? this.cwd;
      if (nextCwd !== this.cwd) {
        this.cwd = nextCwd;
      }
      this.onFsChanged?.();
      return result;
    } finally {
      this.busy = false;
      this.currentAbort = null;
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private printResult(result: BashExecResult): void {
    const stdout =
      result.stdoutKind === 'bytes' || result.stdoutEncoding === 'binary'
        ? decodeByteString(result.stdout)
        : result.stdout;
    if (stdout) {
      this.write(toCrlf(stdout));
      if (!stdout.endsWith('\n')) this.write('\r\n');
    }
    if (result.stderr) {
      this.write(`${RED}${toCrlf(result.stderr)}${RESET}`);
      if (!result.stderr.endsWith('\n')) this.write('\r\n');
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async probe(cmd: string): Promise<BashExecResult | null> {
    try {
      return await this.bash.exec(cmd, { cwd: this.cwd, env: this.env });
    } catch {
      return null;
    }
  }

  private async tabComplete(): Promise<void> {
    const line = this.line.slice(0, this.cursor);
    if (line !== this.line) return;
    const parts = line.split(/\s+/);
    const word = parts[parts.length - 1] ?? '';
    const isFirstWord = parts.filter(Boolean).length <= 1 && !line.endsWith(' ');

    let dir: string;
    let prefix: string;
    if (word.includes('/')) {
      const lastSlash = word.lastIndexOf('/');
      const rawDir = word.slice(0, lastSlash + 1);
      prefix = word.slice(lastSlash + 1);
      if (rawDir.startsWith('/')) dir = rawDir;
      else if (rawDir.startsWith('~/')) dir = `${this.env.HOME ?? WORKSPACE_ROOT}/${rawDir.slice(2)}`;
      else dir = `${this.cwd}/${rawDir}`;
    } else {
      dir = this.cwd;
      prefix = word;
    }

    const candidates: string[] = [];
    const ls = await this.probe(`ls -1a ${JSON.stringify(dir)} 2>/dev/null`);
    if (ls && ls.exitCode === 0 && ls.stdout) {
      for (const name of ls.stdout.split('\n')) {
        if (name && name !== '.' && name !== '..' && name.startsWith(prefix)) {
          candidates.push(name);
        }
      }
    }

    if (isFirstWord && !word.includes('/')) {
      const builtins = [
        'ls',
        'cd',
        'pwd',
        'cat',
        'echo',
        'grep',
        'find',
        'mkdir',
        'rm',
        'cp',
        'mv',
        'touch',
        'tree',
        'head',
        'tail',
        'wc',
        'sort',
        'sed',
        'awk',
        'export',
        'env',
        'clear',
        'bun',
        'node',
        'edit',
        'preview',
        'git',
        'workspace',
        'help',
        'which',
      ];
      for (const b of builtins) {
        if (b.startsWith(prefix) && !candidates.includes(b)) candidates.push(b);
      }
    }

    if (candidates.length === 0) return;

    if (candidates.length === 1) {
      const completion = candidates[0]!.slice(prefix.length);
      if (completion) this.insert(completion);
      const full = word + completion;
      const testPath = full.startsWith('/') ? full : `${this.cwd}/${full}`;
      const stat = await this.probe(`test -d ${JSON.stringify(testPath)} && echo DIR`);
      if (stat?.stdout?.trim() === 'DIR' && !this.line.endsWith('/')) {
        this.insert('/');
      }
      return;
    }

    let common = candidates[0]!;
    for (let i = 1; i < candidates.length; i++) {
      while (!candidates[i]!.startsWith(common)) common = common.slice(0, -1);
    }
    const partial = common.slice(prefix.length);
    if (partial) {
      this.insert(partial);
    } else {
      this.write('\r\n' + candidates.join('  ') + '\r\n');
      this.write(`\r${this.prompt()}\x1b[K${this.line}`);
    }
  }
}
