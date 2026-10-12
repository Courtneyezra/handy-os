/** Loopback-only synthetic API host. Never deployed or used by the production entry. */
import { serve } from '@hono/node-server';
import { apiPort, webOrigin as origin } from './addresses';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { seedDashboardFixtures, seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  completeJob as presentBalance,
  settleBalancePayment,
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
} from '@handy-os/money';

const now = () => new Date('2026-10-07T10:00:00Z');
const secret = 'iphone_synthetic_webhook_only';
const database = await createTestDatabase();
const business = (await seedTestBusinesses(database.db)).first;
const dashboard = await seedDashboardFixtures(database.db, business, now());
const handyman = await seedFixtureHandyman(database.db, business, 'Sam Sample', now());
const quote = await seedQuoteFixture(database.db, business, { handyman });
const draft = await seedQuoteFixture(database.db, business, {
  handyman: business.parties.contractor,
  approve: false,
  assumptions: ['The isolation valve works.'],
  notIncluded: ['Making good the tiles.'],
});
const people = {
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
const provider = createStubAuthProvider(
  Object.fromEntries(
    Object.keys(people).map((person) => [
      person,
      { provider: 'clerk', subject: `iphone_${person}`, expiresAt: new Date('2026-10-08T10:00:00Z') },
    ]),
  ),
);
const fake = createFakePaymentProvider({ now });
const payments = {
  ...fake,
  async requestPayment(request: Parameters<typeof fake.requestPayment>[0]) {
    const payment = await fake.requestPayment(request);
    return { ...payment, payUrl: `${origin}/__e2e/pay/${payment.reference}` };
  },
};
const providers = createFakeProviders();
const documents = createFakeDocumentStore();
let balance: { invoiceId: string; providerReference: string | null } | null = null;
const app = createApp({
  auth: { db: database.db, provider, clerkWebhookSigningSecret: null, now },
  providers,
  notices: { providers, now },
  delivery: { providers, now, publicSiteOrigin: origin },
  payments,
  photos: memoryObjectStore(),
  quotePage: {
    payments,
    documents,
    notices: { providers, now },
    paymentWebhookSecretFor: () => secret,
    publicBaseUrl: origin,
    webBaseUrl: origin,
  },
});
const server = serve({
  hostname: '127.0.0.1',
  port: apiPort,
  fetch: async (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/__e2e/fixture')
      return Response.json({ businessId: business.businessId, quote, draft, dashboard });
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
      return Response.redirect(`${origin}/quote/${quote.token}`, 303);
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
