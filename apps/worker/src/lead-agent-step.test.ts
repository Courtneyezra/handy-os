/**
 * The £50 price step on the desk's own reads: a total £1 to £5 over a £50 step is told as just under it.
 * Once she has paid, the desk reads what she was charged, has paid and has left to pay.
 */
import { type LeadCase } from '@handy-os/agents';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor, type PricedLine } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadCaseFile } from '@handy-os/desk';
import {
  addInvoiceLines,
  openCheckout,
  paymentTermsOf,
  recordPaymentRequested,
  settleCheckout,
  type QuotedLine,
} from '@handy-os/money';
import {
  attachClaimCheckout,
  instantBookingPaid,
  startInstantBooking,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import {
  approveForPicks,
  deliverApprovedQuote,
  draftAgentQuote,
  judgeInstantPrice,
  loadQuoteForJob,
} from '@handy-os/quoting';
import { expect, it } from 'vitest';
import { leadAgentFor } from './lead-agent';

const BY = systemActor('test');
/** A 30% deposit of the labour, to the pound, and 5% off for paying in full. */
const TERMS = paymentTermsOf(30, 5);
/** Monday 30 November 2026: Tuesday and Wednesday are the days inside 48 hours. */
const NOW = new Date('2026-11-30T10:00:00Z');
/** The desk's read of a quote drafted from one door-fitting line of this many minutes. */
async function deskReadFor(
  minutes: number,
  key: string,
  /** A checkout she paid on the quote page: the lines it charged and how she chose to pay. */
  paid?: {
    lines: PricedLine[];
    option: 'deposit_then_balance' | 'pay_in_full';
    /** An option she added on her booked page afterwards: its line joins the invoice. */
    addedAfterBooking?: QuotedLine;
    extraWorkAccepted?: boolean;
  },
) {
  // A database of its own: a second job in one business shares the handymen's room and is not approved.
  const t = await createTestDatabase();
  try {
    const business = (await seedTestBusinesses(t.db)).first;
    const scoped = <T>(run: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, run);

    const handyman = await addTestHandyman(t.db, business, {
      skills: ['carpentry'],
      days: [0, 1, 2, 3, 4, 5, 6],
      now: NOW,
    });
    await scoped((scope) =>
      vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['carpentry'],
      location: TEST_CENTRE,
      postcode: 'NG5 1AA',
    });
    const draft = await draftAgentQuote(t.db, business, {
      jobId,
      pricedForPartyId: handyman,
      lines: [
        {
          lineKey: 'door',
          description: 'Ease the sticking door',
          category: 'door_fitting',
          minutes,
          materials: [],
          confidence: 0.95,
          assumptions: [],
        },
      ],
      openQuestions: [],
      explanation: 'One door.',
      flexDays: {},
      attemptKey: `test:${key}:${jobId}`,
    });
    const { quoteId } = (await scoped((scope) => loadQuoteForJob(scope, jobId)))!;
    await scoped((scope) =>
      judgeInstantPrice(scope, {
        quoteId,
        jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: [0.95],
        openQuestionImpacts: [],
        by: BY,
        attemptKey: `test:${key}:${jobId}`,
        now: NOW,
      }),
    );
    expect(await scoped((scope) => approveForPicks(scope, draft.versionId, NOW))).toBe(true);
    expect(
      await deliverApprovedQuote(t.db, business, {
        jobId,
        quoteId,
        versionId: draft.versionId,
        providers: createFakeProviders(),
        publicSiteOrigin: 'https://quotes.example.invalid',
        now: NOW,
      }),
    ).toBe(true);
    if (paid) {
      // As her page books Handy's price: the first day the handyman can start is claimed, paid for,
      // then booked to him.
      const reference = `test-payment:${key}`;
      await scoped(async (scope) => {
        const { claimId } = await startInstantBooking(
          scope,
          { jobId, day: '2026-12-02', slot: 'am', by: BY, holdMinutes: 60 },
          NOW,
        );
        const { checkout } = await openCheckout(
          scope,
          {
            jobId,
            quoteVersionId: draft.versionId,
            lines: paid.lines,
            bookingId: null,
            paymentOption: paid.option,
            expiresAt: new Date(NOW.getTime() + 60 * 60_000),
            terms: TERMS,
            by: BY,
          },
          NOW,
        );
        await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BY }, NOW);
        await recordPaymentRequested(scope, {
          checkoutId: checkout.id,
          provider: 'fake',
          providerReference: reference,
          payUrl: `https://pay.example.invalid/${reference}`,
          by: BY,
        });
        await settleCheckout(scope, {
          provider: 'fake',
          providerReference: reference,
          amountPence: checkout.amountPence,
          receivedAt: NOW,
          by: BY,
        });
        expect(await instantBookingPaid(scope, { jobId, checkoutId: checkout.id }, NOW)).toMatchObject({
          dated: true,
        });
        if (paid.addedAfterBooking)
          await addInvoiceLines(scope, {
            jobId,
            lines: [paid.addedAfterBooking],
            by: BY,
            additionKey: `test:${key}`,
          });
      });
      if (paid.extraWorkAccepted) {
        await t.admin('set session_replication_role = replica');
        await t.admin(
          `insert into extra_work (business_id, job_id, quote_version_id, line_key, status, booked_minutes, accepted_by) values ($1, $2, $3, 'extra', 'accepted', 160, $4)`,
          [business.businessId, jobId, draft.versionId, business.parties.customer],
        );
        await t.admin('set session_replication_role = origin');
      }
    }
    const held = (await scoped((scope) => loadCaseFile(scope, business.caseFileId)))!;
    const leadCase: LeadCase = {
      caseId: held.file.id,
      jobId,
      state: 'quoted',
      thread: [],
      channel: 'whatsapp',
      window: { open: true },
      identity: { proven: true },
      workingHours: true,
      brief: { category: null, fields: {}, questions: [] },
      questionsAsked: 0,
      callOffered: false,
      prefersText: false,
      spokeToPerson: false,
      quote: { ref: quoteId, status: 'sent' },
      repliesToday: 0,
      humanHoldsThread: false,
    };
    const read = await leadAgentFor(t.db, business, () => NOW).ports(held.file, leadCase).readQuote!(quoteId);
    const [row] = await t.admin<{ total_pence: number }>(
      'select total_pence from quote_versions where id = $1',
      [draft.versionId],
    );
    const [d] = await t.admin<{ deposit_pence: number }>(
      'select deposit_pence from quote_versions where id = $1',
      [draft.versionId],
    );
    return { read, rawTotalPence: row!.total_pence, rawDepositPence: d!.deposit_pence };
  } finally {
    await t.close();
  }
}

