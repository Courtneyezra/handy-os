/**
 * Customer picks keeps the customer's quote page abilities: a named offer is on the lines she keeps.
 * Her checkout on his price charges only those lines, at his price, and her declined line is recorded
 * as declined, exactly as on any checkout. Invented people; the fake payment provider; no model.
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
import { makeOffer, setContractorProfile, vetHandyman } from '@handy-os/orchestration';
import { judgeInstantPrice, loadQuoteForJob } from '@handy-os/quoting';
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

it('charges a named offer on the lines she keeps, at his price, and records her declined line', async () => {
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
        skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'general'],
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
  const fixture = await seedQuoteFixture(t.db, business, { handyman: sam, lead: false });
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
  // Sam offers 5% over Handy's price, whole pounds, on a day his diary has free.
  const pricePence = Math.round((handy.totalPence * 1.05) / 100) * 100;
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
  const view = QuotePicksView.parse(await (await routes(new Request(`${API}${path('picks')}`))).json());
  const offer = view.offers.find((o) => o.handyman.firstName === 'Sam');
  expect(offer, 'his offer is on her page').toBeDefined();

  // She keeps the tap and declines the shelves.
  const shelves = handy.lines.find((line) => /shel/i.test(line.description))!;
  const response = await routes(
    new Request(`${API}${path('bookOffer').replace(':offerId', offer!.offerId)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paymentOption: 'deposit_then_balance', declined: [shelves.lineKey] }),
    }),
  );
  expect([response.status, response.status === 200 ? null : await response.clone().text()]).toEqual([
    200,
    null,
  ]);
  QuoteCheckoutStarted.parse(await response.json());

  // His price is the quote that stands; the checkout charges its kept line only.
  const picked = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  expect(picked.totalPence).toBe(pricePence);
  const keptLine = picked.lines.find((line) => line.lineKey !== shelves.lineKey)!;
  const [checkout] = await t.admin<{ lines: { grossPence: number }[] }>(
    `select lines from checkouts where business_id = $1 and job_id = $2 and status = 'open'`,
    [business.businessId, fixture.jobId],
  );
  // A kept line is charged as its parts (labour, materials): together, the line at his price.
  const charged = checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0);
  expect(charged).toBe(keptLine.linePence);
  expect(charged).toBeLessThan(pricePence);
  // Her answer is on the record: the shelves are declined, the tap kept.
  const answered = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  expect(answered.lines.find((line) => line.lineKey === shelves.lineKey)?.status).toBe('declined');
}, 120_000);
