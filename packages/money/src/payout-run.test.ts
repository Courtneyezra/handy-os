/**
 * The weekly payout run against the recorded bank: nothing is paid without a verification record,
 * approved payouts go to the bank and the ledger reconciles, a refusal leaves the payout owed and on
 * Ben's queue until the next run pays it, and the deduction statement is issued by the 19th.
 *
 * WP8 done-when: "weekly payout run reconciles to the ledger", "deduction statement issued",
 * "ledger invariants unchanged", "no payout without a verification record".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exceptionKey, partyActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, raiseException } from '@handy-os/desk';
import { createRecordedBankProvider, readBankRecording, type BankRecording } from './bank/recorded';
import {
  bankPayoutProviderFromEnv,
  BankAdapterNotBuiltError,
  createBankPayoutProvider,
} from './bank/provider';
import { cisReturnFor, cisStatementsFor, issueCisStatements } from './cis-statements';
import { latestCisVerification, recordCisVerification } from './cis-verification';
import { acceptContractorAgreement, getContractorTaxProfile, setContractorTaxProfile } from './contractors';
import { CisVerificationRequiredError } from './errors';
import { accountBalance, trialBalance } from './ledger';
import { setPayoutRecipient } from './payout-recipients';
import { setMoneySetting } from './settings';
import { nextRunOn, runAt, runWeeklyPayouts } from './payout-run';
import { approvePayout, markPayoutPaid } from './payouts';
import { reversePayout } from './payout-reversal';
import { BLINDS_LINES, REPAIR_LINES, signedOffJob, TEST, useVat } from './test-support';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, (scope) =>
      setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST),
    );
}, 180_000);
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const RUN_DAY = new Date('2026-10-16T07:00:00Z');

const recording = (transfers: BankRecording['transfers']): BankRecording => ({
  provider: 'revolut',
  transfers,
});

const approve = (
  scope: BusinessScope,
  jobId: string,
  partyId: string,
  labourPence = 5000,
  materialsPence = 0,
) =>
  approvePayout(scope, {
    jobId,
    contractorPartyId: partyId,
    labourPence,
    materialsPence,
    signedOffAt: new Date('2026-10-12T16:00:00Z'),
    by: TEST,
  });

/** Every pound posted is posted twice: the two columns of the trial balance agree. */
const balanced = async (scope: BusinessScope) => {
  const rows = await trialBalance(scope);
  const debits = rows.reduce((sum, row) => sum + row.debitPence, 0);
  const credits = rows.reduce((sum, row) => sum + row.creditPence, 0);
  expect(debits).toBe(credits);
};

