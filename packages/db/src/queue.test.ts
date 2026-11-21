/**
 * Queueing work: a job is held to the vocabulary, queued once however often it is asked for, exists
 * only if the transaction that queued it committed, and belongs to the business that queued it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { withBusiness } from './client';
import { DEFAULT_MAX_ATTEMPTS, enqueueJob, InvalidQueueJobError } from './queue';
import { queueJobs } from './queue-schema';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const NOW = new Date('2026-10-06T12:00:00Z');
const queued = (dedupeKey: string) =>
  t.admin<{ business_id: string; type: string; status: string; run_at: Date; max_attempts: number }>(
    `select business_id, type, status, run_at, max_attempts from queue.jobs where dedupe_key = $1`,
    [dedupeKey],
  );

describe('enqueueJob', () => {
  it('queues a job for the business the transaction acts for, due now unless a time is given', async () => {
    const checkoutId = randomUUID();
    const later = new Date('2026-10-06T12:30:00Z');
    await withBusiness(t.db, seeded.first, async (scope) => {
      expect(
        await enqueueJob(
          scope,
          { type: 'checkout.expire', payload: { checkoutId }, dedupeKey: `n:${checkoutId}` },
          NOW,
        ),
      ).toEqual({ enqueued: true });
      await enqueueJob(scope, {
        type: 'checkout.cancel_payment',
        payload: { checkoutId },
        dedupeKey: `e:${checkoutId}`,
        runAt: later,
        maxAttempts: 3,
      });
    });
    expect(await queued(`n:${checkoutId}`)).toEqual([
      {
        business_id: seeded.first.businessId,
        type: 'checkout.expire',
        status: 'pending',
        run_at: NOW,
        max_attempts: DEFAULT_MAX_ATTEMPTS,
      },
    ]);
    expect(await queued(`e:${checkoutId}`)).toMatchObject([{ run_at: later, max_attempts: 3 }]);
  });

  it('holds the same work once, and the same key in another business is other work', async () => {
    const checkoutId = randomUUID();
    const job = {
      type: 'checkout.expire',
      payload: { checkoutId },
      dedupeKey: `once:${checkoutId}`,
    } as const;
    expect(await withBusiness(t.db, seeded.first, (scope) => enqueueJob(scope, job))).toEqual({
      enqueued: true,
    });
    expect(await withBusiness(t.db, seeded.first, (scope) => enqueueJob(scope, job))).toEqual({
      enqueued: false,
    });
    expect(await withBusiness(t.db, seeded.second, (scope) => enqueueJob(scope, job))).toEqual({
      enqueued: true,
    });
    expect((await queued(job.dedupeKey)).map((r) => r.business_id).sort()).toEqual(
      [seeded.first.businessId, seeded.second.businessId].sort(),
    );
  });

  it('queues nothing when the transaction that asked for it fails', async () => {
    const checkoutId = randomUUID();
    await expect(
      withBusiness(t.db, seeded.first, async (scope) => {
        await enqueueJob(scope, {
          type: 'checkout.expire',
          payload: { checkoutId },
          dedupeKey: `lost:${checkoutId}`,
        });
        throw new Error('the change did not happen');
      }),
    ).rejects.toThrow('the change did not happen');
    expect(await queued(`lost:${checkoutId}`)).toEqual([]);
  });

  it('refuses a type that is not in the vocabulary, a payload of the wrong shape, and an empty key', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await expect(
        enqueueJob(scope, {
          type: 'checkout.forget' as 'checkout.expire',
          payload: { checkoutId: randomUUID() },
          dedupeKey: 'k',
        }),
      ).rejects.toThrow(InvalidQueueJobError);
      await expect(
        enqueueJob(scope, { type: 'checkout.expire', payload: { checkoutId: 'not-a-uuid' }, dedupeKey: 'k' }),
      ).rejects.toThrow(/does not match the vocabulary \(checkoutId/);
      await expect(
        enqueueJob(scope, { type: 'checkout.expire', payload: { checkoutId: randomUUID() }, dedupeKey: ' ' }),
      ).rejects.toThrow(/needs a dedupe key/);
      await expect(
        enqueueJob(scope, {
          type: 'checkout.expire',
          payload: { checkoutId: randomUUID() },
          dedupeKey: 'k',
          maxAttempts: 0,
        }),
      ).rejects.toThrow(/maxAttempts/);
    });
  });
});

describe('the queue and business separation', () => {
  it('a business cannot queue work for another, and sees only its own', async () => {
    const checkoutId = randomUUID();
    await withBusiness(t.db, seeded.second, (scope) =>
      enqueueJob(scope, {
        type: 'checkout.expire',
        payload: { checkoutId },
        dedupeKey: `theirs:${checkoutId}`,
      }),
    );
    const reason = await failure(
      withBusiness(t.db, seeded.first, ({ tx }) =>
        tx.insert(queueJobs).values({
          businessId: seeded.second.businessId,
          type: 'checkout.expire',
          payload: { checkoutId },
          dedupeKey: `forged:${checkoutId}`,
          runAt: NOW,
          maxAttempts: 1,
        }),
      ),
    );
    expect(reason).toMatch(/row-level security/);
    const seen = await withBusiness(t.db, seeded.first, ({ tx }) =>
      tx.selectDistinct({ businessId: queueJobs.businessId }).from(queueJobs),
    );
    expect(seen).toEqual([{ businessId: seeded.first.businessId }]);
  });

  it('with no business named, a query sees no queued work', async () => {
    const rows = await t.db.transaction(async (tx) => {
      await tx.execute(sql`set local role handy_app`);
      return tx.select().from(queueJobs);
    });
    expect(rows).toEqual([]);
  });

  it('the application role can add and read work, never change or remove it', async () => {
    const [p] = await t.admin(
      `select has_table_privilege('handy_app', 'queue.jobs', 'select') s, has_table_privilege('handy_app', 'queue.jobs', 'insert') i,
              has_table_privilege('handy_app', 'queue.jobs', 'update') u, has_table_privilege('handy_app', 'queue.jobs', 'delete') d,
              has_table_privilege('handy_app', 'queue.jobs', 'truncate') tr`,
    );
    expect(p).toEqual({ s: true, i: true, u: false, d: false, tr: false });
  });
});
