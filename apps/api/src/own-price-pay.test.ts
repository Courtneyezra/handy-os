/**
 * A handyman's own price pays him what he was shown. He puts a price above Handy's on a job in the
 * Feed and is shown his pay at that price; the customer picks him and pays; the pay his job then
 * carries to sign-off is that same figure. Invented people; the fake payment provider; no model.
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
import { makeOffer, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { guideRangeOf, judgeInstantPrice, loadQuoteForJob, ownPriceOf, payOf } from '@handy-os/quoting';
import { addDays, ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { jobPay, payAmounts } from './job-money';
import { seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_own_price_pay_test_only';
const BY = systemActor('own-price-pay-test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

it('pays a picked handyman the pay his own price showed him', async () => {
  // Dev has no hourly card of his own, so he is paid by the pay tiers: a share of the labour price.
  const [property] = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, business.propertyId),
        ),
      ),
  );
  const dev = await addTestHandyman(t.db, business, {
    displayName: 'Dev Patel',
    skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'general'],
    base:
      property?.latitude != null && property.longitude != null
        ? { latitude: property.latitude, longitude: property.longitude }
        : null,
    now: NOW,
  });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId: dev, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
  );
  const fixture = await seedQuoteFixture(t.db, business, { handyman: dev, lead: false });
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
      attemptKey: `own-price-pay:${fixture.jobId}`,
      now: NOW,
    }),
  );
  const guide = (await withBusiness(t.db, business, (scope) => guideRangeOf(scope, fixture.jobId)))!;

  // He offers the top of the band, and the Feed shows him his pay at that price.
  const pricePence = guide.highPence;
  expect(pricePence).toBeGreaterThan(guide.handyPricePence);
  const { offerId } = await withBusiness(t.db, business, (scope) =>
    makeOffer(
      scope,
      {
        jobId: fixture.jobId,
        contractorPartyId: dev,
        pricePence,
        day: addDays(ukDay(NOW), 2),
        slot: 'am',
        extra: 'Bleed the radiators',
      },
      NOW,
    ),
  );
  const [offer] = await t.admin<{ pay_pence: number }>(
    `select pay_pence from job_offers where business_id = $1 and id = $2`,
    [business.businessId, offerId],
  );
  const shownPayPence = Number(offer!.pay_pence);
  expect(shownPayPence, 'a dearer price shows him more pay than Handy’s price').toBeGreaterThan(
    guide.handyPayPence,
  );

  // The customer picks him and pays the deposit.
  const payments = createFakePaymentProvider({ now: () => NOW });
  const routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => NOW },
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
  const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
    QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token);
  const view = QuotePicksView.parse(await (await routes(new Request(`${API}${path('picks')}`))).json());
  expect(view.offers.map((o) => o.offerId)).toContain(offerId);
  const started = await routes(
    new Request(`${API}${path('bookOffer').replace(':offerId', offerId)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paymentOption: 'deposit_then_balance', declined: [] }),
    }),
  );
  expect([started.status, started.status === 200 ? null : await started.clone().text()]).toEqual([200, null]);
  const { payUrl } = QuoteCheckoutStarted.parse(await started.json());
  const reference = payUrl.split('/').at(-1)!;
  payments.settlePayment(reference, NOW);
  const delivery = payments.webhookFor(reference, SECRET, NOW);
  const settled = await routes(
    new Request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
  expect(settled.status).toBe(200);

  // His price is the quote that stands, approved, with every line kept.
  const picked = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  expect(picked.status).toBe('approved');
  expect(picked.totalPence).toBe(pricePence);
  expect(ownPriceOf(picked.pricing)).not.toBeNull();
  expect(payOf(picked, 0), 'the standing version still reckons the pay he was shown').toBe(shownPayPence);

  // The pay his job carries to sign-off is the pay he was shown when he offered.
  const signOff = payAmounts(picked, []);
  const pay = await withBusiness(t.db, business, (scope) => jobPay(scope, dev, fixture.jobId));
  expect({
    signOffLabourPence: signOff.labourPence,
    hisJobApprovedPayPence: pay?.approvedPayPence ?? null,
  }).toEqual({ signOffLabourPence: shownPayPence, hisJobApprovedPayPence: shownPayPence });
}, 120_000);
