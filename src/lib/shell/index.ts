/**
 * just-bash bootstrap for Purr — one Bash over the shared VFS for the app lifetime.
 */

import { Bash } from 'just-bash/browser';
import { vfs, WORKSPACE_ROOT } from '../vfs';
import { createCustomCommands, setShellHooks, type ShellUiHooks } from './commands';
import { BASE_ENV, ShellDriver } from './driver';

export { ShellDriver, BASE_ENV, setShellHooks };
export type { ShellUiHooks };

let bash: Bash | null = null;
let driver: ShellDriver | null = null;

export function getBash(): Bash {
  if (!bash) throw new Error('Bash not initialized — call initBash() first');
  return bash;
}

export function getShellDriver(): ShellDriver | null {
  return driver;
}

export function initBash(): Bash {
  if (bash) return bash;
  bash = new Bash({
    fs: vfs.store,
    customCommands: createCustomCommands(),
    env: { ...BASE_ENV },
    cwd: WORKSPACE_ROOT,
  });
  return bash;
}

export function attachShellDriver(options: {
  write: (data: string) => void;
  onFsChanged?: () => void;
  greeting?: readonly string[];
}): ShellDriver {
  const b = initBash();
  driver = new ShellDriver({
    bash: b,
    write: options.write,
    onFsChanged: options.onFsChanged,
    greeting: options.greeting,
  });
  return driver;
}

export async function shellExec(
  line: string,
  options?: { echo?: boolean },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  if (driver) {
    const r = await driver.exec(line, options);
    return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode };
  }
  const b = initBash();
  const r = await b.exec(line, { cwd: WORKSPACE_ROOT, env: { ...BASE_ENV } });
  return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode };
}