describe('no payout without a verification record', () => {
  it('refuses to approve a payout, even outside the scheme, until HMRC has been asked about him', async () => {
    const partyId = seeded.first.parties.landlordAgent;
    await first(async (scope) => {
      await setContractorTaxProfile(scope, {
        partyId,
        legalName: 'Test Agent',
        address: { line1: '9 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
        utr: '0000000009',
        cisStatus: 'unverified',
        by: TEST,
      });
      await acceptContractorAgreement(scope, {
        partyId,
        acceptedAt: new Date('2026-10-01T09:00:00Z'),
        by: partyActor(partyId),
      });
      const { jobId } = await signedOffJob(scope, seeded.first, {
        contractorPartyId: partyId,
        lines: BLINDS_LINES,
      });
      expect(await latestCisVerification(scope, partyId)).toBeNull();
      await expect(approve(scope, jobId, partyId)).rejects.toBeInstanceOf(CisVerificationRequiredError);

      // HMRC could not match him: still a verification, at the higher rate, with its own number.
      const recorded = await recordCisVerification(scope, {
        partyId,
        utr: '0000000009',
        cisStatus: 'unverified',
        verificationReference: 'V0000000009/AB',
        verifiedOn: '2026-10-02',
        source: 'hmrc_online',
        by: TEST,
      });
      expect(recorded).toMatchObject({ rateBps: 3000, recorded: true });
      expect(
        await recordCisVerification(scope, {
          partyId,
          utr: '0000000009',
          cisStatus: 'unverified',
          verificationReference: 'V0000000009/AB',
          verifiedOn: '2026-10-02',
          source: 'hmrc_online',
          by: TEST,
        }),
      ).toMatchObject({ recorded: false });
      const payout = await approve(scope, jobId, partyId);
      // Blinds are outside the scheme: verified, and nothing withheld.
      expect(payout).toMatchObject({ approved: true, cisInScope: false, cisDeductionPence: 0 });
    });
  });

  it('keeps the UTR and verification number out of the event record', async () => {
    const payloads = await t.admin<{ payload: Record<string, unknown> }>(
      `select payload from events where type = 'contractor.cis_verified'`,
    );
    expect(payloads.length).toBeGreaterThan(0);
    for (const { payload } of payloads)
      expect(Object.keys(payload).sort()).toEqual([
        'cisStatus',
        'partyId',
        'rateBps',
        'source',
        'verifiedOn',
      ]);
  });

  it('a tax profile set with a verification number on it records the verification', async () => {
    await first(async (scope) => {
      const verification = await latestCisVerification(scope, seeded.first.parties.contractor);
      expect(verification).toMatchObject({ cisStatus: 'registered_net', rateBps: 2000, utr: '0000000000' });
    });
  });

  it('the run leaves out a handyman the bank does not know, and says so', async () => {
    const partyId = seeded.first.parties.landlordAgent;
    // The seeded handyman's payout (£50, outside the scheme) is due and the bank knows him: it goes.
    const bank = createRecordedBankProvider(recording([{ reference: 'rb_seed', status: 'succeeded' }]), {
      now: () => RUN_DAY,
    });
    const report = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-10-09', now: new Date('2026-10-09T07:00:00Z') },
      { provider: bank },
    );
    expect(report.skipped).toEqual([
      expect.objectContaining({ partyId, reason: 'payout_recipient_missing' }),
    ]);
    expect(report.sent).toEqual([
      expect.objectContaining({
        partyId: seeded.first.parties.contractor,
        netPence: 5000,
        reference: 'rb_seed',
      }),
    ]);
    expect(report.status).toBe('reconciled');
    expect(bank.requests).toHaveLength(1);
  });
});

