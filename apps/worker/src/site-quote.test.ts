/**
 * A quote made on site, HandyCam's New quote (`docs/desk-rulebook.md` S1 to S6; the accepted plan's
 * part new-quote): the handyman types a customer's new work, Handy drafts the job's first quote with
 * the desk's drafter, and the price writer keeps it a draft only Ben sees. Every path here ends with no
 * message, no quote link and no approved version for the customer. An embedded Postgres, a scripted
 * model and the real worker function; everyone is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeModelClient, type QuoteAgentOutput } from '@handy-os/agents';
import { queueMaxAttempts, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  assignLead,
  openSiteQuote,
  reportSiteQuote,
  setHandycamEnabled,
  siteQuoteOf,
  watchUnsentQuotes,
} from '@handy-os/orchestration';
import { addTestJob, markTestJobScheduled } from '@handy-os/orchestration/testing';
import {
  approveForPicks,
  approveOrEditQuote,
  loadQuoteForJob,
  setHandymanRateCard,
  previewManualQuote,
  QuoteEditRejectedError,
  releaseHeldPrice,
  sendManualQuote,
  reviseHeldPrice,
} from '@handy-os/quoting';
import { createFakePaymentProvider } from '@handy-os/money';
import { recordImportedBooking } from '@handy-os/scheduling';
import { queueHandlers } from './handlers';
import { priceSiteQuoteJob } from './site-quote';

const TEST = systemActor('test');
/** Wednesday 7 October 2026, 09:30 in the UK. */
const NOW = new Date('2026-10-07T08:30:00Z');
const SAID = 'Please replace the leaking bathroom tap cartridge and re-seal the basin';

const ANSWER: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace the bathroom tap cartridge and re-seal',
      hours: 1.5,
      materials: [],
      confidence: 0.9,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: ['The basin is sound'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'Replace the cartridge and re-seal the basin.',
};

let t: TestDatabase;
let business: SeededBusiness;
const handyman = () => business.parties.contractor;
let day = 0;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
});
afterAll(async () => {
  await t.close();
});

/** A job of his today at the customer's home: the one his New quote list names. */
async function fromJob(): Promise<string> {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: [],
    postcode: `NG1 ${day % 9}A${String.fromCharCode(65 + Math.floor(day++ / 9))}`,
    title: 'Fix a tap',
  });
  await withBusiness(t.db, business, async (scope) => {
    await recordImportedBooking(
      scope,
      {
        jobId,
        contractorPartyId: handyman(),
        days: [`2026-10-${String(7 + (day % 7)).padStart(2, '0')}`],
        slot: Math.floor(day / 7) % 2 ? 'pm' : 'am',
        minutes: 5,
        by: TEST,
      },
      NOW,
    );
    await assignLead(scope, { jobId, contractorPartyId: handyman(), by: TEST }, NOW);
    await markTestJobScheduled(scope, jobId);
  });
  return jobId;
}

/** He taps New quote for the customer, types what they want, and sends it. */
async function typed(words = SAID) {
  const from = await fromJob();
  const opened = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
  const reported = await reportSiteQuote(
    t.db,
    business,
    { jobId: opened.jobId, byPartyId: handyman(), description: words },
    NOW,
  );
  return { ...opened, from, reported };
}

const price = (siteQuoteId: string, client: FakeModelClient) =>
  priceSiteQuoteJob(t.db, business, { siteQuoteId }, NOW, {
    quoteAgent: { client, vroom: null, now: () => NOW },
  });
const statusOf = async (jobId: string) =>
  withBusiness(t.db, business, async (scope) => (await siteQuoteOf(scope, jobId))!);
const cards = (jobId: string) =>
  t.admin('select reason from exceptions where business_id = $1 and job_id = $2', [
    business.businessId,
    jobId,
  ]);

/** Nothing left for the customer: no quote link or other quote job queued, and a later sweep approves nothing. */
const neverSentToCustomer = async (jobId: string) => {
  await watchUnsentQuotes(t.db, business, { now: new Date(NOW.getTime() + 3 * 60 * 60_000) });
  const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId));
  expect(quote?.current?.status ?? 'draft').toBe('draft');
  expect(
    await t.admin(
      "select type from queue.jobs where business_id = $1 and type like 'quote.%' and payload::text like $2",
      [business.businessId, `%${jobId}%`],
    ),
  ).toEqual([]);
};

