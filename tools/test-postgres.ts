/**
 * The test run's one real PostgreSQL server. The run's global setup serves it to the test files
 * through a loopback address in `RUN_POSTGRES`, and starts it only when a file first asks, so a run
 * of PGlite files starts none.
 *
 * The server belongs to an owner process: this file, run on its own. The run holds the owner's
 * standard input open, and the owner stops the server and removes its data when that closes, which
 * happens however the run ends: torn down, interrupted or killed. The owner leads a process group of
 * its own, so a signal to the run's group, such as the check wrapper's final kill, cannot end it
 * before it has cleaned up. It touches nothing the run did not create.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { AddressInfo, Socket } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RUN_POSTGRES, startRunPostgres } from '@handy-os/db/testing';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OWNER = fileURLToPath(import.meta.url);

/**
 * Serves the run's server to its test files; returns what stops the server, if it started.
 * @param dataRoot the folder the server's data goes in.
 */
export async function serveRunPostgres(
  env: NodeJS.ProcessEnv = process.env,
  dataRoot = join(ROOT, 'eval-results', 'postgres'),
): Promise<() => Promise<void>> {
  let owner: ChildProcess | undefined;
  let answer: Promise<string> | undefined;
  const start = () =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', OWNER, dataRoot], {
        cwd: ROOT,
        detached: true,
        // Its errors join the run's own output, which outlives the run where a pipe to it would not.
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      owner = child;
      let heard = '';
      child.stdout!.on('data', (chunk: Buffer) => {
        heard += chunk.toString();
        if (heard.includes('\n')) resolve(heard.slice(0, heard.indexOf('\n')));
      });
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        reject(
          new Error(
            `its owner ended (${signal ?? `exit ${code}`}) before it was ready; its error is in the run's output.`,
          ),
        );
      });
      // Neither the owner nor its pipes keep the run alive: the run ending is what closes them.
      child.unref();
      for (const pipe of [child.stdin, child.stdout]) (pipe as Socket).unref();
    });
  const broker = createServer((_, response) => {
    (answer ??= start()).then(
      (server) => response.end(server),
      (error: Error) => {
        response.statusCode = 500;
        response.end(error.message);
      },
    );
  });
  broker.listen(0, '127.0.0.1');
  await once(broker, 'listening');
  broker.unref();
  env[RUN_POSTGRES] = `http://127.0.0.1:${(broker.address() as AddressInfo).port}/`;

  return async () => {
    broker.close();
    if (!owner || owner.exitCode !== null || owner.signalCode !== null) return;
    owner.ref();
    const ended = once(owner, 'exit');
    owner.stdin!.end();
    await ended;
  };
}

async function own(dataRoot: string): Promise<void> {
  const released = once(process.stdin, 'end');
  process.stdin.resume();
  // The run can end at any moment, closing the pipes this process writes to. A write then fails
  // with EPIPE, which must not stop the cleanup the run's end calls for.
  for (const output of [process.stdout, process.stderr]) output.on('error', () => undefined);
  const server = await startRunPostgres(dataRoot);
  process.stdout.write(`${JSON.stringify({ url: server.url, template: server.template })}\n`);
  await released;
  await server.stop();
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await own(process.argv[2]!);
}