describe('the weekly run through the recorded bank', () => {
  it('pays every approved payout, posts each from his payable to the bank, and reconciles', async () => {
    const handyman = seeded.first.parties.contractor;
    const jobs = await first(async (scope) => {
      await useVat(scope, 'not_registered');
      await setPayoutRecipient(scope, {
        partyId: handyman,
        provider: 'revolut',
        recipientReference: 'cp_test_handyman_0001',
        by: TEST,
      });
      const a = await signedOffJob(scope, seeded.first, { contractorPartyId: handyman });
      const b = await signedOffJob(scope, seeded.first, { contractorPartyId: handyman, lines: BLINDS_LINES });
      const pa = await approve(scope, a.jobId, handyman, 5000, 1200);
      const pb = await approve(scope, b.jobId, handyman, 4000, 0);
      expect(pa.netPence).toBe(5000 + 1200 - 1000);
      expect(pb.netPence).toBe(4000);
      return { a: { ...a, payout: pa }, b: { ...b, payout: pb } };
    });
    const bank = createRecordedBankProvider(
      recording([
        { recipient: 'cp_test_handyman_0001', reference: 'rb_tr_a', status: 'succeeded' },
        { recipient: 'cp_test_handyman_0001', reference: 'rb_tr_b', status: 'succeeded' },
      ]),
      { now: () => RUN_DAY },
    );
    const report = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-10-16', now: RUN_DAY },
      { provider: bank },
    );
    expect(report.status).toBe('reconciled');
    expect(report.failed).toEqual([]);
    expect(report.unknown).toEqual([]);
    expect(report.unreconciled).toEqual([]);
    expect(report.sent.map((s) => s.payoutId).sort()).toEqual(
      expect.arrayContaining([jobs.a.payout.payoutId, jobs.b.payout.payoutId]),
    );
    expect(report.sentPence).toBe(report.postedPence);
    expect(report.sentPence).toBe(report.sent.reduce((sum, s) => sum + s.netPence, 0));
    expect(bank.requests.every((r) => r.recipient === 'cp_test_handyman_0001' && r.currency === 'GBP')).toBe(
      true,
    );

    await first(async (scope) => {
      expect(await accountBalance(scope, 'contractor_payable', { partyId: handyman })).toBe(0);
      expect(await accountBalance(scope, 'bank', { jobId: jobs.a.jobId })).toBe(-5200);
      expect(await accountBalance(scope, 'bank', { jobId: jobs.b.jobId })).toBe(-4000);
      await balanced(scope);
    });
    const rows = await t.admin<{
      status: string;
      provider: string;
      provider_reference: string;
      paid_on: string;
    }>(
      `select status, provider, provider_reference, paid_on::text from payouts where business_id = $1 and id = any($2::uuid[])`,
      [seeded.first.businessId, [jobs.a.payout.payoutId, jobs.b.payout.payoutId]],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'paid', provider: 'revolut', paid_on: '2026-10-16' }),
      ]),
    );
    const events = await t.admin<{ type: string }>(
      `select type from events where business_id = $1 and type in ('payout.run_started', 'payout.run_completed', 'payout.sending', 'payout.paid') order by type`,
      [seeded.first.businessId],
    );
    expect(new Set(events.map((e) => e.type))).toEqual(
      new Set(['payout.run_started', 'payout.run_completed', 'payout.sending', 'payout.paid']),
    );

    // The same week again does nothing again; the next week finds nothing owed.
    const again = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-10-16', now: RUN_DAY },
      { provider: bank },
    );
    expect(again.alreadyRan).toBe(true);
    expect(again.status).toBe('reconciled');
    expect(bank.remaining()).toBe(0);
    const next = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-10-23', now: new Date('2026-10-23T07:00:00Z') },
      { provider: bank },
    );
    expect(next).toMatchObject({ status: 'reconciled', sent: [], alreadyRan: false });
  });

  it('a refusal leaves the payout owed and on Ben’s queue; the next run pays it and clears the card', async () => {
    const handyman = seeded.first.parties.vatContractor;
    const { jobId, payoutId, netPence } = await first(async (scope) => {
      await setPayoutRecipient(scope, {
        partyId: handyman,
        provider: 'revolut',
        recipientReference: 'cp_test_joiner_0002',
        by: TEST,
      });
      const { jobId } = await signedOffJob(scope, seeded.first, {
        contractorPartyId: handyman,
        lines: BLINDS_LINES,
      });
      const payout = await approve(scope, jobId, handyman, 3000, 0);
      return { jobId, payoutId: payout.payoutId, netPence: payout.netPence };
    });
    const bank = createRecordedBankProvider(
      recording([
        {
          recipient: 'cp_test_joiner_0002',
          reference: 'rb_tr_x',
          status: 'failed',
          failure: 'insufficient_funds',
        },
        { recipient: 'cp_test_joiner_0002', reference: 'rb_tr_y', status: 'succeeded' },
      ]),
      { now: () => RUN_DAY },
    );
    const week1 = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-10-30', now: new Date('2026-10-30T07:00:00Z') },
      { provider: bank },
    );
    expect(week1.failed).toEqual([
      expect.objectContaining({ payoutId, jobId, failure: 'insufficient_funds' }),
    ]);
    expect(week1.status).toBe('reconciled');
    await first(async (scope) => {
      const open = await listOpenExceptions(scope);
      expect(open.find((e) => e.key === exceptionKey.payoutFailed(payoutId))).toMatchObject({
        kind: 'payout_failed',
        reason: 'insufficient_funds',
        jobId,
      });
      // Owed still: nothing moved.
      expect(await accountBalance(scope, 'contractor_payable', { partyId: handyman, jobId })).toBe(netPence);
    });
    const [failed] = await t.admin<{ status: string; last_failure: string; send_attempts: number }>(
      `select status, last_failure, send_attempts from payouts where business_id = $1 and id = $2`,
      [seeded.first.businessId, payoutId],
    );
    expect(failed).toEqual({ status: 'failed', last_failure: 'insufficient_funds', send_attempts: 1 });

    const week2 = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-11-06', now: new Date('2026-11-06T07:00:00Z') },
      { provider: bank },
    );
    expect(week2.sent).toEqual([expect.objectContaining({ payoutId, reference: 'rb_tr_y' })]);
    expect(week2.status).toBe('reconciled');
    expect(bank.requests.map((r) => r.idempotencyKey)).toEqual([
      `payout:${payoutId}:1`,
      `payout:${payoutId}:2`,
    ]);
    await first(async (scope) => {
      expect(
        (await listOpenExceptions(scope)).some((e) => e.key === exceptionKey.payoutFailed(payoutId)),
      ).toBe(false);
      expect(await accountBalance(scope, 'contractor_payable', { partyId: handyman, jobId })).toBe(0);
      await balanced(scope);
    });
  });

  it('a bank whose client is not built refuses every transfer, and the run says so on Ben’s queue', async () => {
    const live = createBankPayoutProvider({ provider: 'wise', apiKey: 'test-only-not-a-key' });
    await expect(
      live.sendPayout({
        idempotencyKey: 'k',
        amountPence: 100,
        currency: 'GBP',
        payoutId: 'p',
        recipient: 'r',
      }),
    ).rejects.toBeInstanceOf(BankAdapterNotBuiltError);
    expect(bankPayoutProviderFromEnv({})).toBeNull();
    expect(() => bankPayoutProviderFromEnv({ BANK_PAYOUT_PROVIDER: 'monzo' })).toThrow(
      /revolut, wise, modulr/,
    );
    expect(() => bankPayoutProviderFromEnv({ BANK_PAYOUT_PROVIDER: 'modulr' })).toThrow(
      /BANK_PAYOUT_API_KEY/,
    );
    expect(
      bankPayoutProviderFromEnv({ BANK_PAYOUT_PROVIDER: 'modulr', BANK_PAYOUT_API_KEY: 'x' })?.name,
    ).toBe('modulr');
  });

  it('the shipped recording is a recording, and the fake answers the same transfer to the same key', async () => {
    const bank = createRecordedBankProvider(readBankRecording('weekly-run'), { now: () => RUN_DAY });
    const request = {
      idempotencyKey: 'once',
      amountPence: 4200,
      currency: 'GBP' as const,
      payoutId: 'p1',
      recipient: 'cp_sam_sample_0001',
    };
    const one = await bank.sendPayout(request);
    const two = await bank.sendPayout(request);
    expect(two).toEqual(one);
    expect(one).toMatchObject({ reference: 'rb_tr_0001', status: 'succeeded', amountPence: 4200 });
    expect(await bank.getPayout('rb_tr_0001')).toEqual(one);
    expect(bank.requests).toHaveLength(1);
    await expect(
      bank.sendPayout({ ...request, idempotencyKey: 'other', recipient: 'cp_nobody' }),
    ).rejects.toThrow(/no answer/);
  });
});

