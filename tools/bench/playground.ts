/**
 * The playground's rules, kept apart from the servers so a test can play each one: where it may
 * listen, when it refuses a turn for spend, when it stops for idleness, and how an instance gets
 * its folder, ports and commit. The launcher (playground-launch.ts) and the bench server use them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const IDLE_STOP_MS = 2 * 60 * 60 * 1000;
/** The exit code that asks the launcher for a freshly seeded database before it starts the bench again. */
export const RESET_EXIT_CODE = 75;
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

/**
 * A bench may listen on loopback or on the one configured Tailscale address and nowhere else, so a
 * wildcard, a LAN address or a typo cannot put the stub sign-ins on another network.
 */
export function checkBind(host: string, tailscaleAddr = process.env.BENCH_TAILSCALE_ADDR): string {
  if (LOOPBACK.has(host)) return host;
  if (
    tailscaleAddr &&
    host === tailscaleAddr &&
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d{1,3}){2}$/.test(host)
  )
    return host;
  throw new Error(
    `refusing to listen on ${host}: only loopback or the configured Tailscale address (BENCH_TAILSCALE_ADDR, 100.64.0.0/10) is allowed`,
  );
}

/** A synthetic customer number, always in Ofcom's drama range. */
export function syntheticPhone(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) throw new Error('synthetic phone range exhausted');
  return `+447700900${String(n).padStart(3, '0')}`;
}

/** Why the next turn is refused for spend, or null. A refusal names the cap so the page can say it. */
export function turnRefusal(o: {
  guardStopped: string | null;
  monthPence: number;
  monthCapPence: number;
}): string | null {
  if (o.monthPence >= o.monthCapPence)
    return `the monthly model cap of £${(o.monthCapPence / 100).toFixed(2)} is reached (£${(o.monthPence / 100).toFixed(2)} spent in the last 30 days)`;
  return o.guardStopped;
}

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

export interface InstancePlan {
  name: string;
  folder: string;
  checkout: string;
  dataDir: string;
  apiPort: number;
  webPort: number;
}
/** Each instance owns a folder, a data folder and two ports; a second one may not reuse any of them. */
export function planInstance(
  root: string,
  want: { name: string; apiPort: number; webPort: number },
  isAlive: (pid: number) => boolean = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
): InstancePlan {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(want.name)) throw new Error(`bad instance name ${want.name}`);
  const instances = join(root, 'instances');
  if (existsSync(instances))
    for (const other of readdirSync(instances)) {
      const file = join(instances, other, 'instance.json');
      if (!existsSync(file)) continue;
      const seen = JSON.parse(readFileSync(file, 'utf8')) as {
        pid: number;
        apiPort: number;
        webPort: number;
      };
      if (!isAlive(seen.pid)) continue;
      if (other === want.name) throw new Error(`instance ${other} is already running`);
      if ([seen.apiPort, seen.webPort].some((p) => [want.apiPort, want.webPort].includes(p)))
        throw new Error(`instance ${other} already uses port ${seen.apiPort} or ${seen.webPort}`);
    }
  const folder = join(instances, want.name);
  return {
    name: want.name,
    folder,
    checkout: join(folder, 'src'),
    dataDir: join(folder, 'data'),
    apiPort: want.apiPort,
    webPort: want.webPort,
  };
}

/** Check a branch or commit out into its own folder, detached, and return the commit it runs. */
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
    git(repo, 'worktree', 'remove', '--force', checkout);
  }
  git(repo, 'worktree', 'add', '--detach', checkout, commit);
  return commit;
}

/** Start the next run on a freshly seeded database: the data folder goes, the folder itself stays. */
export function resetData(dataDir: string): void {
  rmSync(dataDir, { recursive: true, force: true });
}

/**
 * The staging model key, read from the signed-in Railway CLI into memory. Its output is parsed and
 * never printed; a failure says nothing of what came back.
 */
export function readStagingKey(
  run: (cmd: string, args: string[]) => string = (cmd, args) =>
    execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 }),
): string {
  let key: unknown;
  try {
    key = (
      JSON.parse(run('railway', ['variables', '-e', 'staging', '-s', 'worker', '--json'])) as Record<
        string,
        unknown
      >
    ).OPENROUTER_API_KEY;
  } catch {
    throw new Error("could not read staging's model key from the Railway sign-in (is the CLI signed in?)");
  }
  if (typeof key !== 'string' || !key.trim()) throw new Error("staging's worker has no OPENROUTER_API_KEY");
  return key.trim();
}
