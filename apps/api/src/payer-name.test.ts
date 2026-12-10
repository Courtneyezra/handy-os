// Intent (the approved payer-name plan, asked for after a customer wanted an owner's name on a quote):
// Ben puts the payer's name on a quote from the job page. The quote page is then for that person or
// company, while the customer stays who we message and greet. A tenant's repair, something that is not
// a name, and someone who may not decide approvals are refused.
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  DeskStartQuoteResult,
  JobSheet,
  ManualQuotePreview,
  ManualQuoteSent,
  QUOTE_PAGE_ROUTES,
  QuotePageView,
  systemActor,
  type ManualQuoteRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { createApp } from './app';
import { createQuotePageRoutes } from './quote-page';
import { seedFixtureCustomer, seedFixtureHandyman } from './quote-fixtures';

const NOW = new Date('2026-10-09T10:00:00Z');
const ORIGIN = 'https://api.example.invalid';
let t: TestDatabase;
let seeded: SeededBusinesses;
let sam: string;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, { partyId: sam, provider: 'clerk', subject: sam, by: systemActor('test') }),
  );
  const general = await addTestHandyman(t.db, seeded.first, { skills: ['shelving'], now: NOW });
  await withBusiness(t.db, seeded.first, (scope) =>
    vetHandyman(
      scope,
      { partyId: general, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    ),
  );
}, 120_000);
afterAll(() => t.close());

const providers = createFakeProviders('payer-name:wire');
const app = () =>
  createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        operator: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date('2099-01-01'),
        },
        handyman: { provider: 'clerk', subject: sam, expiresAt: new Date('2099-01-01') },
      }),
      clerkWebhookSigningSecret: null,
      now: () => NOW,
    },
    photos: memoryObjectStore({ durability: 'stored' }),
    delivery: { providers, publicSiteOrigin: ORIGIN, now: () => NOW },
  });
