/**
 * Start the messaging playground from a branch or commit, in its own folder:
 *   pnpm bench:playground --ref <branch|commit> [--api-port 4395] [--web-port 4396]
 * It listens on loopback (the API) and on this machine's Tailscale address (the page). The staging
 * model key goes from the Railway sign-in into the API's environment only. One playground runs at a
 * time: a second launch is refused while the first runs.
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
    'api-port': { type: 'string', default: '4395' },
    'web-port': { type: 'string', default: '4396' },
    'month-gbp': { type: 'string', default: '100' },
  },
});
const repo = resolve(import.meta.dirname, '..', '..');
const [apiPort, webPort] = [Number(values['api-port']), Number(values['web-port'])];
if (![apiPort, webPort].every((p) => Number.isInteger(p) && p >= 1024 && p < 65536) || apiPort === webPort)
  throw new Error('the API and web ports must be two different ports from 1024 to 65535');
const monthGbp = Number(values['month-gbp']);
if (!Number.isFinite(monthGbp) || monthGbp < 0 || monthGbp > 100)
  throw new Error('--month-gbp must be a number of pounds from 0 to the approved £100');
// Only an address Tailscale reports for this machine may be listened on.
const tailnet = execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const host = process.env.BENCH_TAILSCALE_ADDR ?? tailnet[0]!;
if (!tailnet.includes(host))
  throw new Error('BENCH_TAILSCALE_ADDR is not an address Tailscale reports for this machine');

const folder = resolve(repo, 'eval-results', 'playground');
const [checkout, dataDir] = [join(folder, 'src'), join(folder, 'data')];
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

const bench = {
  BENCH_PLAYGROUND: '1',
  BENCH_PERSIST: '1',
  BENCH_DATA_DIR: dataDir,
  BENCH_OUT_DIR: join(folder, 'out'),
  BENCH_COMMIT: commit,
  BENCH_REF: values.ref!,
  BENCH_TAILSCALE_ADDR: host,
  BENCH_API_PORT: String(apiPort),
  BENCH_WEB_PORT: String(webPort),
  BENCH_ORIGIN: `http://${host}:${webPort}`,
  BENCH_MONTH_CAP_GBP: String(monthGbp),
  BENCH_MAX_DAY_GBP: String(monthGbp / 5),
  BENCH_CAP_GBP: String(monthGbp / 5),
  ...Object.fromEntries(
    ['BENCH_ALLOWED_HOST', 'BENCH_HTTPS_ORIGIN'].flatMap((k) =>
      process.env[k] ? [[k, process.env[k]!]] : [],
    ),
  ),
};
// Each child sees only what it needs: the page no credential, the API the staging key and no inherited route.
const base = Object.fromEntries(
  ['PATH', 'HOME', 'LANG', 'TERM', 'TMPDIR'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])),
);
const env = {
  web: { ...base, ...bench, BENCH_HOST: host },
  api: { ...base, ...bench, BENCH_HOST: '127.0.0.1', OPENROUTER_API_KEY: readStagingKey() },
};
// Each child leads its own process group, so the wait below covers the processes under it.
const run = (bin: string, args: string[], childEnv: NodeJS.ProcessEnv): Child => {
  const child = spawn(join(checkout, 'node_modules', '.bin', bin), args, {
    cwd: checkout,
    env: childEnv,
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
  startWeb: () => run('vite', ['--config', 'tools/bench/vite.config.ts'], env.web),
  startApi: () => run('tsx', ['tools/bench/server.ts'], env.api),
  ready: async () => {
    await up(`http://127.0.0.1:${apiPort}/__bench/fixture`);
    await up(`http://${host}:${webPort}/__bench/fixture`);
    console.log(`playground: ${values.ref} at ${commit.slice(0, 9)} on http://${host}:${webPort}/chat/`);
  },
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void supervisor.stop());
const code = await supervisor.done;
rmSync(lockFile, { force: true });
process.exit(code);