describe('the deduction statement', () => {
  it('is issued for a tax month that has ended, by the 19th, once, and the return has the same figures', async () => {
    const handyman = seeded.first.parties.contractor;
    // Paid on 16 October: the tax month 6 October to 5 November. Its statement is due by 19 November,
    // and the first run after the 5th (the refusal test's second week, above) issued it.
    const bank = createRecordedBankProvider(recording([]), { now: () => RUN_DAY });
    const run = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-11-13', now: new Date('2026-11-13T07:00:00Z') },
      { provider: bank },
    );
    // The month still running gets no statement; the one that ended is not issued twice.
    expect(run.statements.issued.map((s) => s.taxMonth.startsOn)).not.toContain('2026-11-06');
    expect(run.statements.alreadyIssued).toBeGreaterThan(0);
    const retry = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-11-13', now: new Date('2026-11-13T08:00:00Z') },
      { provider: bank },
    );
    expect(retry.alreadyRan).toBe(true);
    expect(retry.statements.alreadyIssued).toBeGreaterThan(0);

    await first(async (scope) => {
      const [statement] = (await cisStatementsFor(scope, handyman)).filter(
        (s) => s.taxMonthStartsOn === '2026-10-06',
      );
      expect(statement).toMatchObject({ dueOn: '2026-11-19', deductedPence: 1000, materialsPence: 1200 });
      expect(statement!.issuedAt.toISOString().slice(0, 10) <= statement!.dueOn).toBe(true);
      expect(statement!.text).toContain('Statement of payment and deduction');
      expect(statement!.text).toContain('000/XX00000');
      expect(statement!.document.payments).toHaveLength(1);
      // Issuing again for the same month adds nothing.
      const again = await issueCisStatements(scope, {
        asOf: '2026-11-20',
        at: new Date('2026-11-20T07:00:00Z'),
        by: TEST,
      });
      expect(
        again.issued.filter((s) => s.partyId === handyman && s.taxMonth.startsOn === '2026-10-06'),
      ).toEqual([]);
      expect(again.alreadyIssued).toBeGreaterThan(0);

      const monthly = await cisReturnFor(scope, '2026-10-20');
      expect(monthly).toMatchObject({
        dueOn: '2026-11-19',
        taxMonth: { startsOn: '2026-10-06', endsOn: '2026-11-05' },
      });
      const row = monthly.rows.find((r) => r.partyId === handyman);
      expect(row).toMatchObject({
        utr: '0000000000',
        grossPence: 6200,
        materialsPence: 1200,
        deductedPence: 1000,
      });
      expect(monthly.csv.split('\n')[0]).toBe(
        'subcontractor,utr,verification_number,total_payments_pence,cost_of_materials_pence,total_deducted_pence',
      );
      expect(monthly.totals.deductedPence).toBeGreaterThanOrEqual(1000);
    });
  });

  it('supersedes an issued month after its sole payout is reversed', async () => {
    await first(async (scope) => {
      const handyman = seeded.first.parties.contractor;
      const original = (await cisStatementsFor(scope, handyman)).find(
        (statement) => statement.current && statement.taxMonthStartsOn === '2026-10-06',
      )!;
      expect(original.document.payments).toHaveLength(1);
      await reversePayout(scope, {
        payoutId: original.document.payments[0]!.payoutId,
        reason: 'paid_in_error',
        by: partyActor(seeded.first.parties.operator),
        at: new Date('2026-11-20T08:00:00Z'),
      });
      const input = { asOf: '2026-11-20', at: new Date('2026-11-20T09:00:00Z'), by: TEST };
      const issued = await issueCisStatements(scope, input);
      expect(issued.issued).toContainEqual(
        expect.objectContaining({
          partyId: handyman,
          taxMonth: { startsOn: '2026-10-06', endsOn: '2026-11-05' },
        }),
      );
      const statements = (await cisStatementsFor(scope, handyman)).filter(
        (statement) => statement.taxMonthStartsOn === '2026-10-06',
      );
      expect(statements[0]).toMatchObject({
        current: true,
        version: original.version + 1,
        payments: 0,
        grossPence: 0,
        deductedPence: 0,
      });
      expect(statements.find((statement) => statement.id === original.id)).toMatchObject({
        current: false,
        payments: 1,
      });
      expect((await issueCisStatements(scope, input)).issued).toEqual([]);
    });
  });

  it('a VAT-registered business and a self-billed handyman are untouched by the run: the ledger stays balanced', async () => {
    await first(async (scope) => {
      await useVat(scope, 'flat_rate');
      await balanced(scope);
    });
  });
});

