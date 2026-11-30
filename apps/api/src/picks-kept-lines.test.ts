/**
 * Customer picks keeps the customer's quote page abilities: a named offer is on the lines she keeps.
 * Her checkout on his price charges only those lines, at his price, and her declined line is recorded
 * as declined, exactly as on any checkout. Of an either-or pair, Handy's price and his offer are on
 * the option she keeps, and he times both. Invented people; the fake payment provider; no model.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { QUOTE_PAGE_ROUTES, QuoteCheckoutStarted, QuotePicksView, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  makeOffer,
  memoryObjectStore,
  postJobToFeed,
  readFeed,
  setContractorProfile,
  setFeedGuess,
  vetHandyman,
} from '@handy-os/orchestration';
import { judgeInstantPrice, listOwnPrices, loadQuoteForJob, loadQuoteVersion } from '@handy-os/quoting';
import { addDays, ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const BY = systemActor('kept-lines-test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

/** A vetted handyman near the property, whose skills cover the fixtures' work. */
async function vettedSam(): Promise<string> {
  const sam = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  await withBusiness(t.db, business, async (scope) => {
    const [property] = await scope.tx
      .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, business.propertyId),
        ),
      );
    await setContractorProfile(
      scope,
      {
        partyId: sam,
        skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'door_fitting', 'general'],
        radiusMiles: 10,
        base:
          property?.latitude != null && property.longitude != null
            ? { latitude: property.latitude, longitude: property.longitude }
            : null,
        by: BY,
      },
      new Date(NOW.getTime() + 60_000),
    );
    await vetHandyman(scope, { partyId: sam, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW);
  });
  return sam;
}

/** The fixture's quote as customer picks sells it: Handy's price, open to offers. */
async function onSale(sam: string, quote: Partial<Parameters<typeof seedQuoteFixture>[2]> = {}) {
  const fixture = await seedQuoteFixture(t.db, business, { handyman: sam, lead: false, ...quote });
  await withBusiness(t.db, business, (scope) =>
    judgeInstantPrice(scope, {
      quoteId: fixture.quoteId,
      jobId: fixture.jobId,
      scopeVersion: 1,
      modelConfident: false,
      note: null,
      lineConfidences: [0.6, 0.6],
      openQuestionImpacts: ['high'],
      by: BY,
      attemptKey: `kept-lines:${fixture.jobId}`,
      now: NOW,
    }),
  );
  const handy = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  const pricePence = Math.round((handy.totalPence * 1.05) / 100) * 100;
  return { fixture, handy, pricePence };
}

