/** Loopback-only synthetic API host. Never deployed or used by the production entry. */
import { seedLadderPromotion } from './ops-fixtures';
import { mock } from 'node:test';
import { seedOfferQuote, seedQuoteReviewFixtures } from './quote-review-fixtures';
import { seedScopingCase } from './scoping-fixtures';
import { seedErasableCustomer, seedWeeklyRun } from './money-fixtures';
import { seedHandymanJourney } from './handyman-journey-fixtures';
import { onboardingDoors } from './onboarding-fixtures';
import { serve } from '@hono/node-server';
import { apiPort, webOrigin as origin } from './addresses';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import {
  offerFlexDays,
  seedDashboardFixtures,
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
} from '@handy-os/api/testing';
import { sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { queueSchema, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { and, eq, inArray } from 'drizzle-orm';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  completeJob as presentBalance,
  settleBalancePayment,
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
} from '@handy-os/money';
import { refreshQuoteFlex } from '@handy-os/worker';

// Distinct instants for diary writes, including repeated saves in one browser journey.
// Commands that read Date directly (including extra-work diary checks) share the fixture clock.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-07T10:00:00Z') });
let clockTick = 0;
const now = () => new Date(Date.parse('2026-10-07T10:00:00Z') + clockTick++);
const secret = 'iphone_synthetic_webhook_only';
const database = await createTestDatabase();
const business = (await seedTestBusinesses(database.db)).first;
const dashboard = await seedDashboardFixtures(database.db, business, now(), (jobId) =>
  seedOfferQuote(database.db, business, jobId),
);
const handyman = await seedFixtureHandyman(database.db, business, 'Sam Sample', now());
const quote = await seedQuoteFixture(database.db, business, { handyman });
const productionHandyman = await seedFixtureHandyman(database.db, business, 'Robin Example', now());
const productionQuote = await seedQuoteFixture(database.db, business, { handyman: productionHandyman });
const availabilityHandyman = await seedFixtureHandyman(database.db, business, 'Diary Example', now());
const availabilityQuote = await seedQuoteFixture(database.db, business, { handyman: availabilityHandyman });
// WP7: a three-line quote, drafted as the quote agent drafts it with its explanation and date
// tiers, whose customer answers each line and picks a tier.
const chooser = await seedFixtureHandyman(database.db, business, 'Alex Example', now());
const choice = await seedQuoteFixture(database.db, business, {
  handyman: chooser,
  choice: {
    explanation:
      'Three small jobs in one visit: the dripping tap, three shelves and the sticking back door. Approve the ones you want done now.',
    now: now(),
  },
});
await offerFlexDays(
  database.db,
  business,
  choice,
  {
    // Thursday 8 and Friday 9 October are Priority's (the next working day, within 48 hours):
    // Flex's days begin past them.
    flex: [
      { date: '2026-10-13', routeReason: 'Already nearby that morning' },
      { date: '2026-10-12', routeReason: 'On his way back from a job' },
      { date: '2026-10-14', routeReason: 'First job of his day' },
    ],
  },
  now(),
);
// The old app's first impression: a customer the business has had nothing from, so the loading
// stage lands on the handyman and the welcome offer follows before the quote.
const welcomer = await seedFixtureHandyman(database.db, business, 'Jo Example', now());
const newcomer = await seedFixtureCustomer(database.db, business, 'Nia Newcomer');
const welcome = await seedQuoteFixture(database.db, business, {
  handyman: welcomer,
  customer: newcomer,
  title: 'Fix the tap and put up shelves',
});
const draft = await seedQuoteFixture(database.db, business, {
  handyman: business.parties.contractor,
  approve: false,
  assumptions: ['The isolation valve works.', 'The tap takes a standard ceramic cartridge.'],
  notIncluded: ['Making good the tiles.'],
});
// PRD 11 and 12: enquiries held at the scoping gate, for Ben to take over and to mark scoped.
const scoping = {
  takeover: await seedScopingCase(database.db, business, {
    name: 'Sam Example',
    now: now(),
  }),
  marked: await seedScopingCase(database.db, business, {
    name: 'Robin Example',
    now: now(),
  }),
};
// The desk's money and compliance screens: a customer free to erase, and a weekly run that paid
// the seeded handyman's approved payout.
const erasable = await seedErasableCustomer(database.db, business);
await seedWeeklyRun(database.db, business);
const refundHandyman = await seedFixtureHandyman(database.db, business, 'Refund Example', now());
const refundQuote = await seedQuoteFixture(database.db, business, {
  handyman: refundHandyman,
  title: 'Repair the synthetic cupboard',
});
await seedLadderPromotion(database.db, business);
// One handyman's job from the offer to the paid balance, on a job the real matcher offers him.
const journey = await seedHandymanJourney(database.db, business, now());
const people = {
  journey: journey.partyId,
  handyman: business.parties.contractor,
  operator: business.parties.operator,
  owner: business.parties.owner,
  visit: handyman,
};
await withBusiness(database.db, business, async (scope) => {
  for (const [person, partyId] of Object.entries(people))
    await linkLogin(scope, {
      partyId,
      provider: 'clerk',
      subject: `iphone_${person}`,
      by: systemActor('iphone-fixture'),
    });
});
// `newcomer` is a login nobody has linked: the handyman Ben adds signs in with it from his invitation.
const provider = createStubAuthProvider(
  Object.fromEntries(
    [...Object.keys(people), 'newcomer'].map((person) => [
      person,
      { provider: 'clerk', subject: `iphone_${person}`, expiresAt: new Date('2026-10-08T10:00:00Z') },
    ]),
  ),
);
const fake = createFakePaymentProvider({ now });
/** Where each payment returns to: the quote page that started it. */
const returns = new Map<string, string>();
const payments = {
  ...fake,
  async requestPayment(request: Parameters<typeof fake.requestPayment>[0]) {
    const payment = await fake.requestPayment(request);
    if (request.returnUrl) {
      // The whole return address, as a real provider sends the customer back to it: the quote page
      // reads `?paid=1` to know they have just paid.
      const to = new URL(request.returnUrl);
      returns.set(payment.reference, `${to.pathname}${to.search}`);
    }
    return { ...payment, payUrl: `${origin}/__e2e/pay/${payment.reference}` };
  },
};
const providers = createFakeProviders();
const photos = memoryObjectStore();
await seedQuoteReviewFixtures(database.db, business, {
  draftJobId: draft.jobId,
  photos,
});
const documents = createFakeDocumentStore();
let balance: { invoiceId: string; providerReference: string | null } | null = null;
// Optional visual-proof fixture. No customer assets and no network/model calls.
if (process.env.HANDY_E2E_OFFER_PARITY === '1') {
  await withBusiness(database.db, business, async (scope) => {
    const pictures = await scope.tx
      .select()
      .from(schema.documents)
      .where(
        and(
          eq(schema.documents.businessId, scope.businessId),
          eq(schema.documents.jobId, dashboard.jobs.doors),
        ),
      );
    for (const [index, picture] of pictures.entries()) {
      const width = index === 0 ? 470 : 790;
      const height = index === 0 ? 867 : 330;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 470 867"><rect width="470" height="867" fill="#cbd5e1"/><path fill="#e2e8f0" stroke="#475569" stroke-width="12" d="M90 90h290v700H90z"/><path fill="none" stroke="#94a3b8" stroke-width="8" d="M125 130h220v250H125zM125 425h220v320H125z"/><circle cx="330" cy="405" r="12" fill="#b45309"/><text x="235" y="825" text-anchor="middle" font-size="23" fill="#0f172a">Synthetic fixture · doors</text></svg>`;
      await photos.put(picture.storageKey, new TextEncoder().encode(svg), 'image/svg+xml');
    }
  });
}
const app = createApp({
  auth: { db: database.db, provider, clerkWebhookSigningSecret: null, now },
  providers,
  notices: { providers, now },
  delivery: { providers, now, publicSiteOrigin: origin },
  payments,
  channels: {
    publicBaseUrl: origin,
    webBaseUrl: origin,
    secretsFor: () => null,
    providersFor: () => providers,
    now,
  },
  photos,
  privacyNotice: { businessId: business.businessId },
  quotePage: {
    payments,
    documents,
    notices: { providers, now },
    paymentWebhookSecretFor: () => secret,
    publicBaseUrl: origin,
    webBaseUrl: origin,
  },
});
const onboarding = onboardingDoors({ db: database.db, business, providers, now });
const server = serve({
  hostname: '127.0.0.1',
  port: apiPort,
  fetch: async (request) => {
    const url = new URL(request.url);
    const door = await onboarding(request, url);
    if (door) return door;
    if (url.pathname === '/__e2e/fixture')
      return Response.json({
        businessId: business.businessId,
        refundQuote,
        inboxJobId: business.jobId,
        availabilityQuote,
        quote,
        productionQuote,
        draft,
        dashboard,
        choice,
        scoping,
        erasable,
        welcome,
        journey,
      });
    // The journey's quote link as the customer was sent it, and what is queued for his job.
    if (url.pathname === '/__e2e/journey') {
      const state = await withBusiness(database.db, business, async (scope) => {
        const [link] = await scope.tx
          .select({ token: schema.quoteLinks.token })
          .from(schema.quoteLinks)
          .innerJoin(
            schema.quotes,
            and(
              eq(schema.quotes.businessId, schema.quoteLinks.businessId),
              eq(schema.quotes.id, schema.quoteLinks.quoteId),
            ),
          )
          .where(
            and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quotes.jobId, journey.jobId)),
          );
        const queued = await scope.tx
          .select({ type: queueSchema.queueJobs.type, payload: queueSchema.queueJobs.payload })
          .from(queueSchema.queueJobs)
          .where(eq(queueSchema.queueJobs.businessId, scope.businessId));
        return { token: link?.token ?? null, queued };
      });
      const versions = new Set(
        (
          await withBusiness(database.db, business, (scope) =>
            scope.tx
              .select({ id: schema.quoteVersions.id })
              .from(schema.quoteVersions)
              .innerJoin(
                schema.quotes,
                and(
                  eq(schema.quotes.businessId, schema.quoteVersions.businessId),
                  eq(schema.quotes.id, schema.quoteVersions.quoteId),
                ),
              )
              .where(
                and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, journey.jobId)),
              ),
          )
        ).map((row) => row.id),
      );
      const mine = state.queued.filter((row) => {
        const payload = row.payload as { jobId?: string; versionId?: string };
        return payload.jobId === journey.jobId || (payload.versionId && versions.has(payload.versionId));
      });
      return Response.json({
        token: state.token,
        // Sent through the fake channel, by the real delivery: the customer has the link.
        linkSent:
          !!state.token && providers.messaging.sent.some((message) => message.body.includes(state.token!)),
        queued: mine,
      });
    }
    // Test-only door for the unhosted worker: the Flex refreshes queued for the journey's quote, run as the
    // worker runs them. The rows stay pending: nothing else consumes this queue.
    if (url.pathname === '/__e2e/journey/refresh-flex' && request.method === 'POST') {
      const runs = await withBusiness(database.db, business, (scope) =>
        scope.tx
          .select({ type: queueSchema.queueJobs.type, payload: queueSchema.queueJobs.payload })
          .from(queueSchema.queueJobs)
          .where(
            and(
              eq(queueSchema.queueJobs.businessId, scope.businessId),
              eq(queueSchema.queueJobs.status, 'pending'),
              inArray(queueSchema.queueJobs.type, [
                'quote.refresh_flex',
                'quote.flex_refresh',
                'quote.flex_renew',
              ]),
            ),
          ),
      );
      let refreshed = 0;
      const tried: Array<{ type: string; versionId: string; refreshed: boolean }> = [];
      for (const run of runs) {
        const { versionId } = run.payload as { versionId: string };
        const version = await withBusiness(database.db, business, (scope) =>
          scope.tx
            .select({ jobId: schema.quotes.jobId })
            .from(schema.quoteVersions)
            .innerJoin(
              schema.quotes,
              and(
                eq(schema.quotes.businessId, schema.quoteVersions.businessId),
                eq(schema.quotes.id, schema.quoteVersions.quoteId),
              ),
            )
            .where(
              and(
                eq(schema.quoteVersions.businessId, scope.businessId),
                eq(schema.quoteVersions.id, versionId),
              ),
            ),
        );
        if (version[0]?.jobId !== journey.jobId) continue;
        const done = await refreshQuoteFlex(
          database.db,
          business,
          versionId,
          {},
          now(),
          // As the worker's handlers run each kind.
          run.type === 'quote.flex_refresh' ? 'retain' : run.type === 'quote.flex_renew' ? 'renew' : 'set',
        );
        tried.push({ type: run.type, versionId, refreshed: done });
        if (done) refreshed++;
      }
      return Response.json({ refreshed, tried });
    }
    // Test-only door for the currently unhosted balance worker. Calls the real money service.
    if (url.pathname === '/__e2e/present-balance' && request.method === 'POST') {
      balance = await presentBalance(
        database.db,
        business,
        { jobId: quote.jobId, by: systemActor('iphone-worker') },
        {
          provider: payments,
          pdf: { documents, publicBaseUrl: origin },
          at: now(),
          deliver: async (notices) => {
            for (const notice of notices)
              await sendMessage(
                database.db,
                business,
                { ...notice, approver: systemActor('iphone-worker') },
                { providers, now },
              );
          },
        },
      );
      return Response.json(balance);
    }
    const match = /^\/__e2e\/pay\/(fake_pay_\d+)$/.exec(url.pathname);
    if (match) {
      const reference = match[1]!;
      if (request.method === 'GET')
        // Without a viewport, iPhone WebKit lays the page out at desktop width and a tap misses the button.
        return new Response(
          '<meta name="viewport" content="width=device-width, initial-scale=1"><form method="post"><button>Pay with fake provider</button></form>',
          { headers: { 'content-type': 'text/html' } },
        );
      fake.settlePayment(reference, now());
      if (balance?.providerReference === reference) {
        const payment = await payments.getPayment(reference);
        await withBusiness(database.db, business, (scope) =>
          settleBalancePayment(scope, {
            invoiceId: balance!.invoiceId,
            by: systemActor('iphone-payment'),
            provider: payments.name,
            payment,
          }),
        );
        return Response.redirect(`${origin}/quote/${quote.token}`, 303);
      }
      const webhook = fake.webhookFor(reference, secret, now());
      const response = await app.fetch(
        new Request(`${origin}/webhooks/payments/${business.businessId}`, {
          method: 'POST',
          headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
          body: webhook.rawBody,
        }),
      );
      if (!response.ok) return response;
      return Response.redirect(`${origin}${returns.get(reference) ?? `/quote/${quote.token}`}`, 303);
    }
    return app.fetch(request);
  },
});
const close = () => {
  server.close();
  void database.close();
};
process.on('SIGTERM', close);
process.on('SIGINT', close);
