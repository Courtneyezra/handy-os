/**
 * The playground's rules, kept apart from the servers so a test can play each one: where it may
 * listen, when it stops for idleness, which checkout it runs and how its one
 * process is kept. The launcher (playground-launch.ts) and the bench server use them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { extname, resolve, sep } from 'node:path';

export const IDLE_STOP_MS = 2 * 60 * 60 * 1000;

const isLoopback = (host: string) => host === '127.0.0.1' || host === 'localhost';
/** Tailscale's own address range, 100.64.0.0/10. */
export const inTailnetRange = (host: string): boolean => {
  const [a, b, ...rest] = host.split('.').map(Number);
  return rest.length === 2 && rest.every((n) => n >= 0 && n <= 255) && a === 100 && b! >= 64 && b! <= 127;
};
const localAddresses = (): string[] =>
  Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((entry) => entry.address));

/**
 * Loopback, or the one Tailscale address named in BENCH_TAILSCALE_ADDR when it is in Tailscale's own
 * range and assigned to this machine; nothing else may be bound, whatever the environment says.
 */
export function checkBind(
  host: string,
  tailscaleAddr = process.env.BENCH_TAILSCALE_ADDR,
  local: () => string[] = localAddresses,
): string {
  if (isLoopback(host)) return host;
  if (tailscaleAddr && host === tailscaleAddr && inTailnetRange(host) && local().includes(host)) return host;
  throw new Error(
    `refusing to listen on ${host}: only loopback or this machine's Tailscale address is allowed`,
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

/**
 * Who may talk to the playground. A request must name the playground's own host, so a page that
 * rebinds its name to this address cannot read it. A change made from a browser must come from the
 * playground's own page: one carrying any other Origin is refused whatever its path, and the page's
 * own routes accept no change without the right Origin. Webhooks carry no Origin and pass on their
 * signature. Returns the refusal, or null.
 */
export function reachRefusal(
  request: { host: string | null; origin: string | null; method: string; path: string },
  allowed: { hosts: string[]; origins: string[] },
): { status: number; error: string } | null {
  if (!request.host || !allowed.hosts.includes(request.host))
    return { status: 421, error: 'this is not the playground host' };
  if (request.method === 'GET' || request.method === 'HEAD') return null;
  if (request.origin ? !allowed.origins.includes(request.origin) : request.path.startsWith('/__bench/'))
    return { status: 403, error: 'this page is not the playground' };
  return null;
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

/** A claim still being written, or a takeover still running, is younger than this; an older one was left by a process that died. */
export const CLAIM_STALE_MS = 10_000;
const ageOf = (path: string): number => Date.now() - statSync(path).mtimeMs;

/**
 * One playground at a time: an exclusive file holding the serving process's number, taken by that
 * process itself and removed when it exits. A second start is refused while that process lives. The
 * file of a process that has gone is taken over only while holding a second exclusive directory, so
 * two starts cannot both decide it is theirs. A file or directory a dying process left half-made (an
 * empty claim, an unfinished takeover) stops blocking once it is older than `CLAIM_STALE_MS`.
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
    let stale = false;
    try {
      stale = ageOf(turn) > CLAIM_STALE_MS;
      if (stale) rmdirSync(turn);
    } catch {
      // another start finished or took it meanwhile
    }
    if (!stale) throw new Error(`another start is taking the playground lock; try again in a moment`);
    return takeLock(file, pid, isAlive);
  }
  try {
    const holder = Number(readFileSync(file, 'utf8'));
    const starting = !(holder > 0) && ageOf(file) <= CLAIM_STALE_MS;
    if (starting || (holder > 0 && isAlive(holder)))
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

/**
 * Resolves once no process is left in the group, so a shutdown has waited for the drain the server
 * does after SIGTERM. A group still alive after `graceMs` is killed: a stuck process must not keep the
 * launch, and so the playground's port and data, held for ever.
 */
export async function whenGroupGone(leader: number, graceMs = 30_000, pollMs = 200): Promise<void> {
  const deadline = Date.now() + graceMs;
  for (;;) {
    try {
      process.kill(-leader, 0);
    } catch {
      return;
    }
    if (Date.now() > deadline)
      try {
        process.kill(-leader, 'SIGKILL');
      } catch {
        // gone meanwhile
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
