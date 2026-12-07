/**
 * Start the routing sidecar, ask it what production asks, and fail on anything it writes to stderr.
 *
 * Production files every stderr line of a service at error level, and the error sweep
 * (docs/error-sweep.md) found Node's DEP0190 warning there on every start of the sidecar:
 * vroom-express ran the solver through a shell. Railway's health probe at each start is the
 * sidecar's first solve, so the check makes that probe first, then sends each recorded problem
 * and expects the recorded answer, so a build that answers differently fails here as well.
 *
 *   node tools/vroom-check.mjs <sidecar url> <fixture.json>... -- <command that runs the sidecar>
 *
 * The command runs in the foreground and stops on SIGTERM (`docker run --init` for the image).
 */
import { deepStrictEqual } from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

const split = process.argv.indexOf('--');
const [base, ...fixtures] = process.argv.slice(2, split === -1 ? undefined : split);
const command = split === -1 ? [] : process.argv.slice(split + 1);
if (!base || fixtures.length === 0 || command.length === 0) {
  console.error('usage: node tools/vroom-check.mjs <sidecar url> <fixture.json>... -- <command>');
  process.exit(2);
}
const url = new URL(base);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
  console.error(`refusing ${url.hostname}: check only a sidecar this script starts on this machine`);
  process.exit(2);
}

const sidecar = spawn(command[0], command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
let stdout = '';
let stderr = '';
sidecar.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
sidecar.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
const closed = once(sidecar, 'close');

/** vroom-express prints this once its port is open; it is the only sign that it is ready. */
async function listening() {
  while (!stdout.includes('vroom-express listening on port')) {
    const [event] = await Promise.race([
      once(sidecar.stdout, 'data').then(() => ['data']),
      closed.then(() => ['close']),
    ]);
    if (event === 'close') throw new Error(`the sidecar exited before it listened\n${stdout}${stderr}`);
  }
}

/** The solve's own timings differ on every run; everything else is the recorded answer. */
function withoutTimings(answer) {
  const summary = { ...answer.summary };
  delete summary.computing_times;
  return { ...answer, summary };
}

let failed = false;
try {
  await listening();
  const health = await globalThis.fetch(new URL('health', url));
  if (health.status !== 200) throw new Error(`GET /health answered ${health.status}`);
  for (const path of fixtures) {
    for (const exchange of JSON.parse(readFileSync(path, 'utf8')).exchanges) {
      const response = await globalThis.fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(exchange.request),
      });
      const answer = await response.json();
      if (response.status !== 200) throw new Error(`${exchange.name}: answered ${response.status}`);
      deepStrictEqual(withoutTimings(answer), withoutTimings(exchange.response), exchange.name);
      console.log(`${path} ${exchange.name}: the recorded answer`);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  failed = true;
} finally {
  sidecar.kill('SIGTERM');
  await closed;
}

if (stderr !== '') {
  console.error(`the sidecar wrote to stderr, which production logs at error level:\n${stderr}`);
  failed = true;
} else if (!failed) {
  console.log(
    'the sidecar started, answered its health check and every recorded problem, and wrote nothing to stderr',
  );
}
process.exit(failed ? 1 : 0);
