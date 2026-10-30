/**
 * Price parity on the customer's quote page across customer context readings (the segmentation
 * design, §6.1; the captain retired segment pricing on 28 Oct 2026). One invented quoted job, its case
 * carrying each reading in turn (every whose-property value with every need, held out, objected, and
 * presented tailored as if switched on): the page's lines, totals and deposit, every date tier's
 * prices, the tiers offered, and the service options with their prices stay what they were with no
 * reading, and so does a priced choice. In the shadow version the whole page is the same. Driven
 * through the real quote routes; an embedded Postgres and fakes, no keys.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  CONTEXT_NEED,
  CONTEXT_PROPERTY,
  QUOTE_PAGE_ROUTES,
  QuoteChoicePrice,
  QuotePageView,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile, loadCaseFile, saveCaseFile, type CustomerContextBlock } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('test');

let t: TestDatabase;
let business: SeededBusiness;
let routes: (request: Request) => Promise<Response>;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => NOW },
    paymentWebhookSecretFor: () => 'context_parity_test_only_secret',
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
}, 120_000);
afterAll(() => t.close());

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);

async function page(token: string): Promise<QuotePageView> {
  const response = await routes(new Request(`${API}${path('view', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
}

async function price(token: string, body: unknown): Promise<QuoteChoicePrice> {
  const response = await routes(
    new Request(`${API}${path('price', token)}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  );
  expect(response.status).toBe(200);
  return QuoteChoicePrice.parse(await response.json());
}

/** What may never change with a reading, even once presentation is tailored: every figure and every set offered. */
const pricesOf = (view: QuotePageView) => ({
  lines: view.quote!.lines.map((line) => ({ key: line.key, pricePence: line.pricePence })),
  totalPence: view.quote!.totalPence,
  deposit: view.quote!.deposit,
  dateTiers: view.quote!.dateTiers.map((tier) => ({
    tier: tier.tier,
    totalPence: tier.totalPence,
    discountPence: tier.discountPence,
    premiumPence: tier.premiumPence,
  })),
  serviceOptions: view.serviceOptions,
});

type Property = (typeof CONTEXT_PROPERTY)[number];
type Need = (typeof CONTEXT_NEED)[number];
interface Reading {
  name: string;
  property: Property;
  need: Need;
  arm?: 'tailored' | 'holdout';
  objected?: boolean;
  presented?: 'tailored' | 'default';
}

const READINGS: Reading[] = [
  ...CONTEXT_PROPERTY.flatMap((property) =>
    CONTEXT_NEED.map((need): Reading => ({ name: `${property} + ${need}`, property, need })),
  ),
  { name: 'held out', property: 'landlord', need: 'urgent', arm: 'holdout' },
  { name: 'objected', property: 'landlord', need: 'urgent', objected: true },
  { name: 'presented tailored', property: 'managing_agent', need: 'price_focused', presented: 'tailored' },
];

const blockFor = (reading: Reading, at: string): CustomerContextBlock => ({
  signals: [],
  reading: {
    n: 1,
    property: { value: reading.property, confidence: 0.95, decided: true },
    need: { value: reading.need, confidence: 0.9, decided: reading.need !== 'none' },
    presented: reading.presented ?? 'default',
    arm: reading.arm ?? 'tailored',
    rulesVersion: 1,
    signalIds: [],
    at,
  },
  marks: [],
  objected: reading.objected ?? false,
});

describe("the quote page's prices whatever the customer context reading", () => {
  it('gives every reading the same figures, tiers and options as no reading at all', async () => {
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, {
      handyman,
      threeLines: true,
      choice: { explanation: 'A tap, three shelves and a sticking door, in one visit.', now: NOW },
    });
    const { file } = openConversation(
      { personId: business.parties.customer, text: 'my tenant says the tap drips', at: NOW.toISOString() },
      { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
    );
    await withBusiness(t.db, business, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: business.conversationId,
        partyId: business.parties.customer,
        jobId: fixture.jobId,
        by: TEST,
      }),
    );
    // The first open locks the price; every view after it is the one compared.
    await page(fixture.token);
    const choice = { tier: 'flex', options: ['photo_report', 'arrival_window'] };
    const baseline = { view: await page(fixture.token), priced: await price(fixture.token, choice) };
    expect(baseline.view.quote!.totalPence).toBeGreaterThan(0);
    expect(baseline.view.serviceOptions?.length).toBeGreaterThan(0);
    expect(baseline.view.quote!.dateTiers.length).toBeGreaterThan(1);

    for (const reading of READINGS) {
      await withBusiness(t.db, business, async (scope) => {
        const held = (await loadCaseFile(scope, file.id))!;
        held.file.context = blockFor(reading, NOW.toISOString());
        await saveCaseFile(scope, held, { by: TEST, now: NOW });
      });
      const view = await page(fixture.token);
      expect(pricesOf(view), reading.name).toEqual(pricesOf(baseline.view));
      expect(await price(fixture.token, choice), reading.name).toEqual(baseline.priced);
      // The shadow version presents nothing: the whole page is the default one.
      expect(view, reading.name).toEqual(baseline.view);
    }
  }, 300_000);
});
