/**
 * The playground's rules, kept apart from the servers so a test can play each one: where it may
 * listen, when it stops for idleness, which checkout it runs and how its one
 * process is kept. The launcher (playground-launch.ts) and the bench server use them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

export const IDLE_STOP_MS = 2 * 60 * 60 * 1000;

/** Loopback or the one Tailscale address the launcher verified (BENCH_TAILSCALE_ADDR); nothing else may be bound. */
export function checkBind(host: string, tailscaleAddr = process.env.BENCH_TAILSCALE_ADDR): string {
  if (host === '127.0.0.1' || host === 'localhost' || (tailscaleAddr && host === tailscaleAddr)) return host;
  throw new Error(
    `refusing to listen on ${host}: only loopback or the configured Tailscale address is allowed`,
  );
}

/** A synthetic customer number, always in Ofcom's drama range. */
export function syntheticPhone(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) throw new Error('synthetic phone range exhausted');
  return `+447700900${String(n).padStart(3, '0')}`;
}

/** The model keys the playground refuses to run beside: it plays only scripted, stub and replay providers. */
export const LIVE_PROVIDER_VARIABLES = [
  'OPENROUTER_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'DEEPGRAM_API_KEY',
  'HANDY_MODELS_DIRECT',
] as const;
/** The name of the first live provider the environment configures, or null. */
export function liveProviderIn(env: NodeJS.ProcessEnv): string | null {
  return LIVE_PROVIDER_VARIABLES.find((name) => !!env[name]?.trim()) ?? null;
}

/** A page poll is not use: only a request that does something keeps the playground up. */
export const countsAsActivity = (method: string, path: string): boolean =>
  !(method === 'GET' && (path === '/__bench/state' || path === '/__bench/fixture'));

/** Calls `onIdle` once, when no request has been seen for `limitMs`. */
export class IdleWatch {
  private last: number;
  private fired = false;
  constructor(
    private readonly onIdle: () => void,
    private readonly now: () => number = Date.now,
    private readonly limitMs = IDLE_STOP_MS,
  ) {
    this.last = now();
  }
  touch(): void {
    this.last = this.now();
  }
  check(): void {
    if (!this.fired && this.now() - this.last >= this.limitMs) {
      this.fired = true;
      this.onIdle();
    }
  }
}

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** The process number holding the lock, or null when nobody does (no file, or its process has gone). */
export function lockHolder(file: string, isAlive: (pid: number) => boolean = processAlive): number | null {
  try {
    const holder = Number(readFileSync(file, 'utf8'));
    return holder > 0 && isAlive(holder) ? holder : null;
  } catch {
    return null;
  }
}

/**
 * One playground at a time: an exclusive file holding the serving process's number, taken by that
 * process itself and removed when it exits. A second start is refused while that process lives. The file of a process that has gone is taken over only while
 * holding a second exclusive directory, so two starts cannot both decide it is theirs.
 */
export function takeLock(
  file: string,
  pid = process.pid,
  isAlive: (pid: number) => boolean = processAlive,
): void {
  try {
    writeFileSync(file, String(pid), { flag: 'wx' });
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const turn = `${file}.takeover`;
  try {
    mkdirSync(turn);
  } catch {
    throw new Error(`another start is taking the playground lock; if none is, remove ${turn}`);
  }
  try {
    const holder = Number(readFileSync(file, 'utf8'));
    // An empty file is a holder still writing its number: treated as alive.
    if (!(holder > 0) || isAlive(holder))
      throw new Error(`a playground is already running (process ${holder || 'starting'}); stop it first`);
    writeFileSync(file, String(pid));
  } finally {
    rmdirSync(turn);
  }
}

/** Frees the lock, but only if this process still holds it. */
export function releaseLock(file: string, pid = process.pid): void {
  try {
    if (Number(readFileSync(file, 'utf8')) === pid) rmSync(file);
  } catch {
    // no lock to free
  }
}

/** Resolves once no process is left in the group, so a shutdown has waited for the drain the API does after SIGTERM. */
export async function whenGroupGone(leader: number, pollMs = 200): Promise<void> {
  for (;;) {
    try {
      process.kill(-leader, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** Check a branch or commit out into its own folder, detached; an unchanged clean checkout is reused. */
export function checkoutRef(repo: string, ref: string, checkout: string): string {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let commit: string;
  try {
    commit = git(repo, 'rev-parse', '--verify', `${ref}^{commit}`);
  } catch {
    throw new Error(`no branch or commit named ${ref}`);
  }
  if (existsSync(checkout)) {
    try {
      if (git(checkout, 'rev-parse', 'HEAD') === commit && git(checkout, 'status', '--porcelain') === '')
        return commit;
    } catch {
      // not a usable checkout: replaced below
    }
    git(repo, 'worktree', 'remove', '--force', checkout);
  }
  git(repo, 'worktree', 'add', '--detach', checkout, commit);
  return commit;
}

export interface Child {
  kill(signal: NodeJS.Signals): unknown;
  on(event: 'exit', listener: (code: number | null) => void): unknown;
}
/**
 * Run the playground's one process. Its ending ends the launch with its exit code. A stop sends it
 * SIGTERM, which lets it drain spend and then close its own database as it always does, and returns
 * only when it has exited.
 */
export function supervise(o: { start: () => Child; ready: () => Promise<void> }): {
  done: Promise<number>;
  stop: () => Promise<void>;
} {
  const child = o.start();
  let finish!: (code: number) => void;
  const done = new Promise<number>((resolve) => (finish = resolve));
  let exitCode = 0;
  const exited = new Promise<void>((resolve) =>
    child.on('exit', (code) => {
      exitCode ||= code ?? 1;
      resolve();
    }),
  );
  void exited.then(() => finish(exitCode));
  const stop = async (code = 0) => {
    exitCode ||= code;
    child.kill('SIGTERM');
    await exited;
  };
  o.ready().catch(() => stop(1));
  return { done, stop: () => stop() };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
};
/**
 * The page the launcher built once, served by the API process itself. Only the page's own paths
 * (`/chat/…`, `/assets/…`) are answered, so no API route is shadowed; null for anything else or for
 * a file that is not under the built folder.
 */
export function builtPage(dir: string, pathname: string): Response | null {
  if (!pathname.startsWith('/chat/') && !pathname.startsWith('/assets/')) return null;
  const root = resolve(dir);
  const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
  if (!file.startsWith(`${root}${sep}`) || !existsSync(file) || !statSync(file).isFile()) return null;
  return new Response(readFileSync(file), {
    headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' },
  });
}
