/**
 * The test run's one PostgreSQL server ends with the run: torn down, or killed with no chance to
 * clean up, the run leaves no server running and none of its data on disk.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterEach, expect, it, vi } from 'vitest';
import { failure } from '@handy-os/db/testing';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** A run in miniature: serves the server, asks for it once, and tears down when its input closes. */
const RUN = `
  import { serveRunPostgres } from ${JSON.stringify(fileURLToPath(new URL('./test-postgres.ts', import.meta.url)))};
  const env = {};
  const stop = await serveRunPostgres(env);
  console.log(await (await fetch(env.HANDY_TEST_POSTGRES)).text());
  process.stdin.on('end', async () => {
    await stop();
    process.exit(0);
  });
  process.stdin.resume();
`;

let run: ChildProcess | undefined;
afterEach(() => {
  run?.kill('SIGKILL');
});

async function startRun(): Promise<{ url: string; dataDirectory: string }> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', RUN], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  run = child;
  const line = await new Promise<string>((resolve, reject) => {
    let heard = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      heard += chunk.toString();
      if (heard.includes('\n')) resolve(heard.slice(0, heard.indexOf('\n')));
    });
    child.once('exit', (code) =>
      reject(new Error(`the run exited with ${code} before its server was ready`)),
    );
  });
  const { url } = JSON.parse(line) as { url: string };
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ data_directory: string }>('show data_directory');
    return { url, dataDirectory: rows[0]!.data_directory };
  } finally {
    await client.end();
  }
}

async function expectGone({ url, dataDirectory }: { url: string; dataDirectory: string }): Promise<void> {
  expect(existsSync(dataDirectory)).toBe(false);
  expect(await failure(new Client({ connectionString: url }).connect())).toMatch(/ECONNREFUSED/);
}

it('stops the server and removes its data when the run tears down', async () => {
  const server = await startRun();
  expect(existsSync(server.dataDirectory)).toBe(true);
  const exited = new Promise((resolve) => run!.once('exit', resolve));
  run!.stdin!.end();
  expect(await exited).toBe(0);
  await expectGone(server);
}, 120_000);

it('stops the server and removes its data when the run is killed', async () => {
  const server = await startRun();
  run!.kill('SIGKILL');
  await vi.waitFor(() => expectGone(server), { timeout: 30_000, interval: 250 });
}, 120_000);