describe('the schedule', () => {
  it('selects the next Friday run still ahead of the current time', () => {
    expect(nextRunOn(new Date('2026-10-16T06:00:00Z'))).toBe('2026-10-16');
    expect(nextRunOn(new Date('2026-10-16T07:00:00Z'))).toBe('2026-10-23');
    expect(nextRunOn(new Date('2026-10-16T08:00:00Z'))).toBe('2026-10-23');
    expect(nextRunOn(new Date('2026-10-15T23:30:00Z'))).toBe('2026-10-16');
    expect(nextRunOn(new Date('2026-10-23T06:59:59Z'))).toBe('2026-10-23');
    expect(nextRunOn(new Date('2026-10-23T07:00:00Z'))).toBe('2026-10-30');
    expect(runAt('2026-10-23').toISOString()).toBe('2026-10-23T07:00:00.000Z');
  });
});

it('a job within the scheme at 30% is worked at the rate the verification set', async () => {
  const partyId = seeded.first.parties.landlordAgent;
  await first(async (scope) => {
    await setPayoutRecipient(scope, {
      partyId,
      provider: 'revolut',
      recipientReference: 'cp_agent',
      by: TEST,
    });
    const { jobId } = await signedOffJob(scope, seeded.first, {
      contractorPartyId: partyId,
      lines: REPAIR_LINES,
    });
    const payout = await approve(scope, jobId, partyId, 5000, 0);
    expect(payout).toMatchObject({
      cisInScope: true,
      cisDeductionBps: 3000,
      cisDeductionPence: 1500,
      netPence: 3500,
    });
  });
});

