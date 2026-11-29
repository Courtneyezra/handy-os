/**
 * The reads behind the desk's money and compliance screens: what the weekly run needs to pay each
 * handyman, a recorded verification clearing the payout blocker, the customer an erasure is for, and
 * the handyman's own pay week by week. Two invented businesses; nothing crosses between them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DeskHandymenView,
  DeskJobsView,
  HandymanWeeklyStatementsView,
  partyActor,
} from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadPrincipal, PermissionDeniedError } from '@handy-os/identity';
import {
  acceptContractorAgreement,
  approvePayout,
  createRecordedBankProvider,
  markPayoutPaid,
  runWeeklyPayouts,
  reversePayout,
  setContractorTaxProfile,
  setMoneySetting,
  setPayoutRecipient,
} from '@handy-os/money';
import { BLINDS_LINES, signedOffJob, TEST } from '@handy-os/money/testing';
import {
  deskJobMoney,
  handymanWeeklyStatements,
  recordVerificationFromDesk,
  setRecipientFromDesk,
} from './job-money';
import { deskErasurePerson, deskJobs } from './views/desk';
import { deskHandymen } from './views/handymen';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, (scope) =>
    setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST),
  );
}, 180_000);
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const operator = async (scope: BusinessScope) => {
  const principal = await loadPrincipal(scope, seeded.first.parties.operator);
  if (!principal) throw new Error('fixture operator missing');
  return principal;
};

describe('the handymen and what the weekly run needs to pay them', () => {
  it('shows his tax paperwork, HMRC’s latest answer and the banks that know him', async () => {
    const handyman = seeded.first.parties.contractor;
    await first(async (scope) => {
      const before = DeskHandymenView.parse(await deskHandymen(scope)).people;
      expect(before.find((person) => person.partyId === handyman)).toMatchObject({
        name: 'Test Handyman',
        taxProfileOnFile: true,
        cis: { cisStatus: 'registered_net', rateBps: 2000 },
        payoutRecipients: [{ provider: 'revolut', since: expect.any(String) }],
      });
      await setRecipientFromDesk(scope, await operator(scope), handyman, {
        provider: 'wise',
        recipientReference: 'cp_test_handyman_0001',
      });
      const after = DeskHandymenView.parse(await deskHandymen(scope)).people;
      expect(after.find((person) => person.partyId === handyman)?.payoutRecipients).toEqual([
        { provider: 'revolut', since: expect.any(String) },
        { provider: 'wise', since: expect.any(String) },
      ]);
    });
    // The other business's handymen carry nothing of this one's.
    const other = await withBusiness(t.db, seeded.second, deskHandymen);
    expect(other.people.map((person) => person.partyId)).not.toContain(handyman);
    expect(other.people.flatMap((person) => person.payoutRecipients.map((r) => r.provider))).not.toContain(
      'wise',
    );
  });

  it('clears the "not yet verified with HMRC" blocker once Ben records the answer', async () => {
    const partyId = seeded.first.parties.landlordAgent;
    const jobId = await first(async (scope) => {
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
      return (await signedOffJob(scope, seeded.first, { contractorPartyId: partyId, lines: BLINDS_LINES }))
        .jobId;
    });
    const now = new Date('2026-10-13T10:00:00Z');
    expect((await first((scope) => deskJobMoney(scope, jobId, now))).blockers).toContain(
      'cis_verification_missing',
    );
    // A handyman cannot record his own verification.
    await expect(
      first(async (scope) =>
        recordVerificationFromDesk(
          scope,
          (await loadPrincipal(scope, seeded.first.parties.contractor))!,
          partyId,
          {
            utr: '0000000009',
            cisStatus: 'registered_net',
            verificationReference: 'V0000000009',
            verifiedOn: '2026-10-12',
            source: 'hmrc_online',
          },
        ),
      ),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    const recorded = await first(async (scope) =>
      recordVerificationFromDesk(scope, await operator(scope), partyId, {
        utr: '0000000009',
        cisStatus: 'registered_net',
        verificationReference: 'V0000000009',
        verifiedOn: '2026-10-12',
        source: 'hmrc_online',
      }),
    );
    expect(recorded).toMatchObject({ partyId, cisStatus: 'registered_net', rateBps: 2000 });
    expect((await first((scope) => deskJobMoney(scope, jobId, now))).blockers).not.toContain(
      'cis_verification_missing',
    );
  });

  it('names the customer each desk job is for, so an erasure can be carried out for them', async () => {
    const view = DeskJobsView.parse(
      await first((scope) =>
        deskJobs(scope, {
          businessId: seeded.first.businessId,
          partyId: seeded.first.parties.operator,
          roles: ['operator'],
        }),
      ),
    );
    expect(view.jobs.length).toBeGreaterThan(0);
    for (const job of view.jobs) expect(job.customerPartyId).toBe(seeded.first.parties.customer);
  });

  it("leaves the customer's own number off every card for a viewer without customers.see_contact", async () => {
    // The route already refuses anyone without desk.view_all; the view itself still asks `can`, so a
    // role that may list jobs but not see contact details would get the list without the numbers.
    const view = DeskJobsView.parse(
      await first((scope) =>
        deskJobs(scope, {
          businessId: seeded.first.businessId,
          partyId: seeded.first.parties.contractor,
          roles: ['contractor'],
        }),
      ),
    );
    expect(view.jobs.length).toBeGreaterThan(0);
    for (const job of view.jobs) expect(job.customerPhone).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain(seeded.first.customerPhone);
  });
});

describe('his pay week by week', () => {
  it('groups his payouts by the run that paid them, by hand, and what waits for the next run', async () => {
    const handyman = seeded.first.parties.contractor;
    const weekly = (now: Date) =>
      first(async (scope) =>
        HandymanWeeklyStatementsView.parse(await handymanWeeklyStatements(scope, handyman, now)),
      );

    // The seeded payout is approved and no run has picked it up: it goes with the next run.
    const before = await weekly(new Date('2026-10-07T10:00:00Z'));
    expect(before.nextRunOn).toBe('2026-10-09');
    expect(before.weeks).toEqual([
      expect.objectContaining({
        weekEndingOn: '2026-10-09',
        upcoming: true,
        run: null,
        paidPence: 0,
        owedPence: 5000,
        lines: [expect.objectContaining({ payoutId: seeded.first.payoutId, status: 'due', netPence: 5000 })],
      }),
    ]);

    await first((scope) =>
      setPayoutRecipient(scope, {
        partyId: handyman,
        provider: 'revolut',
        recipientReference: 'cp_test_handyman_0001',
        by: TEST,
      }),
    );
    const run = await runWeeklyPayouts(
      t.db,
      seeded.first,
      { weekEndingOn: '2026-10-09', now: new Date('2026-10-09T07:00:00Z') },
      {
        provider: createRecordedBankProvider(
          { provider: 'revolut', transfers: [{ reference: 'rb_weekly_1', status: 'succeeded' }] },
          { now: () => new Date('2026-10-09T07:00:00Z') },
        ),
      },
    );
    expect(run.sent.map((sent) => sent.payoutId)).toEqual([seeded.first.payoutId]);

    // Two more jobs: one paid by hand on a Tuesday, one approved and waiting.
    const [byHand, waiting] = await first(async (scope) => {
      const approve = async () => {
        const { jobId } = await signedOffJob(scope, seeded.first, { contractorPartyId: handyman });
        return approvePayout(scope, {
          jobId,
          contractorPartyId: handyman,
          labourPence: 5000,
          materialsPence: 1200,
          signedOffAt: new Date('2026-10-12T16:00:00Z'),
          by: TEST,
        });
      };
      return [await approve(), await approve()] as const;
    });
    await first((scope) =>
      markPayoutPaid(scope, {
        payoutId: byHand.payoutId,
        provider: 'manual_bank_transfer',
        providerReference: 'manual_1',
        paidAt: new Date('2026-10-13T12:00:00Z'),
        by: TEST,
      }),
    );

    const after = await weekly(new Date('2026-10-14T10:00:00Z'));
    expect(after.nextRunOn).toBe('2026-10-16');
    expect(after.weeks.map((week) => [week.weekEndingOn, week.upcoming, week.run?.status ?? null])).toEqual([
      ['2026-10-16', true, null],
      ['2026-10-16', false, null],
      ['2026-10-09', false, 'reconciled'],
    ]);
    const [next, manual, paid] = after.weeks;
    expect(next).toMatchObject({ paidPence: 0, owedPence: waiting.netPence });
    expect(next!.lines.map((line) => line.payoutId)).toEqual([waiting.payoutId]);
    expect(manual).toMatchObject({ paidPence: byHand.netPence, owedPence: 0 });
    expect(manual!.lines).toEqual([
      expect.objectContaining({ payoutId: byHand.payoutId, status: 'paid', paidOn: '2026-10-13' }),
    ]);
    expect(paid).toMatchObject({ run: { runId: run.runId }, paidPence: 5000, owedPence: 0 });

    // Nobody else's pay is his, and the other business holds none of it.
    const someoneElse = await first((scope) =>
      handymanWeeklyStatements(scope, seeded.first.parties.vatContractor, new Date('2026-10-14T10:00:00Z')),
    );
    expect(someoneElse.weeks.flatMap((week) => week.lines.map((line) => line.payoutId))).not.toContain(
      byHand.payoutId,
    );
    const elsewhere = await withBusiness(t.db, seeded.second, (scope) =>
      handymanWeeklyStatements(scope, handyman, new Date('2026-10-14T10:00:00Z')),
    );
    expect(elsewhere.weeks).toEqual([]);
  });
});

it('finds exact identifiers independently of jobs and within the business', async () => {
  const phone = '+447700900202';
  const found = await first((scope) => deskErasurePerson(scope, '07700 900202'));
  expect(found.person).toMatchObject({ partyId: seeded.first.parties.tenant, jobCount: 0, contactCount: 1 });
  expect(await withBusiness(t.db, seeded.second, (scope) => deskErasurePerson(scope, phone))).toEqual({
    person: null,
  });
  expect(
    (await first((scope) => deskErasurePerson(scope, ' CUSTOMER@handy-services.example.invalid '))).person,
  ).toMatchObject({ partyId: seeded.first.parties.customer, contactCount: 2 });
  expect(await first((scope) => deskErasurePerson(scope, 'Test'))).toEqual({ person: null });
});

it('places a failed run payout settled manually in the settlement week without run metadata', async () => {
  const other = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.second, work);
  const now = new Date('2026-10-09T07:00:00Z');
  const run = await runWeeklyPayouts(
    t.db,
    seeded.second,
    { weekEndingOn: '2026-10-09', now },
    {
      provider: createRecordedBankProvider(
        {
          provider: 'revolut',
          transfers: [{ reference: 'rb_failed_manual', status: 'failed', failure: 'insufficient_funds' }],
        },
        { now: () => now },
      ),
    },
  );
  const failed = run.failed[0]!;
  expect(failed).toBeDefined();
  await other((scope) =>
    markPayoutPaid(scope, {
      payoutId: failed.payoutId,
      provider: 'manual_bank_transfer',
      providerReference: 'manual_after_failure',
      paidAt: new Date('2026-10-13T12:00:00Z'),
      by: TEST,
    }),
  );
  const view = await other((scope) =>
    handymanWeeklyStatements(scope, seeded.second.parties.contractor, new Date('2026-10-14T10:00:00Z')),
  );
  const week = view.weeks.find((week) => week.lines.some((line) => line.payoutId === failed.payoutId));
  expect(week).toMatchObject({ weekEndingOn: '2026-10-16', upcoming: false, run: null, owedPence: 0 });
  expect(week!.paidPence).toBeGreaterThan(0);
  await other((scope) =>
    reversePayout(scope, {
      payoutId: failed.payoutId,
      reason: 'paid_in_error',
      by: partyActor(seeded.second.parties.operator),
      at: new Date('2026-10-14T12:00:00Z'),
    }),
  );
  for (const now of [new Date('2026-10-14T13:00:00Z'), new Date('2026-10-21T13:00:00Z')]) {
    const reversed = await other((scope) =>
      handymanWeeklyStatements(scope, seeded.second.parties.contractor, now),
    );
    expect(reversed.weeks).toEqual([
      expect.objectContaining({
        upcoming: false,
        run: null,
        paidPence: 0,
        owedPence: 0,
        lines: [expect.objectContaining({ payoutId: failed.payoutId, status: 'reversed' })],
      }),
    ]);
  }
});
