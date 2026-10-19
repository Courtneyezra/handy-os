/**
 * A paid payout is reversed only by a person, only through the ledger, and only once; a refund
 * after a payout, or a payout above what the customer paid, is an anomaly on Ben's queue (WP9; PRD
 * section 6 requirements 25 and 26; non-negotiable 8).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';
import { checkJobMoney } from './anomalies';
import { MoneyRuleError, NotFoundError } from './errors';
import { accountBalance, trialBalance } from './ledger';
import { reversePayout } from './payout-reversal';
import { approvePayout, markPayoutPaid } from './payouts';
import { refundCustomer } from './refund';
import { BLINDS_LINES, signedOffJob, TEST } from './test-support';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const second = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.second, work);
const handyman = () => seeded.first.parties.contractor;
const ben = () => partyActor(seeded.first.parties.operator);
const at = new Date('2026-10-14T09:00:00Z');

/** A job signed off, its payout approved and paid by manual transfer. */
async function paidPayout(scope: BusinessScope, labourPence = 5000) {
  const { jobId } = await signedOffJob(scope, seeded.first, { lines: BLINDS_LINES });
  const payout = await approvePayout(scope, {
    jobId,
    contractorPartyId: handyman(),
    labourPence,
    materialsPence: 0,
    signedOffAt: new Date('2026-10-12T16:00:00Z'),
    by: TEST,
  });
  await markPayoutPaid(scope, {
    payoutId: payout.payoutId,
    paidAt: new Date('2026-10-12T17:00:00Z'),
    provider: 'manual_bank_transfer',
    providerReference: `Handy payout ${payout.payoutId.slice(0, 8)}`,
    by: TEST,
  });
  return { jobId, payoutId: payout.payoutId, netPence: payout.netPence };
}

const jobAccounts = async (scope: BusinessScope, jobId: string) =>
  Object.fromEntries(
    (await trialBalance(scope, { jobId }))
      .filter((r) => r.balancePence !== 0)
      .map((r) => [r.account, r.balancePence]),
  );