describe('New quote through the worker', () => {
  it('makes a separate job for the same customer and home, and drafts it from his words', async () => {
    const made = await typed();
    expect(made.jobId).not.toBe(made.from);
    expect(made.reported.status).toBe('pricing');
    const client = new FakeModelClient({ specialist: () => ANSWER });
    expect(await price(made.siteQuoteId, client)).toBe('priced');
    expect(client.calls[0]!.user).toContain(SAID);
    const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, made.jobId));
    expect(quote?.current?.status).toBe('draft');
    expect(quote?.current?.lines.map((line) => line.description)).toEqual([
      'Replace the bathroom tap cartridge and re-seal',
    ]);
    const [job] = await t.admin<{ same_customer: boolean; same_home: boolean }>(
      `select n.customer_party_id = f.customer_party_id as same_customer, n.property_id = f.property_id as same_home
         from jobs n, jobs f where n.id = $1 and f.id = $2`,
      [made.jobId, made.from],
    );
    expect(job).toEqual({ same_customer: true, same_home: true });
    expect((await statusOf(made.jobId)).status).toBe('priced');
    // Ben's card is the one that lets him price it by hand; the held-price card would offer Send.
    expect(await cards(made.jobId)).toEqual([{ reason: 'site_quote_unpriced' }]);
    await neverSentToCustomer(made.jobId);
    // A repeat finds nothing left to price.
    expect(await price(made.siteQuoteId, client)).toBe('skipped');
    expect(client.calls).toHaveLength(1);
  });
});

describe('zero customer sends, on every path', () => {
  const unsent = async (jobId: string, reason: string) => {
    expect(await statusOf(jobId)).toMatchObject({ status: 'with_ben', benReason: reason });
    expect(await cards(jobId)).toEqual([{ reason: 'site_quote_unpriced' }]);
    await neverSentToCustomer(jobId);
  };

  it('sends gas work named in his words to Ben before any model is asked', async () => {
    const made = await typed('Please fit a new gas hob and move the gas pipe');
    expect(made.reported.status).toBe('with_ben');
    const client = new FakeModelClient({ specialist: () => ANSWER });
    expect(await price(made.siteQuoteId, client)).toBe('skipped');
    expect(client.calls).toHaveLength(0);
    await unsent(made.jobId, 'gas');
  });

  it('sends asbestos named in his words to Ben', async () => {
    const made = await typed('Take down the artex ceiling, it may contain asbestos');
    await unsent(made.jobId, 'asbestos');
  });

  it('sends tree work to Ben', async () => {
    const made = await typed('Please fell the tree at the bottom of the garden');
    await unsent(made.jobId, 'tree_work');
  });

  it('sends a draft with a question the customer would have to answer to Ben to clarify', async () => {
    const made = await typed();
    const unsure: QuoteAgentOutput = {
      ...ANSWER,
      open_questions: [{ question: 'Is the basin ceramic or steel?', impact: 'high', field: null }],
    };
    expect(await price(made.siteQuoteId, new FakeModelClient({ specialist: () => unsure }))).toBe('held');
    await unsent(made.jobId, 'clarify');
  });

  it('never holds or sends a draft under the price floor: Ben has it unpriced', async () => {
    // His own card pays more an hour than Handy's card charges for plumbing.
    await withBusiness(t.db, business, (scope) =>
      setHandymanRateCard(scope, {
        partyId: business.parties.contractor,
        hourlyPence: 8000,
        minimumChargePence: 6000,
        materialsMarkupBps: 2700,
        by: TEST,
      }),
    );
    try {
      const made = await typed();
      // The economics check reads the card of the handyman the job has.
      await withBusiness(t.db, business, (scope) =>
        assignLead(scope, { jobId: made.jobId, contractorPartyId: handyman(), by: TEST }, NOW),
      );
      expect(await price(made.siteQuoteId, new FakeModelClient({ specialist: () => ANSWER }))).toBe('held');
      expect(await statusOf(made.jobId)).toMatchObject({ status: 'with_ben', benReason: 'outside' });
      // The price writer's own below-floor card comes with Ben's; the draft under it still goes nowhere.
      expect(await cards(made.jobId)).toEqual(
        expect.arrayContaining([{ reason: 'site_quote_unpriced' }, { reason: 'quote_economics' }]),
      );
      await neverSentToCustomer(made.jobId);
    } finally {
      await withBusiness(t.db, business, (scope) =>
        setHandymanRateCard(scope, {
          partyId: business.parties.contractor,
          hourlyPence: 1000,
          minimumChargePence: 6000,
          materialsMarkupBps: 1500,
          by: TEST,
        }),
      );
    }
  });

  it('refuses every Send of a priced draft, and the drafter never approves it', async () => {
    const made = await typed();
    await price(made.siteQuoteId, new FakeModelClient({ specialist: () => ANSWER }));
    const version = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, made.jobId)))!
      .current!;
    const operator = business.parties.operator;
    await expect(
      releaseHeldPrice(t.db, business, { versionId: version.id, byPartyId: operator }, NOW),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
    await expect(
      reviseHeldPrice(t.db, business, { versionId: version.id, byPartyId: operator, edit: {} }, NOW),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
    await expect(
      approveOrEditQuote(t.db, business, { versionId: version.id, byPartyId: operator }, NOW),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
    expect(await withBusiness(t.db, business, (scope) => approveForPicks(scope, version.id, NOW))).toBe(
      false,
    );
    await neverSentToCustomer(made.jobId);
  });

  it('leaves Ben free to set a manual price on an unpriced site job', async () => {
    const made = await typed('Please fit a new gas hob and move the gas pipe');
    const request = {
      jobs: [
        {
          lineKey: 'work',
          title: 'Fit the hob',
          category: 'plumbing_minor',
          minutes: 120,
          materials: [],
          steps: [],
          assumptions: [],
          notIncluded: [],
        },
      ],
    };
    const byPartyId = business.parties.operator;
    const preview = await previewManualQuote(t.db, business, { jobId: made.jobId, byPartyId, request });
    const sent = await sendManualQuote(t.db, business, {
      jobId: made.jobId,
      byPartyId,
      request,
      previewKey: preview.previewKey,
    });
    const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, made.jobId));
    expect(quote?.current?.id).toBe(sent.versionId);
    expect(quote?.current?.status).toBe('approved');
  });
});

