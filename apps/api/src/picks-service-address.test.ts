/**
 * Handy's price on a job with no full postcode, under customer picks (nobody leads the job): the page
 * says the address is needed before paying, as it does on a job a handyman leads, and once she gives
 * it the booking starts the payment. Invented people; the fake payment
 * provider; no model.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { QUOTE_PAGE_ROUTES, QuoteCheckoutStarted, QuotePageView, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { setContractorProfile, vetHandyman } from '@handy-os/orchestration';
import { judgeInstantPrice } from '@handy-os/quoting';
import { addDays, ukDay } from '@handy-os/scheduling';
import { givePostcodeOnly, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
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

// Intent: a customer who books Handy's price on a job with no full postcode is asked for the address
// and can pay.
it('asks for the address on an unled job with no full postcode, then takes the booking', async () => {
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
  // The enquiry gave only the postcode's first half: no door, no town.
  await givePostcodeOnly(t.db, business, fixture.jobId, 'NG1', near);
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
  // The page says the address is needed, as on a led job.
  const view = QuotePageView.parse(await (await routes(new Request(`${API}${path('view')}`))).json());
  expect(view.serviceAddress).toEqual({ needed: true, postcode: null });
  const bookIt = () =>
    post(path('bookInstant'), {
      day: addDays(ukDay(NOW), 2),
      slot: 'am',
      paymentOption: 'deposit_then_balance',
      startWithinCancellationPeriod: true,
    });
  const refused = await bookIt();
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

  const booked = await bookIt();
  expect([booked.status, booked.status === 200 ? null : await booked.clone().text()]).toEqual([200, null]);
  expect(QuoteCheckoutStarted.parse(await booked.json()).payUrl).toBeTruthy();
}, 120_000);
