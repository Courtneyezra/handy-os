/**
 * The deployed seed gives up on a wait instead of hanging the deploy. Twice (30 Dec 2026 and
 * 1 Jan 2027) the staging API's pre-deploy ran migrate and bootstrap, then the seed, which waited on
 * a connection or a lock with no limit, until Railway ended the pre-deploy at 300 s. A real
 * PostgreSQL holds the lock from a second session; PGlite has one session.
 */
import { once } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { ProductionConfig } from '@handy-os/contracts';
import { lockBusinessCapacity, withBusiness } from '@handy-os/db';
import { realPostgres, type RealPostgres } from '@handy-os/db/testing';
import { seedWithinBounds } from './staging-seed';

let t: RealPostgres;
beforeAll(async () => {
  t = await realPostgres();
}, 120_000);
afterAll(() => t.close());
afterEach(() => {
  vi.restoreAllMocks();
});

const config = {
  staging: true,
  businessId: '00000000-0000-4000-8000-000000000010',
  businessSlug: 'staging-demo',
  businessTradingName: 'Invented Demo',
} as ProductionConfig;
const WAIT_MS = 2_000;
const AFTER = '; the deploy goes on without it, and the next deploy runs the seed again';

it('gives up on the capacity lock within its wait, names who held it, and seeds on the next run', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let taken!: () => void;
  const locked = new Promise<void>((resolve) => (taken = resolve));
  // The lock assignRole takes for the contractor role on every seed run.
  const holder = withBusiness(t.db, config, async (scope) => {
    await scope.tx.execute(sql`select set_config('application_name', 'invented-holder', true)`);
    await lockBusinessCapacity(scope);
    taken();
    await released;
  });
  await locked;
  const started = performance.now();
  let outcome: string;
  try {
    outcome = await seedWithinBounds({ ...config, databaseUrl: t.url }, {}, WAIT_MS);
  } finally {
    release();
    await holder;
  }
  const took = performance.now() - started;

  expect(outcome).toBe('gave_up');
  expect(took).toBeGreaterThanOrEqual(WAIT_MS);
  expect(took).toBeLessThan(WAIT_MS * 5);
  expect(log).toHaveBeenCalledTimes(1);
  const line = String(log.mock.calls[0]![0]);
  const said = line.match(
    /^staging seed gave up at step "contractor role" after waiting 2 s for a lock, held by a session in state "idle in transaction", transaction (\d+) s, application "invented-holder"(.*)$/,
  );
  expect(said, line).not.toBeNull();
  // The holder's transaction was open for the whole wait, so a read late in it sees at least a second.
  expect(Number(said![1])).toBeGreaterThanOrEqual(1);
  expect(said![2]).toBe(AFTER);
  expect(line).not.toMatch(/advisory|set_config|days:|00000000-/);
  expect(
    await t.admin('select count(*)::int as count from role_assignments where business_id = $1', [
      config.businessId,
    ]),
  ).toEqual([{ count: 0 }]);

  expect(await seedWithinBounds({ ...config, databaseUrl: t.url }, {}, WAIT_MS)).toBe('seeded');
  expect(
    await t.admin('select role from role_assignments where business_id = $1 order by role', [
      config.businessId,
    ]),
  ).toEqual([{ role: 'contractor' }, { role: 'customer' }, { role: 'operator' }, { role: 'owner' }]);
  expect(log).toHaveBeenCalledTimes(1);
});

it('gives up on a database that accepts the connection and never answers, within its wait', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const sockets: Socket[] = [];
  const silent = createServer((socket) => sockets.push(socket));
  silent.listen(0, '127.0.0.1');
  await once(silent, 'listening');
  const { port } = silent.address() as AddressInfo;
  try {
    const started = performance.now();
    const outcome = await seedWithinBounds(
      { ...config, databaseUrl: `postgres://invented:fixture@127.0.0.1:${port}/staging` },
      {},
      WAIT_MS,
    );
    const took = performance.now() - started;
    expect(outcome).toBe('gave_up');
    expect(took).toBeGreaterThanOrEqual(WAIT_MS);
    expect(took).toBeLessThan(WAIT_MS * 5);
    expect(log.mock.calls).toEqual([
      [`staging seed gave up at step "business" after waiting 2 s for a database connection${AFTER}`],
    ]);
  } finally {
    for (const socket of sockets) socket.destroy();
    silent.close();
  }
});

it('still fails the deploy on any other seed error', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const phoned = {
    ...config,
    databaseUrl: t.url,
    stagingAllowlist: { phones: ['+447700900123'], emails: ['tester@example.invalid'] },
  } as ProductionConfig;
  await expect(
    seedWithinBounds(phoned, { STAGING_TEST_HANDYMAN_PHONE: '+447700900124' }, WAIT_MS),
  ).rejects.toThrow('STAGING_TEST_HANDYMAN_PHONE must be one of STAGING_ALLOWED_PHONES');
  expect(log).not.toHaveBeenCalled();
});
