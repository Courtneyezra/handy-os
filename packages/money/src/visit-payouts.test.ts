/**
 * Pay for a finished home visit. The intent is that a finished home visit records and pays the
 * handyman £60, the visit with its hour of small fixes that the approved landlord plan assumes,
 * through the same ledger and payout as other jobs. An embedded Postgres and the recorded bank;
 * every person and reference is invented.
 */
import { exceptionKey, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRecordedBankProvider } from './bank/recorded';
import { cisStatementsFor, issueCisStatements } from './cis-statements';
import { MoneyRuleError } from './errors';
import { accountBalance, trialBalance } from './ledger';
import { setPayoutRecipient } from './payout-recipients';
import { renderDocument } from './render';
import { runWeeklyPayouts } from './payout-run';
import { markPayoutPaid } from './payouts';
import { setMoneySetting } from './settings';
import { jobStatementFor, yearSummaryFor } from './statements';
import { TEST } from './test-support';
import { approveVisitPayout } from './visit-payouts';

const { homeVisits, landlords, payouts, properties } = schema;

let t: TestDatabase;
let seeded: SeededBusinesses;
const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const handyman = () => seeded.first.parties.contractor;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await first(async (scope) => {
    await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
    await setPayoutRecipient(scope, {
      partyId: handyman(),
      provider: 'revolut',
      recipientReference: 'cp_test_handyman_0001',
      by: TEST,
    });
    // The seed leaves one job payout due; pay it, so each run here moves only visit pay.
    const [seededPayout] = await scope.tx
      .select()
      .from(payouts)
      .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.contractorPartyId, handyman())));
    await markPayoutPaid(scope, {
      payoutId: seededPayout!.id,
      paidAt: new Date('2026-10-09T09:00:00Z'),
      provider: 'manual_bank_transfer',
      providerReference: 'TEST-SEEDED',
      by: TEST,
    });
  });
}, 180_000);
afterAll(() => t.close());

/** A visit to the seeded landlord's home, finished by the seeded handyman. */
async function finishedVisit(scope: BusinessScope, payPence: number | null = 6000): Promise<string> {
  const [landlord] = await scope.tx
    .select()
    .from(landlords)
    .where(eq(landlords.businessId, scope.businessId));
  const [home] = await scope.tx
    .select()
    .from(properties)
    .where(eq(properties.businessId, scope.businessId))
    .limit(1);
  const visitId = randomUUID();
  const at = new Date('2026-10-12T11:00:00Z');
  await scope.tx.insert(homeVisits).values({
    id: visitId,
    businessId: scope.businessId,
    landlordId: landlord!.id,
    propertyId: home!.id,
    status: 'done',
    dueOn: '2026-10-12',
    day: '2026-10-12',
    slot: 'am',
    contractorPartyId: handyman(),
    bookedBy: systemActor('test'),
    bookedAt: at,
    bookingNo: 1,
    startedAt: at,
    finishedAt: at,
    finishedBy: handyman(),
    payPence,
  });
  await appendEvent(scope, {
    type: 'home_visit.finished',
    actor: TEST,
    subjectId: visitId,
    payload: payPence === null ? {} : { payPence },
    idempotencyKey: `test:home_visit.finished:${visitId}`,
  });
  return visitId;
}

const approve = (scope: BusinessScope, visitId: string) =>
  approveVisitPayout(scope, { visitId, signedOffAt: new Date('2026-10-12T16:00:00Z'), by: TEST });

const owedToHim = (scope: BusinessScope) =>
  accountBalance(scope, 'contractor_payable', { partyId: handyman() });

const balanced = async (scope: BusinessScope) => {
  const rows = await trialBalance(scope);
  expect(rows.reduce((sum, row) => sum + row.debitPence, 0)).toBe(
    rows.reduce((sum, row) => sum + row.creditPence, 0),
  );
};

