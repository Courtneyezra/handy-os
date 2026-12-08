/**
 * The Pick a day price is the middle of the ways to book, whatever the customer's factor (HAO-611 piece 12:
 * "Let us pick stays below Pick a day and Priority stays above it"). One invented quote is drafted with
 * prices following the customer off and on, and the quote page's ways are read for each: the factor
 * moves them, and the order of the ways holds. Invented people, an embedded Postgres, the fake providers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { QUOTE_PAGE_ROUTES, QuotePageView } from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import { loadCustomerPriceConfig } from '@handy-os/quoting';
import { partyActor } from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
} from '@handy-os/money';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_customer_price_test_only';

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let payments: FakePaymentProvider;
let routes: (request: Request) => Promise<Response>;
let now: Date;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
}, 120_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  now = NOW;
  payments = createFakePaymentProvider({ now: () => now });
  routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: WEB,
    now: () => now,
    onError: (error) => console.error(error),
  });
});

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const page = async (token: string) =>
  QuotePageView.parse(await (await routes(new Request(`${API}${path('view', token)}`))).json());

const founder = partyActor('00000000-0000-4000-8000-000000000001');
const setFactor = (patch: Record<string, unknown>) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const stored = await loadCustomerPriceConfig(scope);
    await writeSetting(scope, {
      key: 'quoting.customer_price',
      value: { ...stored, ...patch },
      by: founder,
      reason: 'test',
      at: NOW,
    });
  });

async function waysFor() {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, seeded.first, {
    handyman,
    threeLines: true,
    choice: { explanation: 'A dripping tap, three shelves and a sticking door, in one visit.', now: NOW },
  });
  const tiers = (await page(fixture.token)).quote!.dateTiers;
  const price = (tier: string) => tiers.find((x) => x.tier === tier)?.totalPence;
  return {
    pickADay: price('pick_a_day')!,
    priority: price('priority'),
    flex: price('flex'),
    relax: price('relax'),
  };
}

describe('the ways to book under a customer factor', () => {
  it('moves each way with the factor and keeps Let us pick below Pick a day and Priority above it', async () => {
    const plain = await waysFor();
    await setFactor({
      mode: 'apply',
      noticeLive: true,
      reachBps: 500,
      centres: { 'unknown:other:returning': 400, 'unknown:other:new': 400 },
    });
    const moved = await waysFor();
    expect(moved.pickADay).toBeGreaterThan(plain.pickADay);
    for (const ways of [plain, moved]) {
      const cheaper = [ways.flex, ways.relax].filter((p): p is number => p !== undefined);
      expect(cheaper.length).toBeGreaterThan(0);
      for (const p of cheaper) expect(p).toBeLessThan(ways.pickADay);
      expect(ways.priority).toBeDefined();
      expect(ways.priority!).toBeGreaterThan(ways.pickADay);
    }
  });
});
