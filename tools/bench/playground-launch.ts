/**
 * Start the messaging playground from a branch or commit, in its own folder:
 *   pnpm bench:playground --ref <branch|commit> [--port 4396]
 * One foreground process: the bench API listens on 127.0.0.1 only and serves the page, which is built
 * once from the checkout. It plays scripted journeys only: no model key reaches it. Only one runs at a
 * time: the whole launch runs under an operating-system file lock on one per-user file, taken
 * before anything is prepared, covering every port, and released by the system when the process ends.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkoutRef } from './playground';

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
const host = '127.0.0.1';

const folder = resolve(values.folder ?? join(repo, 'eval-results', 'playground'));
const [checkout, dataDir, webDir] = [join(folder, 'src'), join(folder, 'data'), join(folder, 'web')];
mkdirSync(folder, { recursive: true });
// One playground per computer: `flock -F` runs this same command in place of itself under a lock on one
// fixed per-user file, so the lock belongs to this process and whatever it starts, and the system frees
// it when the last of them is gone. A held lock exits 75.
const lockFile =
  process.env.BENCH_LOCK_FILE ??
  join(
    process.env.XDG_RUNTIME_DIR || homedir(),
    process.env.XDG_RUNTIME_DIR ? 'handy-playground.lock' : '.handy-playground.lock',
  );
if (process.env.BENCH_LOCKED_BY !== lockFile) {
  const locked = spawn(
    'flock',
    ['-n', '-F', '-E', '75', lockFile, process.execPath, ...process.execArgv, ...process.argv.slice(1)],
    { stdio: 'inherit', env: { ...process.env, BENCH_LOCKED_BY: lockFile } },
  );
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const)
    process.on(signal, () => locked.kill(signal));
  const code = await new Promise<number>((done) => locked.on('exit', (c) => done(c ?? 1)));
  if (code === 75) throw new Error(`a playground is already running on this computer; stop it first`);
  process.exit(code);
}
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
  BENCH_COMMIT: commit,
  BENCH_REF: values.ref!,
  BENCH_HOST: host,
  BENCH_API_PORT: String(port),
  BENCH_WEB_PORT: String(port),
  BENCH_ORIGIN: `http://${host}:${port}`,
};
// The page is built once, before anything is served.
execFileSync(
  join(checkout, 'node_modules', '.bin', 'vite'),
  ['build', '--config', 'tools/bench/vite.config.ts'],
  { cwd: checkout, env, stdio: 'inherit' },
);

const child = spawn(join(checkout, 'node_modules', '.bin', 'tsx'), ['tools/bench/server.ts'], {
  cwd: checkout,
  env,
  stdio: 'inherit',
});
// The server drains and closes its own database on a signal; the launcher passes the signal on and waits.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal));
const exited = new Promise<number>((done) => child.on('exit', (code) => done(code ?? 1)));
for (let i = 0; i < 180; i++) {
  const up = await fetch(`http://${host}:${port}/__bench/fixture`).then(
    (r) => r.ok,
    () => false,
  );
  if (up) {
    console.log(`playground: ${values.ref} at ${commit.slice(0, 9)} on http://${host}:${port}/chat/`);
    break;
  }
  if ((await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 1000))])) !== null) break;
}
process.exit(await exited);
