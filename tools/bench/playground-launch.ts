/**
 * Start the messaging playground from a branch or commit, in its own folder:
 *   pnpm bench:playground --ref <branch|commit> [--port 4396]
 * One process: the bench API listens on this machine's Tailscale address and serves the page, which
 * is built once from the checkout. The staging model key goes from the Railway sign-in into that
 * process's environment only. One playground runs at a time: a second launch is refused while the
 * first runs.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkoutRef, readStagingKey, supervise, takeLock, whenGroupGone, type Child } from './playground';

const { values } = parseArgs({
  options: {
    ref: { type: 'string', default: 'main' },
    port: { type: 'string', default: '4396' },
    'month-gbp': { type: 'string', default: '100' },
  },
});
const repo = resolve(import.meta.dirname, '..', '..');
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port >= 65536)
  throw new Error('--port must be a port from 1024 to 65535');
const monthGbp = Number(values['month-gbp']);
if (!Number.isFinite(monthGbp) || monthGbp < 0 || monthGbp > 100)
  throw new Error('--month-gbp must be a number of pounds from 0 to the approved £100');
// Only an address Tailscale reports for this machine may be listened on.
const tailnet = execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const host = process.env.BENCH_TAILSCALE_ADDR ?? tailnet[0]!;
if (!tailnet.includes(host))
  throw new Error('BENCH_TAILSCALE_ADDR is not an address Tailscale reports for this machine');

const folder = resolve(repo, 'eval-results', 'playground');
const [checkout, dataDir, webDir] = [join(folder, 'src'), join(folder, 'data'), join(folder, 'web')];
mkdirSync(folder, { recursive: true });
// One playground per machine, whichever worktree starts it.
const lockFile = join(homedir(), '.handy-playground.lock');
takeLock(lockFile);
const commit = checkoutRef(repo, values.ref!, checkout);
if (!existsSync(join(checkout, 'node_modules')))
  execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], {
    cwd: checkout,
    stdio: 'inherit',
  });

// The process sees only what it needs: a few shell variables, the bench settings and the staging key, with no inherited route.
const env: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    ['PATH', 'HOME', 'LANG', 'TERM', 'TMPDIR'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])),
  ),
  BENCH_PLAYGROUND: '1',
  BENCH_PERSIST: '1',
  BENCH_DATA_DIR: dataDir,
  BENCH_OUT_DIR: join(folder, 'out'),
  BENCH_WEB_DIR: webDir,
  BENCH_COMMIT: commit,
  BENCH_REF: values.ref!,
  BENCH_TAILSCALE_ADDR: host,
  BENCH_HOST: host,
  BENCH_API_PORT: String(port),
  BENCH_WEB_PORT: String(port),
  BENCH_ORIGIN: `http://${host}:${port}`,
  BENCH_MONTH_CAP_GBP: String(monthGbp),
  BENCH_MAX_DAY_GBP: String(monthGbp / 5),
  BENCH_CAP_GBP: String(monthGbp / 5),
  ...Object.fromEntries(
    ['BENCH_ALLOWED_HOST', 'BENCH_HTTPS_ORIGIN'].flatMap((k) =>
      process.env[k] ? [[k, process.env[k]!]] : [],
    ),
  ),
};
// The page is built once, before anything is served; the key is not needed for it.
execFileSync(
  join(checkout, 'node_modules', '.bin', 'vite'),
  ['build', '--config', 'tools/bench/vite.config.ts'],
  { cwd: checkout, env, stdio: 'inherit' },
);
env.OPENROUTER_API_KEY = readStagingKey();

// The child leads its own process group, so the wait below covers the processes under it.
const run = (): Child => {
  const child = spawn(join(checkout, 'node_modules', '.bin', 'tsx'), ['tools/bench/server.ts'], {
    cwd: checkout,
    env,
    stdio: 'inherit',
    detached: true,
  });
  return {
    // Only the leader is signalled: the API closes its own PostgreSQL after it has drained, so the
    // database must not get the SIGTERM too (tsx passes it on to the server).
    kill: (signal) => {
      try {
        process.kill(child.pid!, signal);
      } catch {
        // already gone
      }
    },
    // The API drains after SIGTERM in a process under tsx, so the child has stopped only when its whole group has.
    on: (event, listener) =>
      child.on(event, (code) => void whenGroupGone(child.pid!).then(() => listener(code))),
  };
};
const up = async (url: string) => {
  for (let i = 0; i < 180; i++, await new Promise((r) => setTimeout(r, 1000)))
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
  throw new Error(`${url} did not come up`);
};
const supervisor = supervise({
  start: run,
  ready: async () => {
    await up(`http://${host}:${port}/__bench/fixture`);
    console.log(`playground: ${values.ref} at ${commit.slice(0, 9)} on http://${host}:${port}/chat/`);
  },
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void supervisor.stop());
const code = await supervisor.done;
rmSync(lockFile, { force: true });
process.exit(code);
