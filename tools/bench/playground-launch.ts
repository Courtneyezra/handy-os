/**
 * Start the messaging playground from the current checkout, as it stands:
 *   pnpm bench:playground [--port 4396]
 * One foreground process: the bench API listens on 127.0.0.1 only and serves the page, which is built
 * once from the checkout. It plays scripted journeys only: no model key reaches it. Only one runs at a
 * time: the whole launch runs under an operating-system file lock on one per-user file, taken
 * before anything is prepared, covering every port, and released by the system when the process ends.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { playgroundEnv } from './playground';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '4396' },
    folder: { type: 'string' },
  },
});
const repo = resolve(import.meta.dirname, '..', '..');
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port >= 65536)
  throw new Error('--port must be a port from 1024 to 65535');
const host = '127.0.0.1';

const folder = resolve(values.folder ?? join(repo, 'eval-results', 'playground'));
// The build empties its output folder, so that folder must be one the playground owns, never the checkout.
if (repo === folder || repo.startsWith(folder + sep))
  throw new Error('--folder must not be, or hold, the checkout');
const [dataDir, webDir] = [join(folder, 'data'), join(folder, 'web')];
mkdirSync(folder, { recursive: true });
// One playground per computer: `flock -F` runs this same command in place of itself under a lock on one
// fixed per-user file, so the lock belongs to this process and whatever it starts, and the system frees
// it when the last of them is gone. A held lock exits 75.
const lockFile = join(homedir(), '.handy-playground.lock');
// The marker names this launch's own process, so a marker inherited from any other process never matches:
// the re-run under the lock is a child of the process that started it, and nothing else.
if (process.env.BENCH_LOCKED_BY !== `${lockFile}:${process.ppid}`) {
  const locked = spawn(
    'flock',
    ['-n', '-F', '-E', '75', lockFile, process.execPath, ...process.execArgv, ...process.argv.slice(1)],
    {
      stdio: 'inherit',
      env: playgroundEnv(process.env, { BENCH_LOCKED_BY: `${lockFile}:${process.pid}` }),
    },
  );
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const)
    process.on(signal, () => locked.kill(signal));
  const code = await new Promise<number>((done) => locked.on('exit', (c) => done(c ?? 1)));
  if (code === 75) throw new Error(`a playground is already running on this computer; stop it first`);
  process.exit(code);
}
// The playground runs the checkout it is started from, as it stands: nothing is checked out, reset or cleaned.
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: playgroundEnv(process.env, {}) }).trim();
const commit = git('rev-parse', 'HEAD');
const ref = git('branch', '--show-current') || 'a detached commit';
// Tracked or untracked changes mean the commit alone does not say what runs.
const modified = git('status', '--porcelain') !== '';
const launchId = randomUUID();

// Every process started here sees a few shell variables and the bench settings, and no credential.
const env = playgroundEnv(process.env, {
  BENCH_PLAYGROUND: '1',
  BENCH_PERSIST: '1',
  BENCH_DATA_DIR: dataDir,
  BENCH_OUT_DIR: join(folder, 'out'),
  BENCH_WEB_DIR: webDir,
  BENCH_COMMIT: commit,
  BENCH_REF: ref,
  BENCH_MODIFIED: modified ? '1' : '0',
  BENCH_LAUNCH_ID: launchId,
  BENCH_HOST: host,
  BENCH_API_PORT: String(port),
  BENCH_WEB_PORT: String(port),
  BENCH_ORIGIN: `http://${host}:${port}`,
});
// The page is built once, before anything is served.
execFileSync(
  join(repo, 'node_modules', '.bin', 'vite'),
  ['build', '--config', 'tools/bench/vite.config.ts'],
  { cwd: repo, env, stdio: 'inherit' },
);

const child = spawn(join(repo, 'node_modules', '.bin', 'tsx'), ['tools/bench/server.ts'], {
  cwd: repo,
  env,
  stdio: 'inherit',
});
// The server drains and closes its own database on a signal; the launcher passes the signal on and waits.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal));
const exited = new Promise<number>((done) => child.on('exit', (code) => done(code ?? 1)));
for (let i = 0; i < 180; i++) {
  const up = await fetch(`http://${host}:${port}/__bench/fixture`)
    .then((r) => r.json() as Promise<{ launch?: string | null }>)
    .then(
      (body) => body.launch === launchId,
      () => false,
    );
  if (up) {
    console.log(
      `playground: ${ref} at ${commit.slice(0, 9)}${modified ? ' with local changes' : ''} on http://${host}:${port}/chat/`,
    );
    break;
  }
  if ((await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 1000))])) !== null) break;
}
process.exit(await exited);
