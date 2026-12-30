/**
 * Start the messaging playground from a branch or commit, in its own folder:
 *   pnpm bench:playground --ref <branch|commit> [--port 4396]
 * One foreground process: the bench API listens on 127.0.0.1 only and serves the page, which is built
 * once from the checkout. It plays scripted journeys only: no model key reaches it. Only one runs at a
 * time because the port can be bound once; the server takes that bind before it touches any data.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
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

// A running playground is found before the checkout or the built page it serves is touched; the
// server's own bind remains the lock.
await new Promise<void>((done, fail) => {
  const probe = createServer();
  probe.once('error', (error: NodeJS.ErrnoException) =>
    fail(
      error.code === 'EADDRINUSE'
        ? new Error(`a playground is already running on ${host}:${port}; stop it first`)
        : error,
    ),
  );
  probe.listen({ host, port, exclusive: true }, () => probe.close(() => done()));
});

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