describe('approving a finished visit’s pay', () => {
  it('owes the handyman who finished it £60 less his scheme deduction, once', async () => {
    await first(async (scope) => {
      const visitId = await finishedVisit(scope);
      const before = await owedToHim(scope);
      const deductedBefore = await accountBalance(scope, 'cis_control');
      // Registered at the 20% rate: £12 of the £60 is withheld for HMRC.
      expect(await approve(scope, visitId)).toMatchObject({
        approved: true,
        cisInScope: true,
        cisDeductionPence: 1200,
        vatPence: 0,
        netPence: 4800,
      });
      expect((await owedToHim(scope)) - before).toBe(4800);
      expect((await accountBalance(scope, 'cis_control')) - deductedBefore).toBe(1200);
      expect(await approve(scope, visitId)).toMatchObject({ approved: false, netPence: 4800 });
      expect((await owedToHim(scope)) - before).toBe(4800);
      const [row] = await scope.tx
        .select()
        .from(payouts)
        .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.homeVisitId, visitId)));
      expect(row).toMatchObject({
        jobId: null,
        contractorPartyId: handyman(),
        labourPence: 6000,
        materialsPence: 0,
        status: 'due',
      });
      await balanced(scope);
    });
  });

  it('pays the figure fixed when the visit was finished, and £60 for one finished before it was fixed', async () => {
    await first(async (scope) => {
      const fixedLower = await approve(scope, await finishedVisit(scope, 5000));
      expect(fixedLower.netPence).toBe(4000);
      const unfixed = await approve(scope, await finishedVisit(scope, null));
      expect(unfixed.netPence).toBe(4800);
    });
  });

  it('refuses a visit that is not finished', async () => {
    await first(async (scope) => {
      const [planned] = await scope.tx
        .select()
        .from(homeVisits)
        .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.status, 'planned')));
      const before = await owedToHim(scope);
      await expect(approve(scope, planned!.id)).rejects.toThrow(MoneyRuleError);
      expect(await owedToHim(scope)).toBe(before);
    });
  });
});

describe('a visit’s pay in the weekly run and his statements', () => {
  it('is queued for Ben when the bank refuses it, then paid, and shown as a home visit', async () => {
    // Clear what the approvals above left due, so the run holds one visit.
    await first(async (scope) => {
      const due = await scope.tx
        .select()
        .from(payouts)
        .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.status, 'due')));
      for (const payout of due)
        await markPayoutPaid(scope, {
          payoutId: payout.id,
          paidAt: new Date('2026-10-13T09:00:00Z'),
          provider: 'manual_bank_transfer',
          providerReference: `TEST-${payout.statementNumber}`,
          by: TEST,
        });
    });
    const { visitId, payoutId } = await first(async (scope) => {
      const visitId = await finishedVisit(scope);
      return { visitId, payoutId: (await approve(scope, visitId)).payoutId };
    });
    const bank = createRecordedBankProvider(
      {
        provider: 'revolut',
        transfers: [
          { reference: 'rb_visit_a', status: 'failed', failure: 'insufficient_funds' },
          { reference: 'rb_visit_b', status: 'succeeded' },
        ],
      },
      { now: () => new Date('2026-10-16T07:00:00Z') },
    );
    const run = (weekEndingOn: string) =>
      runWeeklyPayouts(
        t.db,
        seeded.first,
        { weekEndingOn, now: new Date(`${weekEndingOn}T07:00:00Z`) },
        { provider: bank },
      );

    const refused = await run('2026-10-16');
    expect(refused.failed).toEqual([
      expect.objectContaining({ payoutId, jobId: null, homeVisitId: visitId }),
    ]);
    await first(async (scope) => {
      expect(
        (await listOpenExceptions(scope)).find((e) => e.key === exceptionKey.payoutFailed(payoutId)),
      ).toMatchObject({ kind: 'payout_failed', homeVisitId: visitId });
    });

    const paid = await run('2026-10-23');
    expect(paid.sent).toEqual([
      expect.objectContaining({ payoutId, homeVisitId: visitId, netPence: 4800, reference: 'rb_visit_b' }),
    ]);
    expect(paid.status).toBe('reconciled');

    await first(async (scope) => {
      expect(await owedToHim(scope)).toBe(0);
      expect(
        (await listOpenExceptions(scope)).some((e) => e.key === exceptionKey.payoutFailed(payoutId)),
      ).toBe(false);
      await balanced(scope);
      const statement = await jobStatementFor(scope, payoutId);
      expect(statement.homeVisitId).toBe(visitId);
      expect(statement.jobId).toBeNull();
      expect(renderDocument(statement)).toContain(`Home visit: ${visitId}`);
      const issue = (asOf: string) =>
        issueCisStatements(scope, { asOf, at: new Date(`${asOf}T07:00:00Z`), by: TEST });
      await issue('2026-11-10');
      // The next weekly run finds this month's payments unchanged, and the seed's earlier month.
      expect(await issue('2026-11-17')).toEqual({ issued: [], alreadyIssued: 2 });
      const versions = (await cisStatementsFor(scope, handyman())).filter(
        (s) => s.taxMonthStartsOn === '2026-10-06',
      );
      expect(versions.map((s) => s.version)).toEqual([1]);
      const [monthly] = versions;
      expect(monthly!.document.payments).toContainEqual(
        expect.objectContaining({ payoutId, homeVisitId: visitId, jobId: null, deductedPence: 1200 }),
      );
      // The seeded job's payout, and four visits.
      expect(await yearSummaryFor(scope, handyman(), '2026-10-20')).toMatchObject({
        jobs: 1,
        homeVisits: 4,
      });
    });
  });
});
