/**
 * Preview only: the API with one believable morning on Ben's desk (`morning-fixtures.ts`), and none
 * of the browser journeys' fixtures. Same clock, same fake sign-in and the same web harness as
 * `server.ts`, so `vite.config.ts` serves it unchanged. Nothing here is run by CI.
 */
import { mock } from 'node:test';
import { serve } from '@hono/node-server';
import { createApp } from '@handy-os/api';
import { seedDashboardFixtures, seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { apiPort, webOrigin as origin } from './addresses';
import { seedLiveMorning, seedMorning } from './morning-fixtures';

mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-07T10:00:00Z') });
let clockTick = 0;
const now = () => new Date(Date.parse('2026-10-07T10:00:00Z') + clockTick++);
const database = await createTestDatabase();
const business = (await seedTestBusinesses(database.db)).first;
const dashboard = await seedDashboardFixtures(database.db, business, now());
const craig = await seedFixtureHandyman(database.db, business, 'Craig Example', now());
await seedMorning(database.db, business, dashboard, craig, now());
// Quotes in flight: two with a handyman to approve, two with the customer to accept.
for (const [title, handyman, approve] of [
  ['Hang a mirror and two pictures', business.parties.contractor, false],
  ['Fix the toilet flush', dashboard.otherHandyman, false],
  ['Assemble a double wardrobe', business.parties.contractor, true],
  ['Reseal the kitchen sink', dashboard.otherHandyman, true],
] as const)
  await seedQuoteFixture(database.db, business, { handyman, title, approve });

const providers = createFakeProviders();
const opened = await seedLiveMorning(
  database.db,
  business,
  [business.parties.contractor, dashboard.otherHandyman],
  providers,
  now(),
  origin,
);

const people = {
  handyman: business.parties.contractor,
  operator: business.parties.operator,
  owner: business.parties.owner,
};
await withBusiness(database.db, business, async (scope) => {
  for (const [person, partyId] of Object.entries(people))
    await linkLogin(scope, {
      partyId,
      provider: 'clerk',
      subject: `iphone_${person}`,
      by: systemActor('morning'),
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
const payments = createFakePaymentProvider({ now });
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
  photos: memoryObjectStore(),
  privacyNotice: { businessId: business.businessId },
  quotePage: {
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers, now },
    paymentWebhookSecretFor: () => null,
    publicBaseUrl: origin,
    webBaseUrl: origin,
  },
});
// The worktop customer has opened their quote: it shows as opened on the desk.
await app.request(`${origin}/public/v1/quotes/${opened.at(-1)}/open`, { method: 'POST' });

const server = serve({
  hostname: '127.0.0.1',
  port: apiPort,
  fetch: (request) =>
    new URL(request.url).pathname === '/__e2e/fixture'
      ? Response.json({ businessId: business.businessId })
      : app.fetch(request),
});
const close = () => {
  server.close();
  void database.close();
};
process.on('SIGTERM', close);
process.on('SIGINT', close);
