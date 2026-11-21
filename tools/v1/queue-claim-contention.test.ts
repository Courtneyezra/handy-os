/** Real row-lock waits can cross a lease deadline without changing its token or attempt. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sql, type SQL } from 'drizzle-orm';
import { QUEUE_REGISTRY } from '@handy-os/contracts';
import { receiveMessage } from '@handy-os/comms';
import { enqueueJob, withBusiness } from '@handy-os/db';
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { seedTestBusinesses } from '@handy-os/db/testing';
import {
  createWorker,
  runDeskQueue,
  DESK_PASS_LEASE_MS,
  type IntakeDeps,
  type QueueHandlers,
} from '@handy-os/worker';
import { realPostgres } from './postgres';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await realPostgres();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(async () => {
  await t?.close();
});
const T0 = new Date('2026-10-15T10:00:00Z');
const latch = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function hold(query: SQL) {
  const locked = latch(),
    release = latch();
  const done = t.db.transaction(async (tx) => {
    await tx.execute(query);
    locked.resolve();
    await release.promise;
  });
  await locked.promise;
  return { done, release: release.resolve };
}
async function blocked() {
  await expect
    .poll(
      async () =>
        (
          await t.admin<{ waiting: number }>(
            'select count(*)::integer waiting from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
          )
        )[0]!.waiting,
      { timeout: 10_000, interval: 25 },
    )
    .toBeGreaterThan(0);
}

it.each(['success', 'retry', 'dead'] as const)(
  'rechecks the general claim deadline after a blocked %s settlement obtains its row lock',
  async (result) => {
    await t.admin("update queue.jobs set status='done' where status='pending'");
    const key = `contention:${randomUUID()}`;
    await withBusiness(t.db, business, (scope) =>
      enqueueJob(
        scope,
        {
          type: 'checkout.expire',
          payload: { checkoutId: randomUUID() },
          dedupeKey: key,
          maxAttempts: result === 'dead' ? 1 : 8,
        },
        T0,
      ),
    );
    let at = T0;
    const entered = latch(),
      release = latch(),
      recovery = vi.fn(),
      onDead = vi.fn();
    const handlers = Object.fromEntries(
      Object.keys(QUEUE_REGISTRY).map((type) => [
        type,
        async () => {
          entered.resolve();
          await release.promise;
          if (result !== 'success') throw new Error('synthetic failure');
        },
      ]),
    ) as unknown as QueueHandlers;
    const worker = createWorker({
      db: t.db,
      handlers,
      clock: () => at,
      leaseMs: 100,
      deadHandlers: { 'checkout.expire': recovery },
      onDead,
    });
    const running = worker.runDue();
    await entered.promise;
    const lock = await hold(sql`select id from queue.jobs where dedupe_key=${key} for update`);
    try {
      await worker.stop(); // direct runDue is in hand; prevent another batch after stale settlement.
      release.resolve();
      await blocked();
      const before = await t.admin('select * from queue.jobs where dedupe_key=$1', [key]);
      at = new Date(T0.getTime() + 100);
      lock.release();
      await lock.done;
      expect(await running).toEqual({ done: 0, retried: 0, dead: 0 });
      expect(await t.admin('select * from queue.jobs where dedupe_key=$1', [key])).toEqual(before);
      expect(recovery).not.toHaveBeenCalled();
      expect(onDead).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      lock.release();
      await lock.done;
      await running;
    }
  },
);

it('rechecks an inbound claim deadline after waiting on its row, before authorizing an action', async () => {
  let at = T0;
  const now = () => at;
  const lead = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: '+447700900989',
      to: business.businessPhone,
      body: 'My kitchen tap is leaking.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (lead.outcome !== 'recorded') throw new Error(lead.outcome);
  const entered = latch(),
    release = latch();
  let claim!: NonNullable<IntakeDeps['claim']>;
  const desk: IntakeDeps['desk'] = {
    clockPass: async () => {
      throw new Error('unused');
    },
    handleTurn: async () => {
      entered.resolve();
      await release.promise;
      throw new Error('expired');
    },
  };
  const errors = vi.fn(),
    recovery = vi.fn();
  const running = runDeskQueue(t.db, business, {
    desk,
    now,
    quietMs: 0,
    deskForClaim: (guard) => {
      claim = guard;
      return desk;
    },
    onError: errors,
    onExhausted: recovery,
  });
  await entered.promise;
  const lock =
    await hold(sql`select o.id from event_outbox o join events e on e.business_id=o.business_id and e.id=o.event_id
    where e.subject_id=${lead.turnId} and o.topic='desk.inbound' for update of o`);
  const effects = vi.fn();
  try {
    const protectedAction = withBusiness(t.db, business, async (scope) => {
      await claim.assertCurrent(scope);
      effects();
    }).catch((error: unknown) => error);
    await blocked();
    const before = await t.admin(
      "select o.* from event_outbox o join events e on e.business_id=o.business_id and e.id=o.event_id where e.subject_id=$1 and o.topic='desk.inbound'",
      [lead.turnId],
    );
    at = new Date(T0.getTime() + DESK_PASS_LEASE_MS);
    lock.release();
    await lock.done;
    expect(await protectedAction).toMatchObject({ name: 'LostQueueClaimError' });
    release.resolve();
    expect((await running).turns).toEqual([]);
    expect(
      await t.admin(
        "select o.* from event_outbox o join events e on e.business_id=o.business_id and e.id=o.event_id where e.subject_id=$1 and o.topic='desk.inbound'",
        [lead.turnId],
      ),
    ).toEqual(before);
    expect(effects).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    lock.release();
    await lock.done;
    await running;
  }
});