describe('reversing a paid payout', () => {
  it('posts the mirror of its due and paid entries, so the payout leaves nothing in the books', async () => {
    await first(async (scope) => {
      const { jobId: before } = await signedOffJob(scope, seeded.first, { lines: BLINDS_LINES });
      const unpaidBooks = await jobAccounts(scope, before);
      const { jobId, payoutId, netPence } = await paidPayout(scope);
      expect(await accountBalance(scope, 'bank', { jobId })).toBe(-netPence);

      const reversed = await reversePayout(scope, { payoutId, reason: 'paid_in_error', by: ben(), at });
      expect(reversed).toMatchObject({ reversed: true, netPence });
      // Every account the payout touched is back where a job with no payout stands.
      expect(await jobAccounts(scope, jobId)).toEqual(unpaidBooks);
      expect(await accountBalance(scope, 'contractor_payable', { jobId, partyId: handyman() })).toBe(0);

      const [row] = await scope.tx
        .select()
        .from(schema.payouts)
        .where(and(eq(schema.payouts.businessId, scope.businessId), eq(schema.payouts.id, payoutId)));
      expect(row).toMatchObject({ status: 'reversed', paidOn: null, paidAt: null, paidEntryId: null });
      const [event] = await scope.tx
        .select()
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, payoutId),
            eq(schema.events.type, 'payout.reversed'),
          ),
        );
      expect(event).toMatchObject({
        actor: ben(),
        payload: { entryId: reversed.entryId, reason: 'paid_in_error', netPence },
      });
    });
  });

  it('is recorded once: reversing it again posts nothing and answers the same entry', async () => {
    await first(async (scope) => {
      const { jobId, payoutId } = await paidPayout(scope);
      const once = await reversePayout(scope, { payoutId, reason: 'wrong_amount', by: ben(), at });
      const books = await jobAccounts(scope, jobId);
      const again = await reversePayout(scope, { payoutId, reason: 'wrong_amount', by: ben(), at });
      expect(again).toEqual({ reversed: false, entryId: once.entryId, netPence: once.netPence });
      expect(await jobAccounts(scope, jobId)).toEqual(books);
    });
  });

  it('stays reversed: it cannot be paid again by hand', async () => {
    const { payoutId } = await first((scope) => paidPayout(scope));
    await first((scope) => reversePayout(scope, { payoutId, reason: 'paid_in_error', by: ben(), at }));
    await expect(
      first((scope) =>
        markPayoutPaid(scope, {
          payoutId,
          paidAt: at,
          provider: 'manual_bank_transfer',
          providerReference: 'Handy payout again',
          by: ben(),
        }),
      ),
    ).rejects.toThrow('was reversed');
  });

  it('refuses a payout that is not paid, an agent or a clock, a reason off the list, and another business', async () => {
    const { payoutId } = await first((scope) => paidPayout(scope));
    await expect(
      first(async (scope) => {
        const { jobId } = await signedOffJob(scope, seeded.first, { lines: BLINDS_LINES });
        const due = await approvePayout(scope, {
          jobId,
          contractorPartyId: handyman(),
          labourPence: 5000,
          materialsPence: 0,
          signedOffAt: new Date('2026-10-12T16:00:00Z'),
          by: TEST,
        });
        return reversePayout(scope, { payoutId: due.payoutId, reason: 'paid_in_error', by: ben(), at });
      }),
    ).rejects.toBeInstanceOf(MoneyRuleError);
    await expect(
      first((scope) => reversePayout(scope, { payoutId, reason: 'paid_in_error', by: 'agent:lead', at })),
    ).rejects.toThrow('only a person reverses a payout');
    await expect(
      first((scope) => reversePayout(scope, { payoutId, reason: 'because' as never, by: ben(), at })),
    ).rejects.toBeInstanceOf(MoneyRuleError);
    await expect(
      second((scope) =>
        reversePayout(scope, {
          payoutId,
          reason: 'paid_in_error',
          by: partyActor(seeded.second.parties.operator),
          at,
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('anomaly breaks', () => {
  it('puts a refund after the handyman was paid on the queue, once', async () => {
    await first(async (scope) => {
      const { jobId, payoutId } = await paidPayout(scope);
      expect(await checkJobMoney(scope, { jobId, by: TEST, at })).toEqual([]);
      await refundCustomer(scope, { jobId, amountPence: 500, by: TEST, at, idempotencyKey: `r:${jobId}` });
      const [original] = (await listOpenExceptions(scope)).filter((e) => e.jobId === jobId);
      await refundCustomer(scope, { jobId, amountPence: 500, by: TEST, at, idempotencyKey: `r2:${jobId}` });
      await checkJobMoney(scope, { jobId, by: TEST, at });
      const [updated] = (await listOpenExceptions(scope)).filter((e) => e.jobId === jobId);
      expect(updated).toMatchObject({ id: original!.id, raisedAt: original!.raisedAt });
      const changes = await scope.tx
        .select()
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, original!.id),
            eq(schema.events.type, 'exception.context_changed'),
          ),
        );
      expect(changes).toHaveLength(1);
      const cards = (await listOpenExceptions(scope)).filter((e) => e.jobId === jobId);
      expect(cards.map((c) => ({ kind: c.kind, reason: c.reason, context: c.context }))).toEqual([
        {
          kind: 'anomaly',
          reason: 'refund_after_payout',
          context: { check: 'refund_after_payout', expectedPence: 0, actualPence: 1000, payoutId },
        },
      ]);
    });
  });

  it('puts a payout above what the customer paid, net of refunds, on the queue', async () => {
    await first(async (scope) => {
      const { jobId } = await signedOffJob(scope, seeded.first, { lines: BLINDS_LINES });
      const [paid] = await scope.tx
        .select({ amountPence: schema.payments.amountPence })
        .from(schema.payments)
        .where(and(eq(schema.payments.businessId, scope.businessId), eq(schema.payments.jobId, jobId)));
      expect(paid).toBeDefined();
      const received = await accountBalance(scope, 'provider_clearing', { jobId });
      const payout = await approvePayout(scope, {
        jobId,
        contractorPartyId: handyman(),
        labourPence: received + 10_000,
        materialsPence: 0,
        signedOffAt: new Date('2026-10-12T16:00:00Z'),
        by: TEST,
      });
      await markPayoutPaid(scope, {
        payoutId: payout.payoutId,
        paidAt: new Date('2026-10-12T17:00:00Z'),
        provider: 'manual_bank_transfer',
        providerReference: 'Handy payout over',
        by: TEST,
      });
      const cards = (await listOpenExceptions(scope)).filter((e) => e.jobId === jobId);
      expect(cards).toEqual([
        expect.objectContaining({
          kind: 'anomaly',
          reason: 'payout_exceeds_receipts',
          context: {
            check: 'payout_exceeds_receipts',
            expectedPence: received,
            actualPence: payout.netPence,
            payoutId: payout.payoutId,
          },
        }),
      ]);
      const original = cards[0]!;
      await refundCustomer(scope, {
        jobId,
        amountPence: 500,
        by: TEST,
        at,
        idempotencyKey: `over-refund:${jobId}`,
      });
      await refundCustomer(scope, {
        jobId,
        amountPence: 500,
        by: TEST,
        at,
        idempotencyKey: `over-refund2:${jobId}`,
      });
      await checkJobMoney(scope, { jobId, by: TEST, at });
      const updated = (await listOpenExceptions(scope)).find((e) => e.id === original.id);
      expect(updated).toMatchObject({
        raisedAt: original.raisedAt,
        context: { expectedPence: received - 1000, actualPence: payout.netPence },
      });
      const changes = await scope.tx
        .select()
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, original.id),
            eq(schema.events.type, 'exception.context_changed'),
          ),
        );
      expect(changes).toHaveLength(2);
    });
  });
});
