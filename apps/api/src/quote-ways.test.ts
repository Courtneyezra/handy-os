/**
 * Intent: HAO-611's approved plan, piece 5 (the captain's per-quote Priority answer): per quote the
 * ways to book follow the job and the customer's request. A part to order withholds Priority from the page, its checkout and the desk's account of the page; an urgent
 * customer's page recommends Priority, and one who cannot have it is told the soonest day.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openConversation } from '@handy-os/desk/testing';
import { createCaseFile, loadCaseFile, saveCaseFile } from '@handy-os/desk';
import { QUOTE_PAGE_ROUTES, QuotePageView, systemActor, type CustomerTimeframe } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  instantPagePriority,
  instantPageToday,
  setContractorProfile,
  vetHandyman,
} from '@handy-os/orchestration';
import { loadQuoteForJob } from '@handy-os/quoting';
import { setTypedDay } from '@handy-os/scheduling';
import { eq } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK: Priority reaches the 7th and 8th. */
const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('quote-ways-test');
const URGENT: CustomerTimeframe = { urgency: 'urgent', byDate: null, label: 'invented urgent words' };

let t: TestDatabase;
let businesses: Awaited<ReturnType<typeof seedTestBusinesses>>;
let business: SeededBusiness;
let routes: (request: Request) => Promise<Response>;
beforeAll(async () => {
  t = await createTestDatabase();
  businesses = await seedTestBusinesses(t.db);
  business = businesses.first;
  routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'whsec_quote_ways_test_only',
    publicBaseUrl: `${API}/`,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
}, 120_000);
afterAll(() => t.close());

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const page = async (token: string) => {
  const response = await routes(new Request(`${API}${path('view', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
};
const tiersOf = (view: QuotePageView) => view.quote!.dateTiers.map((tier) => tier.tier);

const wanted = (of: SeededBusiness, jobId: string, timeframe: CustomerTimeframe) =>
  withBusiness(t.db, of, async (scope) => {
    await scope.tx.update(schema.jobs).set({ customerTimeframe: timeframe }).where(eq(schema.jobs.id, jobId));
    await appendEvent(scope, {
      type: 'job.customer_timeframe_recorded',
      actor: TEST,
      subjectId: jobId,
      payload: {},
      idempotencyKey: `ways:timeframe:${jobId}`,
    });
  });

let handymen = 0;
const quoted = async (timeframe: CustomerTimeframe | null = null, partToOrder = false) => {
  const handyman = await seedFixtureHandyman(t.db, business, `Ways Handyman ${++handymen}`, NOW);
  const fixture = await seedQuoteFixture(t.db, business, {
    handyman,
    choice: { explanation: 'Three small jobs', now: NOW, partToOrder },
  });
  if (timeframe) await wanted(business, fixture.jobId, timeframe);
  return { ...fixture, handyman };
};

/** The desk's record that she is comparing prices. */
const comparingPrices = async (jobId: string) => {
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'I am getting a few quotes', at: NOW.toISOString() },
    { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
  );
  await withBusiness(t.db, business, (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId,
      by: TEST,
    }),
  );
  await withBusiness(t.db, business, async (scope) => {
    const held = (await loadCaseFile(scope, file.id))!;
    held.file.context = {
      signals: [],
      marks: [],
      picture: {
        version: 1,
        facts: [{ dimension: 'priceSensitivity', value: 'explicitly_comparing', status: 'confirmed' }],
      },
    } as unknown as NonNullable<typeof held.file.context>;
    await saveCaseFile(scope, held, { by: TEST, now: NOW });
  });
};

const checkout = (token: string, tier: string, day: string) =>
  routes(
    new Request(`${API}${path('checkout', token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tier,
        day,
        slot: 'am',
        paymentOption: 'deposit_then_balance',
        startWithinCancellationPeriod: true,
      }),
    }),
  );

describe('the way the page recommends', () => {
  it('is Pick a day with nothing read, and Priority for an urgent customer', async () => {
    const plain = await page((await quoted()).token);
    expect(plain.wayAdvice).toEqual({ recommend: 'pick_a_day' });
    expect(tiersOf(plain)).toContain('priority');
    const urgent = await page((await quoted(URGENT)).token);
    expect(urgent.wayAdvice).toEqual({ recommend: 'priority' });
    expect(tiersOf(urgent)).toContain('priority');
  });

  it('is Let us pick for a customer comparing prices', async () => {
    const fixture = await quoted();
    await comparingPrices(fixture.jobId);
    expect((await page(fixture.token)).wayAdvice).toEqual({ recommend: 'let_us_pick' });
  });
});