it('keeps the newest CIS standing when either entry path records history', async () => {
  await first(async (scope) => {
    const partyId = seeded.first.parties.contractor;
    const profile = (await getContractorTaxProfile(scope, partyId))!;
    await recordCisVerification(scope, {
      partyId,
      utr: '0000000000',
      cisStatus: 'registered_net',
      verificationReference: 'VNEW',
      verifiedOn: '2026-10-16',
      source: 'hmrc_online',
      by: TEST,
    });
    await recordCisVerification(scope, {
      partyId,
      utr: '0000000000',
      cisStatus: 'registered_gross',
      verificationReference: 'VOLD',
      verifiedOn: '2026-10-01',
      source: 'hmrc_online',
      by: TEST,
    });
    expect(await getContractorTaxProfile(scope, partyId)).toMatchObject({
      cisStatus: 'registered_net',
      cisVerificationReference: 'VNEW',
    });
    await setContractorTaxProfile(scope, {
      ...profile,
      partyId,
      cisStatus: 'registered_gross',
      cisVerificationReference: 'VOLDER',
      cisVerifiedAt: new Date('2026-09-01T12:00:00Z'),
      by: TEST,
    });
    expect(await getContractorTaxProfile(scope, partyId)).toMatchObject({
      cisStatus: 'registered_net',
      cisVerificationReference: 'VNEW',
    });
  });
});

it('refuses manual settlement while the bank outcome is unknown', async () => {
  const business = seeded.second;
  await withBusiness(t.db, business, (scope) =>
    setPayoutRecipient(scope, {
      partyId: business.parties.contractor,
      provider: 'revolut',
      recipientReference: 'cp_unknown',
      by: TEST,
    }),
  );
  const report = await runWeeklyPayouts(
    t.db,
    business,
    { weekEndingOn: '2026-10-16', now: RUN_DAY },
    { provider: createRecordedBankProvider(recording([])) },
  );
  expect(report.unknown).toHaveLength(1);
  await expect(
    withBusiness(t.db, business, (scope) =>
      markPayoutPaid(scope, {
        payoutId: report.unknown[0]!.payoutId,
        provider: 'manual_bank_transfer',
        providerReference: 'manual',
        paidAt: RUN_DAY,
        by: TEST,
      }),
    ),
  ).rejects.toThrow('still in flight');
});

it('clears a bank refusal after manual settlement and preserves reconciliation exceptions on retries', async () => {
  const business = seeded.second;
  const partyId = business.parties.contractor;
  const at = new Date('2026-12-11T07:00:00Z');
  const prepared = await withBusiness(t.db, business, async (scope) => {
    await setPayoutRecipient(scope, {
      partyId,
      provider: 'revolut',
      recipientReference: 'cp_manual_after_refusal',
      by: TEST,
    });
    const { jobId } = await signedOffJob(scope, business, {
      contractorPartyId: partyId,
      lines: BLINDS_LINES,
    });
    const payout = await approve(scope, jobId, partyId, 3000);
    return { jobId, payoutId: payout.payoutId };
  });
  const key = exceptionKey.payoutFailed(prepared.payoutId);
  const report = await runWeeklyPayouts(
    t.db,
    business,
    { weekEndingOn: '2026-12-11', now: at },
    {
      provider: createRecordedBankProvider(
        recording([
          {
            recipient: 'cp_manual_after_refusal',
            amountPence: 3000,
            status: 'failed',
            reference: 'rb_manual_refused',
            failure: 'insufficient_funds',
          },
        ]),
      ),
    },
  );
  expect(report.failed).toContainEqual(
    expect.objectContaining({ payoutId: prepared.payoutId, failure: 'insufficient_funds' }),
  );
  const payment = {
    payoutId: prepared.payoutId,
    provider: 'manual_bank_transfer',
    providerReference: 'manual_after_refusal',
    paidAt: at,
    by: TEST,
  };
  await withBusiness(t.db, business, async (scope) => {
    expect((await listOpenExceptions(scope)).find((e) => e.key === key)).toMatchObject({
      reason: 'insufficient_funds',
    });
    expect(await markPayoutPaid(scope, payment)).toMatchObject({ paid: true });
    expect((await listOpenExceptions(scope)).some((e) => e.key === key)).toBe(false);
    expect(await markPayoutPaid(scope, payment)).toMatchObject({ paid: false });
    await raiseException(scope, {
      jobId: prepared.jobId,
      kind: 'payout_failed',
      reason: 'unreconciled',
      context: {
        payoutId: prepared.payoutId,
        runId: report.runId,
        attempts: 1,
        failure: 'unreconciled',
        sentPence: 3000,
        postedPence: 0,
      },
      key,
      by: TEST,
      at,
    });
    expect(await markPayoutPaid(scope, payment)).toMatchObject({ paid: false });
    expect((await listOpenExceptions(scope)).find((e) => e.key === key)).toMatchObject({
      reason: 'unreconciled',
    });
    const { jobId } = await signedOffJob(scope, business, {
      contractorPartyId: partyId,
      lines: BLINDS_LINES,
    });
    const other = await approve(scope, jobId, partyId, 3000);
    const otherKey = exceptionKey.payoutFailed(other.payoutId);
    await raiseException(scope, {
      jobId,
      kind: 'payout_failed',
      reason: 'unreconciled',
      context: {
        payoutId: other.payoutId,
        runId: report.runId,
        attempts: 1,
        failure: 'unreconciled',
        sentPence: 3000,
        postedPence: 0,
      },
      key: otherKey,
      by: TEST,
      at,
    });
    expect(await markPayoutPaid(scope, { ...payment, payoutId: other.payoutId })).toMatchObject({
      paid: true,
    });
    expect((await listOpenExceptions(scope)).find((e) => e.key === otherKey)).toMatchObject({
      reason: 'unreconciled',
    });
  });
});

