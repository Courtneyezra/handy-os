/**
 * The playground's rules, kept apart from the servers so a test can play each one: where it may
 * listen, how spend is admitted, when it stops for idleness, which checkout it runs and how its two
 * processes are kept. The launcher (playground-launch.ts) and the bench server use them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';

export const IDLE_STOP_MS = 2 * 60 * 60 * 1000;
/** The exit code that asks the launcher for a freshly seeded database before it starts the API again. */
export const RESET_EXIT_CODE = 75;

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

/**
 * The guard as every model, photo and voice call sees it: the monthly cap sits on the same admission
 * seam as the run and day caps, reading the machine's shared ledger, so a queued turn, a retry or
 * the other instance's spend stops at the cap too. The stop reason is what the page shows.
 */
export function withMonthlyCap<V extends { stop: string | null }>(
  guard: { add: (pence: number) => V },
  monthPence: () => number,
  monthCapPence: number,
): { add: (pence: number) => V } {
  return {
    add: (pence) => {
      const verdict = guard.add(pence);
      const month = monthPence();
      return month < monthCapPence
        ? verdict
        : {
            ...verdict,
            stop: `the monthly model cap of £${(monthCapPence / 100).toFixed(2)} is reached (£${(month / 100).toFixed(2)} spent in the last 30 days)`,
          };
    },
  };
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
 * Run the web server once and the API in a loop: the API's reset exit wipes the data folder and starts
 * it again behind the same web server. Either one ending for any other reason ends both. A stop sends
 * the API its SIGTERM, which drains spend as it always does, and returns only when both have exited.
 */
export function supervise(o: {
  startWeb: () => Child;
  startApi: () => Child;
  reset: () => void;
  ready: () => Promise<void>;
}): { done: Promise<number>; stop: () => Promise<void> } {
  const running = new Map<Child, Promise<void>>();
  let ending = false;
  let finish!: (code: number) => void;
  const done = new Promise<number>((resolve) => (finish = resolve));
  const stop = async (code = 0) => {
    ending = true;
    for (const child of running.keys()) child.kill('SIGTERM');
    await Promise.all(running.values());
    finish(code);
  };
  const launch = (start: () => Child, onExit: (code: number | null) => void) => {
    const child = start();
    running.set(
      child,
      new Promise<void>((resolve) =>
        child.on('exit', (code) => {
          running.delete(child);
          resolve();
          if (!ending) onExit(code);
        }),
      ),
    );
  };
  const api = (): void =>
    launch(o.startApi, (code) => {
      if (code !== RESET_EXIT_CODE) return void stop(code ?? 1);
      o.reset();
      api();
    });
  launch(o.startWeb, (code) => void stop(code ?? 1));
  api();
  o.ready().catch(() => stop(1));
  return { done, stop: () => stop() };
}
