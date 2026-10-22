/**
 * Re-record the routing sidecar's answers in a fixture of recorded exchanges: post each exchange's
 * request to a running vroom-express and keep what it answered, verbatim. The requests are the
 * tests' own problems, matrix indices and seconds only. Only a sidecar on this machine is asked.
 * How to run one without Docker: deploy/vroom/README.md.
 *
 *   node tools/vroom-record.mjs <sidecar url> <fixture.json>...
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const [base, ...fixtures] = process.argv.slice(2);
if (!base || fixtures.length === 0) {
  console.error('usage: node tools/vroom-record.mjs <sidecar url> <fixture.json>...');
  process.exit(2);
}
const url = new URL(base);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
  console.error(`refusing ${url.hostname}: record only from a sidecar on this machine`);
  process.exit(2);
}

const recordedOn = new Date().toISOString().slice(0, 10);
for (const path of fixtures) {
  const fixture = JSON.parse(readFileSync(path, 'utf8'));
  for (const exchange of fixture.exchanges) {
    const response = await globalThis.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(exchange.request),
    });
    const answer = await response.json();
    if (!response.ok || answer.code !== 0)
      throw new Error(
        `${path} ${exchange.name}: the sidecar answered ${response.status} ${JSON.stringify(answer)}`,
      );
    exchange.response = answer;
  }
  fixture.recorded_on = recordedOn;
  writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`${path}: ${fixture.exchanges.length} exchanges recorded`);
}