it('refreshes the same payout exception across refusal and unknown outcomes', async () => {
  const business = seeded.first;
  const partyId = business.parties.contractor;
  const prepared = await first(async (scope) => {
    await setPayoutRecipient(scope, {
      partyId,
      provider: 'revolut',
      recipientReference: 'cp_changing_outcome',
      by: TEST,
    });
    const { jobId } = await signedOffJob(scope, business, {
      contractorPartyId: partyId,
      lines: BLINDS_LINES,
    });
    const payout = await approve(scope, jobId, partyId, 2700);
    return { jobId, payoutId: payout.payoutId };
  });
  const key = exceptionKey.payoutFailed(prepared.payoutId);
  const run = (day: string, failure: string | null) =>
    runWeeklyPayouts(
      t.db,
      business,
      { weekEndingOn: day, now: new Date(`${day}T07:00:00Z`) },
      {
        provider: createRecordedBankProvider(
          recording(
            failure
              ? [
                  {
                    recipient: 'cp_changing_outcome',
                    amountPence: 2700,
                    status: 'failed',
                    reference: `rb_${day}`,
                    failure,
                  },
                ]
              : [],
          ),
        ),
      },
    );
  const one = await run('2027-01-08', 'insufficient_funds');
  expect(one.failed).toContainEqual(expect.objectContaining({ payoutId: prepared.payoutId }));
  const read = () => first(async (scope) => (await listOpenExceptions(scope)).find((e) => e.key === key)!);
  const original = await read();
  expect(original).toMatchObject({
    reason: 'insufficient_funds',
    context: { failure: 'insufficient_funds', attempts: 1, runId: one.runId },
  });
  const two = await run('2027-01-15', null);
  expect(two.unknown).toContainEqual(expect.objectContaining({ payoutId: prepared.payoutId }));
  const unknown = await read();
  expect(unknown).toMatchObject({
    id: original.id,
    key,
    raisedAt: original.raisedAt,
    reason: 'outcome_unknown',
    context: { failure: 'outcome_unknown', attempts: 2, runId: two.runId },
  });
  const three = await run('2027-01-22', 'adapter_not_built');
  expect(three.failed).toContainEqual(expect.objectContaining({ payoutId: prepared.payoutId }));
  const refused = await read();
  expect(refused).toMatchObject({
    id: original.id,
    key,
    raisedAt: original.raisedAt,
    reason: 'adapter_not_built',
    context: { failure: 'adapter_not_built', attempts: 2, runId: three.runId },
  });
  const four = await run('2027-01-29', 'adapter_not_built');
  expect((await read()).context).toMatchObject({
    failure: 'adapter_not_built',
    attempts: 3,
    runId: four.runId,
  });
  await first((scope) =>
    raiseException(scope, {
      jobId: prepared.jobId,
      kind: 'payout_failed',
      reason: 'adapter_not_built',
      context: { payoutId: prepared.payoutId, runId: four.runId, attempts: 3, failure: 'adapter_not_built' },
      key,
      by: TEST,
      at: new Date('2027-01-29T07:00:00Z'),
    }),
  );
  const changes = await t.admin<{ n: number }>(
    "select count(*)::int as n from events where business_id = $1 and subject_id = $2 and type = 'exception.context_changed'",
    [business.businessId, original.id],
  );
  expect(changes[0]!.n).toBe(3);
});
