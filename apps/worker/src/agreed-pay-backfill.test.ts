// Intent: HAO-1283, the agreed pay record's rollout. The backfill is queued by the worker's start, never by
// a migration, so a worker that does not know the type never claims it; however many workers start it is
// queued once per business, and its handler writes a row for a live lead who has none.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { backfillAgreedPay } from '@handy-os/money';
import { AGREED_PAY_BACKFILL_DEDUPE, scheduleAgreedPayBackfill } from './agreed-pay-backfill';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const queued = (businessId: string) =>
  t.admin<{ type: string; dedupe_key: string }>(
    `select type, dedupe_key from queue.jobs where business_id = $1 and type = 'agreed_pay.backfill'`,
    [businessId],
  );

describe('the agreed pay backfill on the queue', () => {
  it('is not queued by the migrations, and is queued once per business however many workers start', async () => {
    expect(await queued(seeded.first.businessId)).toEqual([]);
    const now = new Date('2026-12-02T09:00:00Z');
    expect((await scheduleAgreedPayBackfill(t.db, seeded.first, now)).enqueued).toBe(true);
    expect((await scheduleAgreedPayBackfill(t.db, seeded.first, now)).enqueued).toBe(false);
    expect(await queued(seeded.first.businessId)).toEqual([
      { type: 'agreed_pay.backfill', dedupe_key: AGREED_PAY_BACKFILL_DEDUPE },
    ]);
    expect(await queued(seeded.second.businessId)).toEqual([]);
  });

  it('writes nothing for a lead on a job with no approved version, and nothing on a second run', async () => {
    // The seed's own job has a live lead and no quote at all.
    const ran = () =>
      withBusiness(t.db, seeded.first, (scope) => backfillAgreedPay(scope, new Date('2026-12-02T09:00:00Z')));
    expect(await ran()).toEqual({ written: 0 });
    expect(await ran()).toEqual({ written: 0 });
  });
});
