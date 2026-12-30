/**
 * The test run's one PostgreSQL server ends with the run: torn down, or killed with no chance to
 * clean up, before or after the server is ready, the run leaves no server running and none of its
 * data on disk.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { failure } from '@handy-os/db/testing';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * A run in miniature: serves the server and asks for it once. With ANSWER it prints the server's
 * answer; without, it prints `starting` as soon as the server's data folder appears. It tears down
 * when its input closes.
 */
const RUN = `
  import { readdirSync } from 'node:fs';
  import { setTimeout } from 'node:timers/promises';
  import { serveRunPostgres } from ${JSON.stringify(fileURLToPath(new URL('./test-postgres.ts', import.meta.url)))};
  const env = {};
  const stop = await serveRunPostgres(env, process.env.DATA_ROOT);
  const answer = fetch(env.HANDY_TEST_POSTGRES).then((response) => response.text());
  if (process.env.ANSWER) console.log(await answer);
  else {
    while (readdirSync(process.env.DATA_ROOT).length === 0) await setTimeout(50);
    console.log('starting');
  }
  process.stdin.on('end', async () => {
    await stop();
    process.exit(0);
  });
  process.stdin.resume();
`;

let dataRoot: string;
let run: ChildProcess | undefined;
beforeEach(async () => {
  const parent = join(ROOT, 'eval-results');
  await mkdir(parent, { recursive: true });
  dataRoot = await mkdtemp(join(parent, 'run-postgres-test-'));
});
afterEach(async () => {
  run?.kill('SIGKILL');
  await rm(dataRoot, { recursive: true, force: true });
});

/** Starts a run and returns the first line it prints. */
async function startRun(answer: boolean): Promise<string> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', RUN], {
    cwd: ROOT,
    env: { ...process.env, DATA_ROOT: dataRoot, ANSWER: answer ? '1' : '' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  run = child;
  return new Promise<string>((resolve, reject) => {
    let heard = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      heard += chunk.toString();
      if (heard.includes('\n')) resolve(heard.slice(0, heard.indexOf('\n')));
    });
    child.once('exit', (code) => reject(new Error(`the run exited with ${code} before it spoke`)));
  });
}

/** Whether any process, the server, its setup or its owner, still names the run's data folder. */
function anyProcessUses(folder: string): boolean {
  const table = spawnSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8' }).stdout;
  return table.split('\n').some((command) => command.includes(folder));
}

async function expectNothingLeft(url?: string): Promise<void> {
  expect(await readdir(dataRoot)).toEqual([]);
  expect(anyProcessUses(dataRoot)).toBe(false);
  if (url) expect(await failure(new Client({ connectionString: url }).connect())).toMatch(/ECONNREFUSED/);
}

it('stops the server and removes its data when the run tears down', async () => {
  const { url } = JSON.parse(await startRun(true)) as { url: string };
  expect(await readdir(dataRoot)).toHaveLength(1);
  const exited = new Promise((resolve) => run!.once('exit', resolve));
  run!.stdin!.end();
  expect(await exited).toBe(0);
  await expectNothingLeft(url);
}, 120_000);

it('stops the server and removes its data when the run is killed', async () => {
  const { url } = JSON.parse(await startRun(true)) as { url: string };
  run!.kill('SIGKILL');
  await vi.waitFor(() => expectNothingLeft(url), { timeout: 30_000, interval: 250 });
}, 120_000);

it('removes the data of a server still starting when the run is killed', async () => {
  expect(await startRun(false)).toBe('starting');
  run!.kill('SIGKILL');
  await vi.waitFor(() => expectNothingLeft(), { timeout: 60_000, interval: 250 });
}, 120_000);
