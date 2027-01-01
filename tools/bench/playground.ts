/**
 * The playground's rules, kept apart from the servers so a test can play each one: the one bind it
 * holds, when it stops for idleness, which checkout it runs and which page it serves. The launcher
 * (playground-launch.ts) and the bench server use them.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { dirname, extname, join, resolve, sep } from 'node:path';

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

/** The shell variables the playground's processes may see; everything else, credentials included, is dropped. */
const SHELL_VARIABLES = ['PATH', 'HOME', 'LANG', 'TERM', 'TMPDIR'] as const;
/** The environment for every process the launcher starts: a few shell variables and the bench's own settings. */
export function playgroundEnv(
  source: NodeJS.ProcessEnv,
  settings: Record<string, string>,
): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(SHELL_VARIABLES.flatMap((k) => (source[k] ? [[k, source[k]!]] : []))),
    ...settings,
  };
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
/** The addresses the real web app answers for a party the desk wrote to. */
export const APP_PAGE =
  /^\/(?:quote|pick-a-day|landlord-recap|landlord)\/[^/]+\/?$|^\/my-homes(?:\/[^/]+){0,2}\/?$/;

/**
 * The page the launcher built once, served by the API process itself. Only the page's own paths
 * (`/chat/…`, `/assets/…`) are answered, so no API route is shadowed; null for anything else or for
 * a file that is not under the built folder.
 */
export function builtPage(dir: string, pathname: string): Response | null {
  // A page the desk links to (price, day pick, landlord link, a landlord's own pages) is the real app's, opened on its address.
  if (APP_PAGE.test(pathname)) pathname = '/index.html';
  if (!pathname.startsWith('/chat/') && !pathname.startsWith('/assets/') && pathname !== '/index.html')
    return null;
  const root = resolve(dir);
  const file = resolve(root, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
  if (!file.startsWith(`${root}${sep}`) || !existsSync(file) || !statSync(file).isFile()) return null;
  const bytes = readFileSync(file);
  // The bench page loads the Desk in a frame on open; the playground does not serve it, so the frame starts empty, and the page carries the flag that hides what calls routes it does not serve.
  const body =
    extname(file) === '.html'
      ? bytes
          .toString('utf8')
          .replace('src="/desk"', 'src="about:blank"')
          .replace('<html', '<html data-playground="1"')
      : bytes;
  return new Response(body, {
    headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' },
  });
}

/** The file that says a folder was made by the playground, and so may be built into and emptied. */
export const OWNER_MARK = '.handy-playground-owned';
/**
 * The folder the playground builds, keeps its data and writes its evidence in. It creates and marks a
 * new one itself. An existing folder without the mark is refused and never touched, and so is one that
 * is or holds the checkout, so nothing the playground empties can lie outside a folder it made. Returns
 * the folder's real path.
 */
export function claimFolder(wanted: string, checkout: string): string {
  const folder = resolve(wanted);
  if (!existsSync(folder)) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, OWNER_MARK), 'made by the Handy playground\n');
    return realpathSync(folder);
  }
  const repo = realpathSync(checkout);
  const real = realpathSync(folder);
  if (real === repo || repo.startsWith(real + sep))
    throw new Error(`${folder} is or holds the checkout; choose another --folder`);
  if (!lstatSync(folder).isDirectory() || !existsSync(join(real, OWNER_MARK)))
    throw new Error(`${folder} exists and was not made by the playground; it is left untouched`);
  for (const name of readdirSync(real))
    if (lstatSync(join(real, name)).isSymbolicLink())
      throw new Error(`${join(real, name)} is a link; the playground builds only inside its own folder`);
  return real;
}

/**
 * Where the page build writes: its output folder and Vite's cache, both inside the marked folder the
 * output folder sits in. A path is joined, never built as a URL, so a folder name with spaces stays
 * as it is on disk. Refused unless the folder carries the playground's mark.
 */
export function buildPaths(webDir: string): { outDir: string; cacheDir: string } {
  const outDir = resolve(webDir);
  const folder = dirname(outDir);
  if (!existsSync(join(folder, OWNER_MARK)))
    throw new Error(`${folder} was not made by the playground; the build writes nowhere in it`);
  return { outDir, cacheDir: join(folder, 'cache') };
}