describe('opening it', () => {
  it('gives a double tap on New quote the same job', async () => {
    const from = await fromJob();
    const first = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    const again = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    expect(again).toEqual(first);
  });

  it('leaves one job for two taps at once', async () => {
    const from = await fromJob();
    const taps = await Promise.all([
      openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
      openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
    ]);
    expect(taps[1]).toEqual(taps[0]);
    const [count] = await t.admin<{ n: string }>(
      'select count(*) as n from site_quotes where business_id = $1 and from_job_id = $2',
      [business.businessId, from],
    );
    expect(Number(count?.n)).toBe(1);
  });

  // Review finding 2 (HAO-2144): the switch gates the list, so it gates both writes too.
  it('stops both writes while handyman.handycam is off, and takes them again once it is on', async () => {
    const from = await fromJob();
    const made = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    const off = () => withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, false, TEST));
    await off();
    try {
      await expect(
        openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
      ).rejects.toThrow(/not_found/);
      await expect(
        reportSiteQuote(t.db, business, { jobId: made.jobId, byPartyId: handyman(), description: SAID }, NOW),
      ).rejects.toThrow(/not_found/);
    } finally {
      await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
    }
    await expect(
      openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
    ).resolves.toEqual(made);
    await expect(
      reportSiteQuote(t.db, business, { jobId: made.jobId, byPartyId: handyman(), description: SAID }, NOW),
    ).resolves.toMatchObject({ status: 'pricing' });
  });

  it('refuses his words for a job that has no quote being made on site', async () => {
    const other = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: [],
      postcode: 'NG1 8ZZ',
      title: 'Not a site quote',
    });
    await expect(
      reportSiteQuote(t.db, business, { jobId: other, byPartyId: handyman(), description: SAID }, NOW),
    ).rejects.toThrow(/not_found/);
  });

  it('refuses a job that is not his booked job this week', async () => {
    const other = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: [],
      postcode: 'NG1 9ZZ',
      title: 'Not his',
    });
    await expect(
      openSiteQuote(t.db, business, { fromJobId: other, byPartyId: handyman() }, NOW),
    ).rejects.toThrow(/not_found/);
  });
});

describe('pricing that cannot finish', () => {
  // Review finding 5 (HAO-2144): a screen must not say Handy is pricing for ever once the tries are spent.
  const run = async (siteQuoteId: string, attempt: number) => {
    // A clock that throws fails every try the way an outage would.
    const failing = new FakeModelClient({ specialist: () => ANSWER });
    const handlers = queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
      quoteAgent: {
        client: failing,
        vroom: null,
        now: () => {
          throw new Error('the pricing service is down');
        },
      },
    });
    return handlers['site_quote.price'](
      {
        id: randomUUID(),
        businessId: business.businessId,
        type: 'site_quote.price',
        payload: { siteQuoteId },
        attempt,
      },
      NOW,
    );
  };

  it('is tried again until the last try, then goes to Ben with nothing sent', async () => {
    const made = await typed();
    await expect(run(made.siteQuoteId, 1)).rejects.toThrow();
    expect((await statusOf(made.jobId)).status).toBe('pricing');
    expect(await run(made.siteQuoteId, queueMaxAttempts('site_quote.price'))).toBe('held');
    expect(await statusOf(made.jobId)).toMatchObject({ status: 'with_ben', benReason: 'outside' });
    expect(await cards(made.jobId)).toEqual([{ reason: 'site_quote_unpriced' }]);
  });
});
