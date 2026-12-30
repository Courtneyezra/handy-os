/**
 * The playground's rules, kept apart from the servers so a test can play each one: the one bind it
 * holds, when it stops for idleness, which checkout it runs and which page it serves. The launcher
 * (playground-launch.ts) and the bench server use them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { extname, join, resolve, sep } from 'node:path';

export const IDLE_STOP_MS = 2 * 60 * 60 * 1000;

/**
 * The playground's one instance: it binds loopback exclusively, and a bind that fails because the
 * port is taken means another playground runs. Requests wait with a 503 until `serveWith` hands the
 * server its handler, so the bind can be taken before the database is touched.
 */
export function claimPort(
  host: string,
  port: number,
): Promise<{ serveWith: (fetch: (request: Request) => Promise<Response>) => Server }> {
  let handle = getRequestListener(async () => new Response('starting', { status: 503 }));
  const server = createServer((req, res) => void handle(req, res));
  return new Promise((done, fail) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      fail(
        error.code === 'EADDRINUSE'
          ? new Error(`a playground is already running on ${host}:${port}; stop it first`)
          : error,
      ),
    );
    server.listen({ host, port, exclusive: true }, () =>
      done({
        serveWith: (fetch) => {
          handle = getRequestListener(fetch);
          return server;
        },
      }),
    );
  });
}

/** The database process a launch started itself, as the launch recorded it from its own child. */
export interface OwnedDatabase {
  pid: number | undefined;
  /** True while this launch's child has neither exited nor been signalled. */
  running: () => boolean;
  kill: (signal: NodeJS.Signals) => boolean;
}

/**
 * Force-stops the database this launch started, once the time to close it cleanly has run out. It
 * signals only the child the launch recorded, and only after the data folder's own pid file confirms
 * that child's number and this folder; if any of that cannot be shown it kills nothing and says why.
 * The kept data recovers from its log on the next start.
 */
export function forceStopOwnDatabase(
  owned: OwnedDatabase,
  dataDir: string,
): { killed: boolean; why: string } {
  if (!owned.pid || !owned.running())
    return { killed: false, why: 'the database is not a running child of this launch' };
  let file: string[];
  try {
    file = readFileSync(join(dataDir, 'postmaster.pid'), 'utf8').split('\n');
  } catch {
    return { killed: false, why: 'the database folder has no pid file' };
  }
  if (Number(file[0]) !== owned.pid) return { killed: false, why: 'the pid file names another process' };
  if (!file[1] || realpathSync(file[1]) !== realpathSync(dataDir))
    return { killed: false, why: 'the pid file names another data folder' };
  return owned.kill('SIGKILL')
    ? { killed: true, why: 'killed' }
    : { killed: false, why: 'the database could not be signalled' };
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
