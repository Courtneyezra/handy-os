/**
 * The £50 price step on the desk's own reads: a total £1 to £5 over a £50 step is told as just under it.
 */
import { type LeadCase } from '@handy-os/agents';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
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
  setQuotingSetting,
} from '@handy-os/quoting';
import { expect, it } from 'vitest';
import { leadAgentFor } from './lead-agent';

const BY = systemActor('test');
/** Monday 30 November 2026: Tuesday and Wednesday are the days inside 48 hours. */
const NOW = new Date('2026-11-30T10:00:00Z');
/** The desk's read of a quote drafted from one door-fitting line of this many minutes. */
async function deskReadFor(minutes: number, key: string, coverPercent?: number) {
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
    if (coverPercent !== undefined)
      await scoped((scope) =>
        setQuotingSetting(scope, 'quoting.fixed_price_cover_percent', coverPercent, BY),
      );
    await scoped((scope) =>
      judgeInstantPrice(scope, {
        quoteId,
        jobId,
        scopeVersion: 1,
        modelConfident: coverPercent === undefined,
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

it('tells the desk the page’s own standard price and its stepped total where the guarantee line is carried', async () => {
  // At 12% the £179 of work takes a £21 guarantee line: £200 in all, shown as £199.
  const { read, rawTotalPence } = await deskReadFor(160, 'cover', 12);
  expect(rawTotalPence).toBe(17_900);
  expect(read?.totalPence).toBe(17_900);
  expect(read?.fixedPriceCover).toMatchObject({ coverPence: 2_100, totalWithCoverPence: 19_900 });
}, 240_000);