/** Sam's offer on it, 5% over Handy's price, whole pounds, on a day his diary has free. */
async function offered(sam: string, quote: Partial<Parameters<typeof seedQuoteFixture>[2]> = {}) {
  const { fixture, handy, pricePence } = await onSale(sam, quote);
  await withBusiness(t.db, business, (scope) =>
    makeOffer(
      scope,
      {
        jobId: fixture.jobId,
        contractorPartyId: sam,
        pricePence,
        day: addDays(ukDay(NOW), 2),
        slot: 'am',
        extra: 'Bleed the radiators',
      },
      NOW,
    ),
  );

  const payments = createFakePaymentProvider({ now: () => NOW });
  const routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => NOW },
    paymentWebhookSecretFor: () => 'kept-lines-test-secret',
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
  const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
    QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token);
  const picks = async (query = '') =>
    QuotePicksView.parse(await (await routes(new Request(`${API}${path('picks')}${query}`))).json());
  const view = await picks();
  const offer = view.offers.find((o) => o.handyman.firstName === 'Sam')!;
  expect(offer, 'his offer is on her page').toBeDefined();
  const book = async (declined: string[]) => {
    const response = await routes(
      new Request(`${API}${path('bookOffer').replace(':offerId', offer.offerId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paymentOption: 'deposit_then_balance', declined }),
      }),
    );
    expect([response.status, response.status === 200 ? null : await response.clone().text()]).toEqual([
      200,
      null,
    ]);
    QuoteCheckoutStarted.parse(await response.json());
    // His price is the quote that stands, and what the open checkout charges.
    const picked = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
      .current!;
    const [checkout] = await t.admin<{ lines: { grossPence: number }[] }>(
      `select lines from checkouts where business_id = $1 and job_id = $2 and status = 'open'`,
      [business.businessId, fixture.jobId],
    );
    return { picked, charged: checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0) };
  };
  return { fixture, handy, pricePence, view, picks, book };
}

it('charges a named offer on the lines she keeps, at his price, and records her declined line', async () => {
  const { fixture, handy, pricePence, book } = await offered(await vettedSam());

  // She keeps the tap and declines the shelves.
  const shelves = handy.lines.find((line) => /shel/i.test(line.description))!;
  const { picked, charged } = await book([shelves.lineKey]);

  // The checkout charges its kept line only. A kept line is charged as its parts (labour,
  // materials): together, the line at his price.
  expect(picked.totalPence).toBe(pricePence);
  const keptLine = picked.lines.find((line) => line.lineKey !== shelves.lineKey)!;
  expect(charged).toBe(keptLine.linePence);
  expect(charged).toBeLessThan(pricePence);
  // Her answer is on the record: the shelves are declined, the tap kept.
  const answered = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  expect(answered.lines.find((line) => line.lineKey === shelves.lineKey)?.status).toBe('declined');
}, 120_000);

// The founder's choice for a customer who asks for a price two ways: the quote shows both as
// either-or lines and the customer keeps one.
it('prices Handy’s price and his offer on the either-or option she picks, and books that one', async () => {
  const { view, picks, book } = await offered(await vettedSam(), {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door, one of two ways.', now: NOW, doorOption: true },
  });
  const other = await picks('?declined=line_3');
  // The other way of doing the door is the dearer: both prices on the page move up with it.
  expect(other.instant!.totalPence).toBeGreaterThan(view.instant!.totalPence);
  expect(other.offers[0]!.totalPence).toBeGreaterThan(view.offers[0]!.totalPence);

  const { picked, charged } = await book(['line_3']);
  expect(charged).toBe(other.offers[0]!.totalPence);
  expect(picked.lines.map((line) => [line.lineKey, line.status])).toEqual([
    ['line_1', 'accepted'],
    ['line_2', 'accepted'],
    ['line_4', 'accepted'],
  ]);
  expect(picked.totalPence).toBe(charged);
}, 120_000);

// The captain's choice on review: the handyman times the either-or option like any line.
it('has him time the either-or option on the Feed and with his offer, adding it to no total', async () => {
  const sam = await vettedSam();
  const { fixture, pricePence } = await onSale(sam, {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door, one of two ways.', now: NOW, doorOption: true },
  });
  await withBusiness(t.db, business, (scope) => postJobToFeed(scope, fixture.jobId, NOW));
  const [row] = await t.admin<{ id: string }>(
    `select id from feed_posts where business_id = $1 and job_id = $2`,
    [business.businessId, fixture.jobId],
  );
  const postId = row!.id;
  await withBusiness(t.db, business, async (scope) => {
    for (const [part, minutes] of [60, 90, 45, 120].entries())
      await setFeedGuess(scope, { postId, partyId: sam, part, minutes });
  });
  const feed = await withBusiness(t.db, business, (scope) =>
    readFeed(scope, { partyId: sam, plays: true }, { limit: 20 }, { store: memoryObjectStore() }),
  );
  const post = feed.posts.find((item) => item.id === postId)!;
  expect(post.parts.map((part) => [part.title, part.insteadOf])).toEqual([
    ['Fix the dripping kitchen tap', undefined],
    ['Put up three shelves', undefined],
    ['Ease the sticking back door', undefined],
    ['Rehang the back door on new hinges', 2],
  ]);
  expect(post.yourTotalMinutes).toBe(195);
  expect(post.picks!.suggest!.parts).toBe(4);

  const offer = (partMinutes: number[]) =>
    withBusiness(t.db, business, (scope) =>
      makeOffer(
        scope,
        {
          jobId: fixture.jobId,
          contractorPartyId: sam,
          pricePence,
          day: addDays(ukDay(NOW), 3),
          slot: 'am',
          extra: 'Bleed the radiators',
          partMinutes,
        },
        NOW,
      ),
    );
  // A time for the job as sold alone no longer covers its parts.
  await expect(offer([75, 90, 45])).rejects.toMatchObject({ refusal: 'part_times_mismatch' });
  await offer([75, 90, 45, 120]);
  const [own] = await withBusiness(t.db, business, (scope) => listOwnPrices(scope, fixture.jobId));
  const his = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, own!.versionId)))!;
  expect(his.lines.map((line) => line.minutes)).toEqual([75, 90, 45]);
  expect(his.alternatives.map((line) => line.minutes)).toEqual([120]);
}, 120_000);
