/**
 * Start the messaging playground from the current checkout, as it stands:
 *   pnpm bench:playground [--port 4396]
 * Run by playground.sh under an operating-system lock this very process holds until it ends. The
 * launcher prepares its own marked folder, builds the page once into it, then becomes the bench
 * server: one process answers, drains on SIGTERM or SIGINT, and frees the lock. It plays
 * scripted journeys only: no model key reaches it.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { claimFolder, playgroundEnv } from './playground';
import { cleanupPlayground } from './playground-database';

const { values } = parseArgs({
  options: { port: { type: 'string', default: '4396' }, folder: { type: 'string' } },
});
const repo = resolve(import.meta.dirname, '..', '..');
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port >= 65536)
  throw new Error('--port must be a port from 1024 to 65535');
const host = '127.0.0.1';
const folder = claimFolder(values.folder ?? join(repo, 'eval-results', 'playground'), repo);

// This process and what it starts see a few shell variables and the bench settings, and no credential.
const cleanEnv = (settings: Record<string, string>) => playgroundEnv(process.env, settings);
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: cleanEnv({}) }).trim();
const commit = git('rev-parse', 'HEAD');
const ref = git('branch', '--show-current') || 'a detached commit';
// Tracked or untracked changes mean the commit alone does not say what runs.
const modified = git('status', '--porcelain') !== '';
const launchId = randomUUID();
const settings = {
  BENCH_PLAYGROUND: '1',
  BENCH_OUT_DIR: join(folder, 'out'),
  BENCH_WEB_DIR: join(folder, 'web'),
  BENCH_COMMIT: commit,
  BENCH_REF: ref,
  BENCH_MODIFIED: modified ? '1' : '0',
  BENCH_LAUNCH_ID: launchId,
  BENCH_HOST: host,
  BENCH_API_PORT: String(port),
  BENCH_WEB_PORT: String(port),
  BENCH_ORIGIN: `http://${host}:${port}`,
};
execFileSync(
  join(repo, 'node_modules', '.bin', 'vite'),
  ['build', '--config', 'tools/bench/vite.config.ts'],
  { cwd: repo, env: cleanEnv(settings), stdio: 'inherit' },
);

// The server reads its settings, and parses the command line, when it loads, so this process takes exactly
// the clean environment.
// Captured first: once the variables are unset there is nothing left to copy.
const serverEnv = cleanEnv({
  ...settings,
  // The address of the PostgreSQL server the playground makes its database on; the page build never sees it.
  ...(process.env.BENCH_POSTGRES_URL ? { BENCH_POSTGRES_URL: process.env.BENCH_POSTGRES_URL } : {}),
});
for (const key of Object.keys(process.env)) delete process.env[key];
Object.assign(process.env, serverEnv);
process.argv.splice(2);
try {
  await import('./server.ts');
  const answered = await fetch(`http://${host}:${port}/__bench/fixture`, {
    signal: AbortSignal.timeout(10_000),
  })
    .then((r) => r.json() as Promise<{ launch?: string | null }>)
    .then((body) => body.launch === launchId);
  if (!answered) throw new Error(`${host}:${port} is not answering as this launch`);
  console.log(
    `playground: ${ref} at ${commit.slice(0, 9)}${modified ? ' with local changes' : ''} on http://${host}:${port}/chat/`,
  );
} catch (error) {
  // The database's own start handler is the one SIGTERM listener before the server has its stop handler: nothing else will drop the database then, so the one cleanup runs here; after it, the server's drain does.
  console.error(`playground: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
  if (process.listenerCount('SIGTERM') <= 1) {
    await cleanupPlayground().catch(() => undefined);
    process.exit(1);
  }
  process.kill(process.pid, 'SIGTERM');
  await new Promise(() => undefined);
}
