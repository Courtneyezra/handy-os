/**
 * Start the messaging playground from a branch or commit, in its own folder:
 *   pnpm bench:playground --ref <branch|commit> [--port 4396]
 * One process: the bench API listens on this machine's Tailscale address and serves the page, which
 * is built once from the checkout. It plays scripted journeys only: no model key reaches it, and it
 * refuses to start beside one. That process takes the one-playground lock itself and frees it when it
 * ends; the launcher only builds, starts it and waits.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  checkoutRef,
  lockHolder,
  releaseLock,
  supervise,
  takeLock,
  whenGroupGone,
  type Child,
} from './playground';

const { values } = parseArgs({
  options: {
    ref: { type: 'string', default: 'main' },
    port: { type: 'string', default: '4396' },
    folder: { type: 'string' },
  },
});
const repo = resolve(import.meta.dirname, '..', '..');
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port >= 65536)
  throw new Error('--port must be a port from 1024 to 65535');
// Only an address Tailscale reports for this machine may be listened on (loopback needs no report).
const asked = process.env.BENCH_TAILSCALE_ADDR;
const loopback = asked === '127.0.0.1';
const tailnet = loopback
  ? [asked]
  : execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const host = asked ?? tailnet[0]!;
if (!tailnet.includes(host))
  throw new Error('BENCH_TAILSCALE_ADDR is not an address Tailscale reports for this machine');

const lockFile = process.env.BENCH_LOCK_FILE ?? join(homedir(), '.handy-playground.lock');
// A second launch is refused before it can touch the checkout or the built page the first is using:
// this launcher holds its own claim for its whole life, and the serving process holds the real lock.
const running = lockHolder(lockFile);
if (running) throw new Error(`a playground is already running (process ${running}); stop it first`);
takeLock(`${lockFile}.launch`);
process.on('exit', () => releaseLock(`${lockFile}.launch`));

const folder = resolve(values.folder ?? join(repo, 'eval-results', 'playground'));
const [checkout, dataDir, webDir] = [join(folder, 'src'), join(folder, 'data'), join(folder, 'web')];
mkdirSync(folder, { recursive: true });
const commit = checkoutRef(repo, values.ref!, checkout);
if (!existsSync(join(checkout, 'node_modules')))
  execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], {
    cwd: checkout,
    stdio: 'inherit',
  });

// The process sees a few shell variables and the bench settings, and no model key.
const env: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    ['PATH', 'HOME', 'LANG', 'TERM', 'TMPDIR'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])),
  ),
  BENCH_PLAYGROUND: '1',
  BENCH_PERSIST: '1',
  BENCH_DATA_DIR: dataDir,
  BENCH_OUT_DIR: join(folder, 'out'),
  BENCH_WEB_DIR: webDir,
  BENCH_LOCK_FILE: lockFile,
  BENCH_COMMIT: commit,
  BENCH_REF: values.ref!,
  BENCH_TAILSCALE_ADDR: host,
  BENCH_HOST: host,
  BENCH_API_PORT: String(port),
  BENCH_WEB_PORT: String(port),
  BENCH_ORIGIN: `http://${host}:${port}`,
  ...Object.fromEntries(
    ['BENCH_ALLOWED_HOST', 'BENCH_HTTPS_ORIGIN'].flatMap((k) =>
      process.env[k] ? [[k, process.env[k]!]] : [],
    ),
  ),
};
// The page is built once, before anything is served.
execFileSync(
  join(checkout, 'node_modules', '.bin', 'vite'),
  ['build', '--config', 'tools/bench/vite.config.ts'],
  { cwd: checkout, env, stdio: 'inherit' },
);

// The child leads its own process group, so the wait below covers the processes under it.
const run = (): Child => {
  const child = spawn(join(checkout, 'node_modules', '.bin', 'tsx'), ['tools/bench/server.ts'], {
    cwd: checkout,
    env,
    stdio: 'inherit',
    detached: true,
  });
  return {
    // Only the leader is signalled: the server closes its own PostgreSQL after it has drained, so the
    // database must not get the SIGTERM too (tsx passes it on to the server).
    kill: (signal) => {
      try {
        process.kill(child.pid!, signal);
      } catch {
        // already gone
      }
    },
    // The server drains after SIGTERM in a process under tsx, so the child has stopped only when its whole group has.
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
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const)
  process.on(signal, () => void supervisor.stop());
process.exit(await supervisor.done);
