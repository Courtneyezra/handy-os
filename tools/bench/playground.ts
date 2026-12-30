/**
 * The playground's rules, kept apart from the servers so a test can play each one: where it may
 * listen, how spend is admitted, when it stops for idleness, which checkout it runs and how its one
 * process is kept. The launcher (playground-launch.ts) and the bench server use them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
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

/** The reason a spend refusal gives, read off the error a refused model call carries; null for any other error. */
export function refusalReason(error: unknown): string | null {
  return typeof error === 'string'
    ? (/Bench spend (?:refused|cap reached): (.+)$/s.exec(error)?.[1] ?? null)
    : null;
}

const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;

/**
 * The guard as every model, photo and voice call sees it, with the monthly cap on the same seam as the
 * run and day caps, reading the machine's ledger. `reserve` holds a call's worst-case cost before the
 * call is made and refuses when what is left cannot cover it; the hold is released once the real cost
 * has been booked, so no call can take the spend past a cap.
 */
export function withMonthlyCap<V extends { spentPence: number; dayPence: number; stop: string | null }>(
  guard: { add: (pence: number) => V },
  monthPence: () => number,
  monthCapPence: number,
  caps: { runPence: number; dayPence: number },
): {
  add: (pence: number) => V;
  reserve: (worstCasePence: number | null) => { refused: string | null; release: () => void };
} {
  let held = 0;
  const add = (pence: number): V => {
    const verdict = guard.add(pence);
    const month = monthPence();
    return month < monthCapPence
      ? verdict
      : {
          ...verdict,
          stop: `the monthly model cap of ${pounds(monthCapPence)} is reached (${pounds(month)} spent in the last 30 days)`,
        };
  };
  const reserve = (worst: number | null) => {
    const refuse = (refused: string) => ({ refused, release: () => undefined });
    if (worst === null) return refuse('the model is not priced, so its worst-case cost cannot be reserved');
    const verdict = add(0);
    if (verdict.stop) return refuse(verdict.stop);
    const room = Math.min(
      caps.runPence - verdict.spentPence,
      caps.dayPence - verdict.dayPence,
      monthCapPence - monthPence(),
    );
    if (worst + held > room)
      return refuse(
        `this call could cost up to ${pounds(worst)}, which does not fit under the caps (${pounds(Math.max(0, room - held))} left)`,
      );
    held += worst;
    let released = false;
    return {
      refused: null,
      release: () => {
        if (!released) held -= worst;
        released = true;
      },
    };
  };
  return { add, reserve };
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

/**
 * One playground at a time: an exclusive file holding the launcher's process number. A second launch
 * is refused while that process lives. The file of a process that has gone is taken over only while
 * holding a second exclusive directory, so two launches cannot both decide it is theirs.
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
    throw new Error(`another launch is taking the playground lock; if none is, remove ${turn}`);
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

/**
 * The staging model key, read from the signed-in Railway CLI into memory. The project is looked up
 * by name, so a checkout's own link never decides which key is read. Nothing it reads is printed.
 */
export function readStagingKey(
  run: (cmd: string, args: string[]) => string = (cmd, args) =>
    execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 }),
): string {
  type Edges = { edges?: { node?: { name?: string } }[] };
  const has = (list: Edges | undefined, name: string) =>
    !!list?.edges?.some((edge) => edge.node?.name === name);
  let key: unknown;
  try {
    const projects = (
      JSON.parse(run('railway', ['list', '--json'])) as {
        id: string;
        name: string;
        environments?: Edges;
        services?: Edges;
      }[]
    ).filter((project) => project.name === 'handy-os-staging');
    const project = projects[0]!;
    if (projects.length !== 1 || !has(project.environments, 'staging') || !has(project.services, 'worker'))
      throw new Error('project');
    key = (
      JSON.parse(
        run('railway', ['variables', '-p', project.id, '-e', 'staging', '-s', 'worker', '--json']),
      ) as Record<string, unknown>
    ).OPENROUTER_API_KEY;
  } catch {
    throw new Error(
      "could not read staging's model key: the Railway CLI must be signed in with project handy-os-staging, environment staging and service worker",
    );
  }
  if (typeof key !== 'string' || !key.trim()) throw new Error("staging's worker has no OPENROUTER_API_KEY");
  return key.trim();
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
