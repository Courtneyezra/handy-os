import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from './client';
import { appendEvent } from './events';
import { enqueueJob } from './queue';
import { parties } from './schema';
import { createTestDatabase, failure, snapshotTestDatabase, seedTestBusinesses } from './testing';

it('restores fixture rows without retaining changes or disabling production guards', async () => {
  const t = await createTestDatabase();
  try {
    const seeded = await seedTestBusinesses(t.db);
    const events = await t.admin('select * from events order by seq');
    const reset = await snapshotTestDatabase(t);
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = randomUUID();
      await withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx.insert(parties).values({
          id,
          businessId: scope.businessId,
          kind: 'person',
          displayName: 'Test Person',
          createdFrom: 'staff',
        });
        await appendEvent(scope, {
          type: 'party.created',
          subjectId: id,
          actor: systemActor('fixture-test'),
          payload: { kind: 'person', createdFrom: 'staff' },
          idempotencyKey: id,
        });
        await enqueueJob(scope, {
          type: 'checkout.expire',
          payload: { checkoutId: seeded.first.offerId },
          dedupeKey: 'reset-fixture',
        });
      });
      expect(await t.admin('select id from queue.jobs')).toHaveLength(1);
      const resetChanged = await snapshotTestDatabase(t);
      await reset();
      expect(await t.admin('select id from parties where id=$1', [id])).toEqual([]);
      expect(await t.admin('select * from events order by seq')).toEqual(events);
      expect(await t.admin('select id from queue.jobs')).toEqual([]);
      expect(await t.admin('select id from businesses')).toHaveLength(2);
      expect(await t.admin('show session_replication_role')).toEqual([
        { session_replication_role: 'origin' },
      ]);
      expect(await failure(t.admin('truncate events cascade'))).toMatch(/append-only/);
      expect(
        await failure(
          withBusiness(t.db, seeded.first, async (scope) => {
            await scope.tx.insert(parties).values({
              id: randomUUID(),
              businessId: scope.businessId,
              kind: 'person',
              displayName: 'Test Person',
              createdFrom: 'staff',
            });
          }),
        ),
      ).toMatch(/no event recorded for INSERT of parties/);
      await resetChanged();
      expect(await t.admin('select id from parties where id=$1', [id])).toEqual([{ id }]);
      expect(await t.admin('select id from queue.jobs')).toHaveLength(1);
      await reset();
    }
  } finally {
    await t.close();
  }
});

it('leaves a failing exit code alone in a process that imports it, as the test runner does', () => {
  // The runner's global setup imports this module; a failed run must still exit non-zero.
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      "await import('@handy-os/db/testing'); process.exitCode = 3;",
    ],
    { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' },
  );
  expect(run.stderr).toBe('');
  expect(run.status).toBe(3);
});

// pg 8 warns, and pg 9 refuses, a query sent on a client still running one; a transaction is one client.
it('refuses a query sent on a transaction while another on it is still running', async () => {
  const t = await createTestDatabase();
  try {
    const seeded = await seedTestBusinesses(t.db);
    expect(
      await failure(
        withBusiness(t.db, seeded.first, (scope) =>
          Promise.all([scope.tx.select().from(parties), scope.tx.select().from(parties)]),
        ),
      ),
    ).toMatch(/ConcurrentTransactionQueryError: a query was sent on a transaction while another/);
    const inTurn = await withBusiness(t.db, seeded.first, async (scope) => [
      await scope.tx.select().from(parties),
      await scope.tx.select().from(parties),
    ]);
    expect(inTurn[1]).toEqual(inTurn[0]);
    const apart = await Promise.all([
      withBusiness(t.db, seeded.first, (scope) => scope.tx.select().from(parties)),
      withBusiness(t.db, seeded.second, (scope) => scope.tx.select().from(parties)),
    ]);
    expect(apart[0].map((p) => p.businessId)).not.toContain(seeded.second.businessId);
  } finally {
    await t.close();
  }
});
