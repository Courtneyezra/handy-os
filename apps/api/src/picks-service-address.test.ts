/**
 * A named handyman's offer on a job whose property holds only its postcode, under customer picks
 * (nobody leads the job): the page says the full address is needed before paying, as it does on a
 * job a handyman leads, and once she gives it his booking starts the payment. Invented people; the
 * fake payment provider; no model.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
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
const BY = systemActor('picks-address-test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

// Intent: a customer who books a named handyman's offer on a job with only a postcode is asked for
// the address and can pay.
it('asks for the address on a named offer’s job with only a postcode, then books him', async () => {
  const sam = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  const [seededProperty] = await t.admin<{ latitude: number; longitude: number }>(
    `select latitude, longitude from properties where business_id = $1 and id = $2`,
    [business.businessId, business.propertyId],
  );
  const near = { latitude: seededProperty!.latitude, longitude: seededProperty!.longitude };
  await withBusiness(t.db, business, async (scope) => {
    await setContractorProfile(
      scope,
      {
        partyId: sam,
        skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'general'],
        radiusMiles: 10,
        base: near,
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
      attemptKey: `picks-address:${fixture.jobId}`,
      now: NOW,
    }),
  );
  // The enquiry gave only the postcode: the job's property has no door or town.
  await withBusiness(t.db, business, async (scope) => {
    const propertyId = randomUUID();
    await scope.tx.insert(schema.properties).values({
      id: propertyId,
      businessId: scope.businessId,
      dedupeKey: `enquiry:${fixture.jobId}:postcode-only`,
      postcode: 'NG1 1AA',
      ...near,
    });
    await appendEvent(scope, {
      type: 'property.created',
      actor: BY,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `picks-address:property:${propertyId}`,
    });
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixture.jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: fixture.jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `picks-address:projected:${fixture.jobId}`,
      jobId: fixture.jobId,
    });
  });
  const handy = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  await withBusiness(t.db, business, (scope) =>
    makeOffer(
      scope,
      {
        jobId: fixture.jobId,
        contractorPartyId: sam,
        pricePence: Math.round((handy.totalPence * 1.05) / 100) * 100,
        day: addDays(ukDay(NOW), 2),
        slot: 'am',
        extra: 'Bleed the radiators',
      },
      NOW,
    ),
  );

  const routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => NOW },
    paymentWebhookSecretFor: () => 'picks-address-test-secret',
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
  const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
    QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token);
  const post = (to: string, body: unknown) =>
    routes(
      new Request(`${API}${to}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  const picks = QuotePicksView.parse(await (await routes(new Request(`${API}${path('picks')}`))).json());
  const offer = picks.offers.find((o) => o.handyman.firstName === 'Sam');
  expect(offer, 'his offer is on her page').toBeDefined();
  const bookHim = () =>
    post(path('bookOffer').replace(':offerId', offer!.offerId), { paymentOption: 'deposit_then_balance' });

  // The page says the address is needed and fills in the postcode it holds, as on a led job.
  const view = QuotePageView.parse(await (await routes(new Request(`${API}${path('view')}`))).json());
  expect(view.serviceAddress).toEqual({ needed: true, postcode: 'NG1 1AA' });
  const refused = await bookHim();
  expect([refused.status, await refused.json()]).toEqual([409, { error: 'service_address_required' }]);

  const saved = await post(path('serviceAddress'), {
    line1: '7 Fiction Row',
    town: 'Nottingham',
    postcode: 'NG1 1AA',
  });
  expect(saved.status).toBe(200);
  expect(QuotePageView.parse(await saved.json()).serviceAddress).toEqual({
    needed: false,
    postcode: 'NG1 1AA',
  });

  const booked = await bookHim();
  expect([booked.status, booked.status === 200 ? null : await booked.clone().text()]).toEqual([200, null]);
  expect(QuoteCheckoutStarted.parse(await booked.json()).payUrl).toBeTruthy();
}, 120_000);
