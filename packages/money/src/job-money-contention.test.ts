import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { reversePayout } from './payout-reversal';
import { approvePayout, markPayoutPaid } from './payouts';
import { refundCustomer } from './refund';
import { signedOffJob, TEST, useVat } from './test-support';
import { pricedLine } from './vat';

let t: TestDatabase;
let business: SeededBusiness;
const at = new Date('2026-10-14T10:00:00Z');
beforeAll(async () => {
  t = await realPostgres('money_contention');
  business = (await seedTestBusinesses(t.db)).first;
  await inside((scope) => useVat(scope, 'not_registered'));
});
afterAll(async () => t?.close());
const inside = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function fixture() {
  return inside(async (scope) => {
    const { jobId } = await signedOffJob(scope, business, {
      lines: [pricedLine('curtain_blind_fitting', 'labour', 10000)],
    });
    const payout = await approvePayout(scope, {
      jobId,
      contractorPartyId: business.parties.contractor,
      labourPence: 8000,
      materialsPence: 0,
      signedOffAt: at,
      by: TEST,
    });
    expect(payout.netPence).toBe(8000);
    return { jobId, payoutId: payout.payoutId };
  });
}

const pay = (scope: BusinessScope, payoutId: string) =>
  markPayoutPaid(scope, {
    payoutId,
    paidAt: at,
    provider: 'manual_bank_transfer',
    providerReference: `test-transfer:${payoutId}`,
    by: TEST,
  });
const refund = (scope: BusinessScope, jobId: string) =>
  refundCustomer(scope, {
    jobId,
    amountPence: 3000,
    at,
    by: TEST,
    idempotencyKey: `contention-refund:${jobId}`,
  });

async function overlap(
  first: (scope: BusinessScope) => Promise<unknown>,
  second: (scope: BusinessScope) => Promise<unknown>,
) {
  const held = latch();
  const release = latch();
  const firstTransaction = inside(async (scope) => {
    await first(scope);
    held.release();
    await release.promise;
  });
  await Promise.race([held.promise, firstTransaction]);
  const secondTransaction = inside(second);
  try {
    await expect
      .poll(async () => {
        const [row] = await t.admin<{ waiting: number }>(
          'select count(*)::integer waiting from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
        );
        return row!.waiting;
      })
      .toBeGreaterThan(0);
  } finally {
    release.release();
    await Promise.all([firstTransaction, secondTransaction]);
  }
}

it.each(['refund', 'payout'] as const)(
  'serializes a %s before the other money mutation and checks the committed figures',
  async (firstOperation) => {
    const { jobId, payoutId } = await fixture();
    const first = (scope: BusinessScope) =>
      firstOperation === 'refund' ? refund(scope, jobId) : pay(scope, payoutId);
    const second = (scope: BusinessScope) =>
      firstOperation === 'refund' ? pay(scope, payoutId) : refund(scope, jobId);
    await overlap(first, second);
    const cards = await inside(async (scope) =>
      (await listOpenExceptions(scope)).filter((card) => card.jobId === jobId),
    );
    expect(cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'refund_after_payout',
          context: { check: 'refund_after_payout', expectedPence: 0, actualPence: 3000, payoutId },
        }),
        expect.objectContaining({
          reason: 'payout_exceeds_receipts',
          context: { check: 'payout_exceeds_receipts', expectedPence: 7000, actualPence: 8000, payoutId },
        }),
      ]),
    );
    expect(cards).toHaveLength(2);
  },
);

it('a refund waits for reversal to commit and does not raise an anomaly for the reversed payout', async () => {
  const { jobId, payoutId } = await fixture();
  await inside((scope) => pay(scope, payoutId));
  await overlap(
    (scope) =>
      reversePayout(scope, {
        payoutId,
        reason: 'paid_in_error',
        by: partyActor(business.parties.operator),
        at,
      }),
    (scope) => refund(scope, jobId),
  );
  expect(
    await inside(async (scope) => (await listOpenExceptions(scope)).filter((card) => card.jobId === jobId)),
  ).toEqual([]);
});