it('tells the desk the page’s price: a total £203 as just under it, an exact one as it is', async () => {
  const over = await deskReadFor(182, 'over');
  const raw = over.rawTotalPence;
  // £1 to £5 over a £50 step, so the page shows £199 and the desk says what the page says.
  expect(raw).toBe(20_300);
  // The deposit is 30% of the labour to the pound: £61 before the step, £60 after it.
  expect(over.rawDepositPence).toBe(6_100);
  expect(over.read?.totalPence).toBe(19_900);
  expect(over.read?.depositPence).toBe(6_000);

  const exact = await deskReadFor(170, 'exact');
  expect(exact.read?.totalPence).toBe(exact.rawTotalPence);
  expect(exact.read?.totalPence).toBe(19_000);
}, 240_000);

/** The door's £179 of labour, as a checkout charges it. */
const DOOR: PricedLine = {
  category: 'door_fitting',
  kind: 'labour',
  grossPence: 17_900,
  vatRate: 'standard',
  vatRateBps: 2_000,
};
/** The retired Fixed-price guarantee's £21, as a job paid before it was dropped still carries it. */
const GUARANTEE_LINE: PricedLine = {
  category: 'fixed_price_cover_fee',
  kind: 'fee',
  grossPence: 2_100,
  vatRate: 'standard',
  vatRateBps: 2_000,
};

// A paid quote's figures (Dec 2026): the desk stated the quote version's total and deposit to a
// customer who had paid, which can differ from her invoice and from what her page shows.
it('tells the desk what she paid in full, after the pay-in-full saving, not the quote’s figures', async () => {
  const { read, rawTotalPence } = await deskReadFor(160, 'paid-in-full', {
    lines: [DOOR],
    option: 'pay_in_full',
  });
  // £179 less 5% (£8.95) is £170.05, all of it paid.
  expect(read?.paid).toEqual({ totalPence: 17_005, paidPence: 17_005, balancePence: 0 });
  expect(rawTotalPence).toBe(17_900);
}, 240_000);

it('tells the desk what a job paid with the guarantee line was charged, not a fresh read of the quote', async () => {
  const { read } = await deskReadFor(160, 'paid', {
    lines: [DOOR, GUARANTEE_LINE],
    option: 'deposit_then_balance',
  });
  // £200 charged with the line; the deposit is 30% of the £179 labour to the pound (£53.70, so £54).
  expect(read?.paid).toEqual({ totalPence: 20_000, paidPence: 5_400, balancePence: 14_600 });
}, 240_000);

it('adds an option she bought after booking to what the desk says she has left to pay', async () => {
  const { read } = await deskReadFor(160, 'paid-option', {
    lines: [DOOR, GUARANTEE_LINE],
    option: 'deposit_then_balance',
    addedAfterBooking: {
      category: 'other',
      labourPence: 1_500,
      materialsPence: 0,
      adjustmentPence: 0,
      vatRateBps: 2_000,
    },
  });
  // The £15 option goes on top of the £200 charged; the £54 deposit paid stays as it was.
  expect(read?.paid).toEqual({ totalPence: 21_500, paidPence: 5_400, balancePence: 16_100 });
}, 240_000);

it('tells the desk the job as it now stands once extra work is accepted, as her page does', async () => {
  // She booked £160 of labour, at a cheaper day than the quote's £179, with the guarantee line.
  const { read, rawTotalPence } = await deskReadFor(160, 'paid-extra', {
    lines: [{ ...DOOR, grossPence: 16_000 }, GUARANTEE_LINE],
    option: 'deposit_then_balance',
    extraWorkAccepted: true,
  });
  // The quote as it now stands (£179) with the fee lines already on her invoice (the £21 line), less
  // the £48 deposit (30% of £160) she paid.
  expect(rawTotalPence).toBe(17_900);
  expect(read?.paid).toEqual({ totalPence: 20_000, paidPence: 4_800, balancePence: 15_200 });
}, 240_000);