const call = (path: string, body?: unknown, who = 'operator') =>
  app().fetch(
    new Request(ORIGIN + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${who}`,
        [BUSINESS_HEADER]: seeded.first.businessId,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
const path = (key: 'deskManualQuotePreview' | 'deskManualQuoteSend' | 'deskSetQuoteName', jobId: string) =>
  API_ROUTES[key].path.replace(':jobId', jobId);

const nameTheQuote = async (jobId: string, name: string | null, organisation = false, who = 'operator') => {
  const response = await call(path('deskSetQuoteName', jobId), { name, organisation }, who);
  return { status: response.status, body: (await response.json()) as unknown };
};

const startJob = async (name: string, phone: string) => {
  const response = await call(API_ROUTES.deskStartQuote.path, {
    who: 'new',
    name,
    phone,
    postcode: 'NG1 1AA',
  });
  const result = DeskStartQuoteResult.parse(await response.json());
  if (result.outcome !== 'started') throw new Error(`not started: ${JSON.stringify(result)}`);
  return result.jobId;
};

const shelves: ManualQuoteRequest = {
  jobs: [
    {
      lineKey: 'shelves',
      title: 'Put up shelves',
      category: 'shelving',
      minutes: 120,
      materials: [],
      steps: [],
      assumptions: [],
      notIncluded: [],
    },
  ],
};

/** Send the shelves quote and answer with the quote link's token. */
const quoteShelves = async (jobId: string) => {
  const checked = ManualQuotePreview.parse(
    await (await call(path('deskManualQuotePreview', jobId), shelves)).json(),
  );
  const sent = ManualQuoteSent.parse(
    await (
      await call(path('deskManualQuoteSend', jobId), { ...shelves, previewKey: checked.previewKey })
    ).json(),
  );
  if (sent.held) throw new Error(`held: ${sent.held}`);
  const message = providers.messaging.sent.at(-1)!;
  const token = /\/q\/([\w-]+)/.exec(message.body)![1]!;
  return { message, token };
};

const page = async (token: string) => {
  const routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'whsec_test_only',
    publicBaseUrl: `${ORIGIN}/`,
    webBaseUrl: ORIGIN,
    now: () => NOW,
  });
  const response = await routes(new Request(`${ORIGIN}${QUOTE_PAGE_ROUTES.view.replace(':token', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
};

const sheet = async (jobId: string, who = 'operator') =>
  JobSheet.parse(
    await (await call(API_ROUTES.jobSheet.path.replace(':jobId', jobId), undefined, who)).json(),
  );

const payerOf = async (jobId: string) =>
  (
    await t.admin<{ payer_party_id: string | null }>('select payer_party_id from jobs where id = $1', [jobId])
  )[0]!.payer_party_id;

it('puts the payer’s name on the quote page and leaves the messages to the customer', async () => {
  const jobId = await startJob('Wren Example', '07700 900961');
  expect(await nameTheQuote(jobId, 'Orla Penhallow')).toEqual({ status: 200, body: { changed: true } });

  const { message, token } = await quoteShelves(jobId);
  expect(message.to).toContain('+447700900961');
  expect(message.body).toContain('Wren');
  expect(message.body).not.toContain('Orla');

  const named = await page(token);
  expect(named.customerFirstName).toBe('Orla');
  expect(named.payerNamed).toBe(true);
  expect((await sheet(jobId)).quoteName).toEqual({
    name: 'Orla Penhallow',
    organisation: false,
    locked: null,
  });

  // A company is not greeted by a first name.
  await nameTheQuote(jobId, 'Penhallow Lettings Ltd', true);
  const company = await page(token);
  expect(company.customerFirstName).toBeNull();
  expect(company.payerNamed).toBe(true);
  expect((await sheet(jobId)).quoteName).toEqual({
    name: 'Penhallow Lettings Ltd',
    organisation: true,
    locked: null,
  });

  // Taken off: the page is the customer's again, at the same version and price.
  expect(await nameTheQuote(jobId, null)).toEqual({ status: 200, body: { changed: true } });
  const restored = await page(token);
  expect(restored.customerFirstName).toBe('Wren');
  expect(restored.payerNamed).toBeUndefined();
  expect(restored.quote).toEqual(named.quote);
  expect((await sheet(jobId)).quoteName).toEqual({ name: null, organisation: false, locked: null });
});

it('welcomes a returning customer back only while the quote is in their own name', async () => {
  const jobId = await startJob('Martin Example', '07700 900962');
  const [job] = await t.admin<{ customer_party_id: string }>(
    'select customer_party_id from jobs where id = $1',
    [jobId],
  );
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'done' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { from: 'enquiry', to: 'done' },
      idempotencyKey: `test:done:${jobId}`,
      jobId,
    });
  });
  const started = DeskStartQuoteResult.parse(
    await (
      await call(API_ROUTES.deskStartQuote.path, { who: 'past', partyId: job!.customer_party_id })
    ).json(),
  );
  if (started.outcome !== 'started') throw new Error('not started');
  const { token } = await quoteShelves(started.jobId);
  expect((await page(token)).context?.returning).toBe(true);
  await nameTheQuote(started.jobId, 'Orla Penhallow');
  expect((await page(token)).context?.returning).toBeUndefined();
});

it.each(['Unknown', '07700 900963', 'x'.repeat(121)])(
  'refuses %s as a name and stores nothing',
  async (name) => {
    const jobId = await startJob(
      `Priya Example`,
      `07700 9009${name.length < 10 ? 64 : name.length > 100 ? 65 : 66}`,
    );
    const refused = await nameTheQuote(jobId, name);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'not_a_name' });
    expect(await payerOf(jobId)).toBeNull();
  },
);

it('refuses a tenant’s repair, where the landlord is the customer and pays', async () => {
  const jobId = await startJob('Noor Example', '07700 900967');
  const tenant = await seedFixtureCustomer(t.db, seeded.first, 'Tess Tenant');
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ tenantPartyId: tenant })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.customer_timeframe_recorded',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: {},
      idempotencyKey: `test:tenant:${jobId}`,
      jobId,
    });
  });
  const refused = await nameTheQuote(jobId, 'Orla Penhallow');
  expect(refused.status).toBe(409);
  expect(refused.body).toMatchObject({ error: 'tenant_repair' });
  expect(await payerOf(jobId)).toBeNull();
  expect((await sheet(jobId)).quoteName).toMatchObject({ locked: 'tenant_repair' });
});

it('keeps the name to those who decide approvals', async () => {
  const jobId = await startJob('Ash Example', '07700 900968');
  expect((await nameTheQuote(jobId, 'Orla Penhallow', false, 'handyman')).status).toBe(403);
  expect(await payerOf(jobId)).toBeNull();
});
