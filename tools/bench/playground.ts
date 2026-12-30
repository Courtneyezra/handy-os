/**
 * The playground's rules, kept apart from the servers so a test can play each one: where it may
 * listen, when it refuses a turn for spend, when it stops for idleness, and how an instance gets
 * its folder, ports and commit. The launcher (playground-launch.ts) and the bench server use them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

/**
 * The Tailscale address to listen on: what `tailscale ip -4` reports for this machine. An override
 * must be one of those, so an address from another interface in the 100.64.0.0/10 range cannot pass.
 */
export function tailnetAddress(
  configured: string | undefined,
  run: () => string = () => execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8', timeout: 10_000 }),
): string {
  const own = run()
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const address = configured ?? own[0];
  if (!address || !own.includes(address))
    throw new Error('BENCH_TAILSCALE_ADDR is not an address Tailscale reports for this machine');
  return checkBind(address, address);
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

/**
 * The guard as the bench's model calls see it, with the monthly cap on the same seam as the run and
 * day caps: every provider admission asks `add`, so a queued turn, a retry, a photo or a voice note
 * stops at the cap too, whichever instance booked the spend.
 */
export function withMonthlyCap<V extends { stop: string | null }>(
  guard: { add: (pence: number) => V },
  monthPence: () => number,
  monthCapPence: number,
): { add: (pence: number) => V } {
  return {
    add: (pence) => {
      const verdict = guard.add(pence);
      const refused = turnRefusal({ guardStopped: verdict.stop, monthPence: monthPence(), monthCapPence });
      return refused === verdict.stop ? verdict : { ...verdict, stop: refused };
    },
  };
}

/** A page poll is not use: only a request that does something keeps the playground up. */
export const countsAsActivity = (method: string, path: string): boolean =>
  !(method === 'GET' && (path === '/__bench/state' || path === '/__bench/fixture'));

/** A browser change must come from this playground's own page (or its named tailnet host). */
export function originAllowed(origin: string | null, allowed: string[]): boolean {
  return origin !== null && allowed.includes(origin);
}

const FIXTURE_PHONE = /^(\+?44|0)7700900\d{3}$/;
/**
 * The network boundary's fixture rule: the bench's own flows call the API in-process, so nothing from
 * outside may reach a provider webhook, and an enquiry form may carry only invented contacts.
 */
export function intakeRefusal(method: string, path: string, body: string): string | null {
  if (path.startsWith('/webhooks/')) return 'provider webhooks are not open on the playground';
  if (method === 'POST' && path.startsWith('/v1/forms/')) {
    const phones = body.match(/\+?\d[\d ()-]{7,}\d/g) ?? [];
    const emails = body.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? [];
    if (
      phones.some((phone) => !FIXTURE_PHONE.test(phone.replace(/[ ()-]/g, ''))) ||
      emails.some((email) => !email.endsWith('.invalid'))
    )
      return 'the playground takes only invented contacts (+447700900xxx numbers, .invalid emails)';
  }
  return null;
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
  const ports = [want.apiPort, want.webPort];
  if (!ports.every((p) => Number.isInteger(p) && p >= 1024 && p <= 65535) || want.apiPort === want.webPort)
    throw new Error('the API and web ports must be two different ports from 1024 to 65535');
  root = resolve(root);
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

/**
 * Take the instance's name and ports before anything is checked out, so two launches at once cannot
 * share a folder or a port. A claim whose process has died is replaced.
 */
export function claimInstance(
  plan: InstancePlan,
  info: object,
  pid: number = process.pid,
  isAlive: (pid: number) => boolean = (p) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  },
): void {
  const root = join(plan.folder, '..', '..');
  const claim = (file: string, content: string) => {
    mkdirSync(join(file, '..'), { recursive: true });
    for (let attempt = 0; ; attempt++) {
      try {
        writeFileSync(file, content, { flag: 'wx' });
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt > 0)
          throw new Error(`${file} is already claimed`);
        const holder = (JSON.parse(readFileSync(file, 'utf8') || '{}') as { pid?: number }).pid;
        if (holder && isAlive(holder)) throw new Error(`${file} is already claimed by process ${holder}`);
        rmSync(file, { force: true });
      }
    }
  };
  const mine = JSON.stringify({ pid });
  claim(join(root, 'claims', `port-${plan.apiPort}`), mine);
  try {
    claim(join(root, 'claims', `port-${plan.webPort}`), mine);
    claim(
      join(plan.folder, 'instance.json'),
      JSON.stringify({ pid, apiPort: plan.apiPort, webPort: plan.webPort, ...info }),
    );
  } catch (error) {
    for (const port of [plan.apiPort, plan.webPort])
      rmSync(join(root, 'claims', `port-${port}`), { force: true });
    throw error;
  }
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
    // An unchanged, clean checkout is reused: relaunching is quick and nothing in it is discarded.
    const same = () =>
      git(checkout, 'rev-parse', 'HEAD') === commit && git(checkout, 'status', '--porcelain') === '';
    try {
      if (same()) return commit;
    } catch {
      // not a usable checkout: replaced below
    }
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
 * The staging model key, read from the signed-in Railway CLI into memory. The project is looked up
 * by name, so a checkout's own project link never decides which key is read. Output is parsed and
 * never printed; a failure says nothing of what came back.
 */
export function readStagingKey(
  run: (cmd: string, args: string[]) => string = (cmd, args) =>
    execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 }),
): string {
  type Named = { name?: string; node?: { name?: string } };
  const names = (list: unknown) =>
    ((list as { edges?: Named[] } | undefined)?.edges ?? []).map((edge) => edge.node?.name ?? edge.name);
  let key: unknown;
  try {
    const projects = (
      JSON.parse(run('railway', ['list', '--json'])) as {
        id: string;
        name: string;
        environments?: unknown;
        services?: unknown;
      }[]
    ).filter((project) => project.name === 'handy-os-staging');
    const [project] = projects;
    if (
      projects.length !== 1 ||
      !names(project!.environments).includes('staging') ||
      !names(project!.services).includes('worker')
    )
      throw new Error('project');
    key = (
      JSON.parse(
        run('railway', ['variables', '-p', project!.id, '-e', 'staging', '-s', 'worker', '--json']),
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

/** The key's own limit and reset period from OpenRouter's metadata route; spends nothing, prints no key. */
export async function keyLimit(
  key: string,
  get: (url: string, headers: Record<string, string>) => Promise<unknown> = async (url, headers) =>
    (await fetch(url, { headers })).json(),
): Promise<{ limit: number | null; remaining: number | null; reset: string | null }> {
  const { data } = (await get('https://openrouter.ai/api/v1/key', { authorization: `Bearer ${key}` })) as {
    data?: { limit?: number | null; limit_remaining?: number | null; limit_reset?: string | null };
  };
  return {
    limit: data?.limit ?? null,
    remaining: data?.limit_remaining ?? null,
    reset: data?.limit_reset ?? null,
  };
}

const KEEP = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'USER', 'SHELL'];
/**
 * What each child may see. The web server needs no credential; the API gets the staging key and
 * nothing inherited that could pick a direct-provider, voice or other route.
 */
export function childEnvs(
  base: NodeJS.ProcessEnv,
  key: string,
  bench: Record<string, string>,
): { api: NodeJS.ProcessEnv; web: NodeJS.ProcessEnv } {
  const kept = Object.fromEntries(
    KEEP.filter((name) => base[name] !== undefined).map((name) => [name, base[name]]),
  );
  return {
    api: { ...kept, ...bench, OPENROUTER_API_KEY: key },
    web: { ...kept, ...bench },
  };
}

export interface Child {
  kill(signal: NodeJS.Signals): unknown;
  on(event: 'exit', listener: (code: number | null) => void): unknown;
}
/**
 * Run the web server once and the API in a loop: the API's reset exit wipes the data folder and
 * starts it again behind the same web server. Either one dying for any other reason ends both, and
 * a stop returns only when both have exited.
 */
export function supervise(o: {
  startWeb: () => Child;
  startApi: () => Child;
  reset: () => void;
  ready: () => Promise<void>;
  killAfterMs?: number;
}): { done: Promise<number>; stop: () => Promise<void> } {
  let stopping = false;
  let finish!: (code: number) => void;
  const done = new Promise<number>((resolveDone) => (finish = resolveDone));
  const alive = new Map<Child, Promise<number | null>>();
  const launch = (start: () => Child, onExit: (code: number | null) => void) => {
    const child = start();
    const exited = new Promise<number | null>((resolveExit) =>
      child.on('exit', (code) => {
        alive.delete(child);
        resolveExit(code);
        onExit(code);
      }),
    );
    alive.set(child, exited);
    return exited;
  };
  const stopAll = async (code: number) => {
    stopping = true;
    const running = [...alive.entries()];
    for (const [child] of running) child.kill('SIGTERM');
    const timer = setTimeout(() => {
      for (const [child] of running) child.kill('SIGKILL');
    }, o.killAfterMs ?? 20_000);
    await Promise.all(running.map(([, exited]) => exited));
    clearTimeout(timer);
    finish(code);
  };
  const api = (): void => {
    const exited = launch(o.startApi, (code) => {
      if (stopping) return;
      if (code === RESET_EXIT_CODE) {
        o.reset();
        api();
      } else void stopAll(code ?? 1);
    });
    void exited;
  };
  launch(o.startWeb, (code) => {
    if (!stopping) void stopAll(code ?? 1);
  });
  api();
  o.ready().catch(() => stopAll(1));
  return { done, stop: () => stopAll(0).then(() => undefined) };
}
