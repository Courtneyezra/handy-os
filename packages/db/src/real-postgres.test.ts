/**
 * The disposable real PostgreSQL starts when another listener takes the port it probed, and a start
 * that fails says why. A conversation in the evaluation harness gate, which plays four at once,
 * stopped before its first turn with only "main: undefined" while its database started.
 */
import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { freeLoopbackPort, realPostgres, START_ATTEMPTS } from './real-postgres';

let holder: Server;
let taken: number;
beforeAll(async () => {
  holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
  taken = (holder.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise((resolve) => holder.close(resolve));
});

it('starts on a fresh port when another listener takes the probed one first', async () => {
  let probes = 0;
  const t = await realPostgres('handy_test', () =>
    probes++ === 0 ? Promise.resolve(taken) : freeLoopbackPort(),
  );
  try {
    expect(probes).toBe(2);
    expect(new URL(t.url).port).not.toBe(String(taken));
    expect(await t.admin('select current_database() as name')).toEqual([{ name: 'handy_test' }]);
  } finally {
    await t.close();
  }
}, 120_000);

it('says which port it lost and gives the server’s own words when every attempt loses it', async () => {
  // Not `rejects.toThrow`: it passes when the promise rejects with no value, which is the failure.
  const failure: unknown = await realPostgres('handy_test', () => Promise.resolve(taken)).then(
    async (t) => t.close(),
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  const { message } = failure as Error;
  expect(message).toContain(
    `could not start on port ${taken} (attempt ${START_ATTEMPTS} of ${START_ATTEMPTS})`,
  );
  expect(message).toContain('Address already in use');
}, 120_000);
