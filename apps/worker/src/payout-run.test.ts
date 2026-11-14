/**
 * The weekly payout run on the queue: one job on the clock for the next run day, the handler runs
 * the week with the configured bank and puts the following week on the clock; with no bank it
 * pays nothing and still keeps the clock going.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  approvePayout,
  createRecordedBankProvider,
  setMoneySetting,
  setPayoutRecipient,
} from '@handy-os/money';
import { signedOffJob, TEST } from '@handy-os/money/testing';
import { scheduleWeeklyPayoutRun, weeklyPayoutRun, WEEKLY_RUN_DEDUPE } from './payout-run';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const queued = (businessId: string) =>
  t.admin<{ dedupe_key: string; run_at: string; status: string }>(
    `select dedupe_key, (run_at at time zone 'UTC')::text as run_at, status from queue.jobs where business_id = $1 and type = 'payout.weekly_run' order by run_at`,
    [businessId],
  );

it('puts one run on the clock for the next run day, however many workers start', async () => {
  const now = new Date('2026-10-14T09:00:00Z');
  const one = await scheduleWeeklyPayoutRun(t.db, seeded.first, now);
  const two = await scheduleWeeklyPayoutRun(t.db, seeded.first, now);
  expect(one).toEqual({ weekEndingOn: '2026-10-16', enqueued: true });
  expect(two).toEqual({ weekEndingOn: '2026-10-16', enqueued: false });
  const rows = await queued(seeded.first.businessId);
  expect(rows.map((row) => row.dedupe_key)).toEqual([WEEKLY_RUN_DEDUPE('2026-10-16')]);
  expect(rows[0]!.run_at.startsWith('2026-10-16 07:00')).toBe(true);
});

it('with no bank configured the run pays nothing and schedules next week', async () => {
  const outcome = await weeklyPayoutRun(
    t.db,
    seeded.first,
    '2026-10-16',
    new Date('2026-10-16T07:00:00Z'),
    null,
  );
  expect(outcome).toEqual({ outcome: 'no_provider', next: '2026-10-23' });
  expect((await queued(seeded.first.businessId)).map((row) => row.dedupe_key)).toContain(
    WEEKLY_RUN_DEDUPE('2026-10-23'),
  );
});

it('with the recorded bank the run pays the approved payout and schedules next week', async () => {
  const business = seeded.second;
  const handyman = business.parties.contractor;
  const payoutId = await withBusiness(t.db, business, async (scope) => {
    await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
    await setPayoutRecipient(scope, {
      partyId: handyman,
      provider: 'revolut',
      recipientReference: 'cp_h',
      by: TEST,
    });
    const { jobId } = await signedOffJob(scope, business, { contractorPartyId: handyman });
    const payout = await approvePayout(scope, {
      jobId,
      contractorPartyId: handyman,
      labourPence: 5000,
      materialsPence: 0,
      signedOffAt: new Date('2026-10-12T16:00:00Z'),
      by: TEST,
    });
    return payout.payoutId;
  });
  const bank = createRecordedBankProvider({
    provider: 'revolut',
    // Two approved payouts are due for this business: the seeded handyman's and the one above.
    transfers: [
      { reference: 'rb_1', status: 'succeeded' },
      { reference: 'rb_2', status: 'succeeded' },
    ],
  });
  const outcome = await weeklyPayoutRun(t.db, business, '2026-10-16', new Date('2026-10-16T07:00:00Z'), bank);
  expect(outcome.outcome).toBe('ran');
  if (outcome.outcome !== 'ran') throw new Error('unreachable');
  expect(outcome.report.status).toBe('reconciled');
  expect(outcome.report.sent.map((sent) => sent.payoutId)).toContain(payoutId);
  expect(outcome.next).toBe('2026-10-23');
  expect((await queued(business.businessId)).map((row) => row.dedupe_key)).toContain(
    WEEKLY_RUN_DEDUPE('2026-10-23'),
  );
});

it('schedules today before Friday run time and next week at or after it', async () => {
  const business = seeded.first;
  const before = await scheduleWeeklyPayoutRun(t.db, business, new Date('2026-12-11T06:00:00Z'));
  expect(before).toEqual({ weekEndingOn: '2026-12-11', enqueued: true });
  const today = (await queued(business.businessId)).find(
    (row) => row.dedupe_key === WEEKLY_RUN_DEDUPE('2026-12-11'),
  )!;
  expect(today.run_at.startsWith('2026-12-11 07:00')).toBe(true);
  expect(await scheduleWeeklyPayoutRun(t.db, business, new Date('2026-12-11T07:00:00Z'))).toEqual({
    weekEndingOn: '2026-12-18',
    enqueued: true,
  });
  expect(await scheduleWeeklyPayoutRun(t.db, business, new Date('2026-12-11T08:00:00Z'))).toEqual({
    weekEndingOn: '2026-12-18',
    enqueued: false,
  });
});
