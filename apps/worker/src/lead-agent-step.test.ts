/**
 * The £50 price step on the desk's own reads: a total £1 to £5 over a £50 step is told as just under it.
 */
import { randomUUID } from 'node:crypto';
import { type LeadCase } from '@handy-os/agents';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor, type PricedLine } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadCaseFile } from '@handy-os/desk';
import { vetHandyman } from '@handy-os/orchestration';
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
/** Monday 30 November 2026: Tuesday and Wednesday are the days inside 48 hours. */
const NOW = new Date('2026-11-30T10:00:00Z');
/** The desk's read of a quote drafted from one door-fitting line of this many minutes. */
async function deskReadFor(
  minutes: number,
  key: string,
  /** A checkout paid while the guarantee line was still charged: its lines and what it took. */
  paid?: {
    lines: PricedLine[];
    amountPence: number;
    optionAddedAfterBooking?: boolean;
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
      // The invoice and payment it points at are not what this reads, so their rows are left out.
      await t.admin('set session_replication_role = replica');
      const invoiceId = randomUUID();
      await t.admin(
        `insert into invoices (business_id, id, job_id, customer_party_id, number, lines, payment_option, total_gross_pence, vat_pence, due_on_acceptance_pence, cis_in_scope)
         values ($1, $2, $3, $4, 900001, $5, 'deposit_then_balance', $6, 0, $7, false)`,
        [
          business.businessId,
          invoiceId,
          jobId,
          business.parties.customer,
          JSON.stringify(paid.lines),
          paid.lines.reduce((sum, line) => sum + line.grossPence, 0),
          paid.amountPence,
        ],
      );
      await t.admin(
        `insert into checkouts (business_id, job_id, quote_version_id, payment_option, lines, terms, amount_pence, expires_at, status, paid_at, invoice_id, payment_id)
         values ($1, $2, $3, 'deposit_then_balance', $4, '{}', $5, $6, 'paid', $6, $7, $8)`,
        [
          business.businessId,
          jobId,
          draft.versionId,
          JSON.stringify(paid.lines),
          paid.amountPence,
          NOW,
          invoiceId,
          randomUUID(),
        ],
      );
      if (paid.extraWorkAccepted)
        await t.admin(
          `insert into extra_work (business_id, job_id, quote_version_id, line_key, status, booked_minutes, accepted_by) values ($1, $2, $3, 'extra', 'accepted', 160, $4)`,
          [business.businessId, jobId, draft.versionId, business.parties.customer],
        );
      if (paid.optionAddedAfterBooking) {
        // The photo report she added after paying: a line of the version and a note of it in its pricing.
        await t.admin(
          `insert into quote_lines select (jsonb_populate_record(null::quote_lines, to_jsonb(l) ||
             jsonb_build_object('id', $2::text, 'line_key', 'service_option:photo_report', 'price_basis', 'service_option', 'position', 99, 'labour_pence', 1500))).*
           from quote_lines l where l.quote_version_id = $1 order by l.position limit 1`,
          [draft.versionId, randomUUID()],
        );
        await t.admin(
          `update quote_versions set pricing = pricing || '{"optionsAddedAfterBooking":["photo_report"]}'::jsonb where id = $1`,
          [draft.versionId],
        );
      }
      await t.admin('set session_replication_role = origin');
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

it('tells the desk what a job paid with the guarantee line was charged, not a fresh read of the quote', async () => {
  // £179 of work and a £21 guarantee line were charged as £200 with a £60 deposit, before the line was dropped.
  const { read } = await deskReadFor(160, 'paid', {
    lines: [
      {
        category: 'door_fitting',
        kind: 'labour',
        grossPence: 17_900,
        vatRate: 'standard',
        vatRateBps: 2_000,
      },
      {
        category: 'fixed_price_cover_fee',
        kind: 'fee',
        grossPence: 2_100,
        vatRate: 'standard',
        vatRateBps: 2_000,
      },
    ],
    amountPence: 6_000,
  });
  expect(read?.totalPence).toBe(20_000);
  expect(read?.depositPence).toBe(6_000);
}, 240_000);

it('adds an option she bought after booking to what the desk says a guarantee-line job was charged', async () => {
  const lines: PricedLine[] = [
    { category: 'door_fitting', kind: 'labour', grossPence: 17_900, vatRate: 'standard', vatRateBps: 2_000 },
    {
      category: 'fixed_price_cover_fee',
      kind: 'fee',
      grossPence: 2_100,
      vatRate: 'standard',
      vatRateBps: 2_000,
    },
  ];
  const before = await deskReadFor(160, 'paid-plain', { lines, amountPence: 6_000 });
  const after = await deskReadFor(160, 'paid-option', {
    lines,
    amountPence: 6_000,
    optionAddedAfterBooking: true,
  });
  expect(before.read?.totalPence).toBe(20_000);
  // The £15 option goes on top of the checkout's £200, as on her page; the deposit paid stays £60.
  expect(after.read?.totalPence).toBe(21_500);
  expect(after.read?.depositPence).toBe(6_000);
}, 240_000);

it('tells the desk the quote as it now stands once extra work is accepted, as her page does', async () => {
  const lines: PricedLine[] = [
    { category: 'door_fitting', kind: 'labour', grossPence: 17_900, vatRate: 'standard', vatRateBps: 2_000 },
    {
      category: 'fixed_price_cover_fee',
      kind: 'fee',
      grossPence: 2_100,
      vatRate: 'standard',
      vatRateBps: 2_000,
    },
  ];
  const { read } = await deskReadFor(160, 'paid-extra', {
    lines,
    amountPence: 6_000,
    extraWorkAccepted: true,
  });
  // The quote's own £179, not the £200 the checkout charged with the guarantee line.
  expect(read?.totalPence).toBe(17_900);
}, 240_000);