describe('a job Priority is withheld from', () => {
  it('shows and books no Priority, and gives its days to no cheaper tier', async () => {
    const fixture = await quoted(null, true);
    const view = await page(fixture.token);
    expect(view.wayAdvice).toEqual({ recommend: 'pick_a_day', priorityWithheld: true });
    expect(tiersOf(view)).toEqual(['pick_a_day', 'flex', 'relax']);
    const priority = await checkout(fixture.token, 'priority', '2026-10-07');
    expect([priority.status, await priority.json()]).toEqual([409, { error: 'tier_unavailable' }]);
    const tomorrow = await checkout(fixture.token, 'pick_a_day', '2026-10-07');
    expect([tomorrow.status, await tomorrow.json()]).toEqual([409, { error: 'tier_unavailable' }]);
  });

  it('tells an urgent customer the soonest day, past the window that holds none', async () => {
    const fixture = await quoted(URGENT, true);
    expect((await page(fixture.token)).wayAdvice).toEqual({
      recommend: 'priority',
      priorityWithheld: true,
      soonestDay: '2026-10-09',
    });
  });

  it('names the soonest day too where nobody is free within its reach', async () => {
    const fixture = await quoted(URGENT);
    await withBusiness(t.db, business, async (scope) => {
      for (const day of ['2026-10-06', '2026-10-07', '2026-10-08'])
        await setTypedDay(scope, { partyId: fixture.handyman, day, isAvailable: false, by: TEST }, NOW);
    });
    expect((await page(fixture.token)).wayAdvice).toEqual({
      recommend: 'priority',
      soonestDay: '2026-10-09',
    });
  });

  // Handy's price with no handyman yet: today still sells at Priority's price with its days all taken.
  it('names no later day while today is still on offer at Priority', async () => {
    const other = businesses.second;
    const handyman = await seedFixtureHandyman(t.db, other, 'Today Handyman', NOW);
    // Handy's price is approved with nobody holding the job only where a vetted handyman fits it.
    await withBusiness(t.db, other, async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ latitude: 52.9268, longitude: -1.2152, locationSource: 'postcode', postcode: 'NG9 1AA' })
        .where(eq(schema.properties.id, other.propertyId));
      await appendEvent(scope, {
        type: 'property.address_recorded',
        actor: TEST,
        subjectId: other.propertyId,
        payload: {},
        idempotencyKey: `ways:property:${other.propertyId}`,
      });
      await setContractorProfile(
        scope,
        {
          partyId: handyman,
          skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'door_fitting', 'general'],
          radiusMiles: 10,
          base: { latitude: 52.9268, longitude: -1.2152 },
          by: TEST,
        },
        // The seed set a profile at NOW; the same instant would repeat its event.
        new Date(NOW.getTime() + 1),
      );
      await vetHandyman(
        scope,
        { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: TEST },
        NOW,
      );
      for (const day of ['2026-10-07', '2026-10-08'])
        await setTypedDay(scope, { partyId: handyman, day, isAvailable: false, by: TEST }, NOW);
    });
    const fixture = await seedQuoteFixture(t.db, other, {
      handyman: '',
      lead: false,
      choice: { explanation: 'Three small jobs', now: NOW },
    });
    await wanted(other, fixture.jobId, URGENT);
    const view = await page(fixture.token);
    expect(tiersOf(view)).toContain('priority');
    expect(view.wayAdvice).toEqual({ recommend: 'priority' });
  });

  it('is left out of what the desk says the page offers', async () => {
    const offered = (jobId: string) =>
      withBusiness(t.db, business, async (scope) => {
        const version = (await loadQuoteForJob(scope, jobId))!.current!;
        return {
          priority: await instantPagePriority(scope, jobId, version, NOW),
          today: await instantPageToday(scope, jobId, version, NOW),
        };
      });
    const open = await quoted();
    expect((await offered(open.jobId)).priority).toBe(true);
    const withheld = await quoted(null, true);
    expect(await offered(withheld.jobId)).toEqual({ priority: false, today: null });
  });
});
