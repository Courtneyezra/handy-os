/**
 * Who the Feed sends a job to: a job just booked leads its handyman's Feed while he may hand it back,
 * and a customer's photos go to the desk, and a handyman who holds the job or may take
 * it. The privacy notice says so (apps/web, `PrivacyPage.tsx`), and so does docs/compliance/dpia.md.
 * Read through `GET /v1/feed`, as the handyman app reads it. Invented people; no model.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, FeedView, QUOTE_PAGE_ROUTES, systemActor } from '@handy-os/contracts';
import { createFakeProviders } from '@handy-os/comms/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  assignLead,
  dropClaim,
  importPastJob,
  memoryObjectStore,
  postJobToFeed,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { judgeInstantPrice } from '@handy-os/quoting';
import { addDays, ukDay } from '@handy-os/scheduling';
import { createApp } from './app';
import { seedFixtureCustomer, seedQuoteFixture, type QuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const NOW = new Date('2026-10-06T10:00:00Z');
const BY = systemActor('feed-pictures-test');
const PHOTO = readFileSync(`${JOURNEY_MEDIA_DIR}/dripping-tap.jpg`);

let t: TestDatabase;
let business: SeededBusiness;
let app: ReturnType<typeof createApp>;
/** Callum and Dev have the trades the job needs; Priya lays floors. */
const handymen: Record<'callum' | 'dev' | 'priya', string> = { callum: '', dev: '', priya: '' };
const store = memoryObjectStore();
let fixture: QuoteFixture;
let jobId: string;

beforeAll(async () => {
  // Vetting and the Feed read Date.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  for (const [name, displayName, skills] of [
    ['callum', 'Callum Reid', ['plumbing', 'shelving']],
    ['dev', 'Dev Mistry', ['plumbing', 'shelving']],
    ['priya', 'Priya Nair', ['flooring']],
  ] as const) {
    const partyId = await addTestHandyman(t.db, business, { displayName, skills, now: NOW });
    handymen[name] = partyId;
    await withBusiness(t.db, business, async (scope) => {
      await vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-10-06', by: BY }, NOW);
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `pictures_${name}`, by: BY });
    });
  }
  const login = (subject: string) => ({
    provider: 'clerk' as const,
    subject,
    expiresAt: new Date(NOW.getTime() + 86_400_000),
  });
  app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        callum: login('pictures_callum'),
        dev: login('pictures_dev'),
        priya: login('pictures_priya'),
        desk: login('user_seedoperator'),
      }),
      clerkWebhookSigningSecret: null,
      now: () => new Date(),
    },
    photos: store,
  });
}, 120_000);
afterAll(async () => {
  try {
    await t?.close();
  } finally {
    vi.useRealTimers();
  }
});

/** A quoted job nobody holds yet, posted to the Feed with the photo its customer sent. */
beforeEach(async () => {
  const customer = await seedFixtureCustomer(t.db, business, 'Rosa Pennant');
  fixture = await seedQuoteFixture(t.db, business, { handyman: handymen.callum, customer, lead: false });
  jobId = fixture.jobId;
  const storageKey = `${business.businessId}/job/${jobId}/customer_photo/tap`;
  await store.put(storageKey, PHOTO, 'image/jpeg');
  await withBusiness(t.db, business, async (scope) => {
    const documentId = randomUUID();
    await scope.tx.insert(schema.documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'customer_photo',
      storageKey,
      durability: store.durability,
      contentHash: createHash('sha256').update(PHOTO).digest('hex'),
      retentionClass: 'conversation',
      jobId,
      partyId: customer,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: BY,
      subjectId: documentId,
      payload: { kind: 'customer_photo' },
      idempotencyKey: `document.recorded:${storageKey}`,
      jobId,
    });
    await postJobToFeed(scope, jobId, NOW);
  });
});

/** How many pictures a post reaches this reader with: the job's post, unless another is named. */
async function picturesFor(
  reader: keyof typeof handymen | 'desk',
  column: 'job_id' | 'source_ref' = 'job_id',
  value = jobId,
): Promise<number> {
  const [row] = await t.admin<{ id: string }>(
    `select id from feed_posts where business_id = $1 and ${column} = $2`,
    [business.businessId, value],
  );
  const response = await app.request(`https://api.handy.example.invalid${API_ROUTES.feed.path}`, {
    headers: { authorization: `Bearer ${reader}`, [BUSINESS_HEADER]: business.businessId },
  });
  expect(response.status).toBe(200);
  const { posts } = FeedView.parse(await response.json());
  return posts.find((post) => post.id === row!.id)!.media.filter((item) => item.url).length;
}

/** She books Handy's price and pays, and the day's handyman is booked. */
async function paid(daysAhead = 2): Promise<string> {
  await withBusiness(t.db, business, (scope) =>
    judgeInstantPrice(scope, {
      quoteId: fixture.quoteId,
      jobId,
      scopeVersion: 1,
      modelConfident: false,
      note: null,
      lineConfidences: [0.6, 0.6],
      openQuestionImpacts: ['high'],
      by: BY,
      attemptKey: `feed-pictures:${jobId}`,
      now: NOW,
    }),
  );
  const payments = createFakePaymentProvider({ now: () => NOW });
  const routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => NOW },
    paymentWebhookSecretFor: () => 'feed-pictures-test-secret',
    publicBaseUrl: 'https://api.handy.example.invalid',
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
  const url = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
    `https://api.handy.example.invalid${QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token)}`;
  const booked = await routes(
    new Request(url('bookInstant'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        day: addDays(ukDay(NOW), daysAhead),
        slot: 'am',
        paymentOption: 'deposit_then_balance',
        startWithinCancellationPeriod: true,
      }),
    }),
  );
  expect(booked.status).toBe(200);
  const { payUrl } = (await booked.json()) as { payUrl: string };
  const reference = payUrl.split('/').at(-1)!;
  payments.settlePayment(reference, NOW);
  const delivery = payments.webhookFor(reference, 'feed-pictures-test-secret', NOW);
  await routes(
    new Request(`https://api.handy.example.invalid/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      body: delivery.rawBody,
    }),
  );
  const [claim] = await t.admin<{ contractor_party_id: string }>(
    `select contractor_party_id from job_claims where business_id = $1 and job_id = $2 and status = 'claimed'`,
    [business.businessId, jobId],
  );
  return claim!.contractor_party_id;
}

// The approved plan: nothing on an unbooked job is for a handyman to do, so her photos stay with the desk.
it("sends an unbooked job's customer photos to the desk and to no handyman", async () => {
  expect(await picturesFor('callum')).toBe(0);
  expect(await picturesFor('dev')).toBe(0);
  expect(await picturesFor('desk')).toBe(1);
});

// The privacy notice: a handyman who holds the job, or who may take it.
it('sends a booked job’s photos to its handyman, and once handed back to those who may claim it', async () => {
  const holder = await paid();
  const [mine, other] =
    holder === handymen.callum ? (['callum', 'dev'] as const) : (['dev', 'callum'] as const);
  expect(holder).toBe(handymen[mine]);
  expect(await picturesFor(mine)).toBe(1);
  expect(await picturesFor(other)).toBe(0);
  await withBusiness(t.db, business, (scope) => dropClaim(scope, { jobId, contractorPartyId: holder }, NOW));
  expect(await picturesFor('callum')).toBe(1);
  expect(await picturesFor('dev')).toBe(1);
  expect(await picturesFor('priya')).toBe(0);
  expect(await picturesFor('desk')).toBe(1);
}, 120_000);

it('sends them only to the handyman who holds the job once one does', async () => {
  await withBusiness(t.db, business, (scope) =>
    assignLead(scope, { jobId, contractorPartyId: handymen.callum, by: BY }, NOW),
  );
  expect(await picturesFor('callum')).toBe(1);
  expect(await picturesFor('dev')).toBe(0);
  expect(await picturesFor('priya')).toBe(0);
});

it("sends a past job's customer photos to no handyman: nobody can take it", async () => {
  const title = 'Rehang a garden gate';
  await withBusiness(t.db, business, (scope) =>
    importPastJob(
      scope,
      {
        sourceRef: 'past-1',
        title,
        parts: [{ title }],
        district: 'NG1',
        postedAt: NOW,
        files: [{ bytes: PHOTO, contentType: 'image/jpeg', media: 'photo' }],
      },
      BY,
      store,
    ),
  );
  expect(await picturesFor('dev', 'source_ref', 'past-1')).toBe(0);
  expect(await picturesFor('desk', 'source_ref', 'past-1')).toBe(1);
});

/** One page of a handyman's Feed through the API: each post's job, and what he can do with it. */
async function pageFor(reader: keyof typeof handymen, query: string) {
  const response = await app.request(`https://api.handy.example.invalid${API_ROUTES.feed.path}?${query}`, {
    headers: { authorization: `Bearer ${reader}`, [BUSINESS_HEADER]: business.businessId },
  });
  expect(response.status).toBe(200);
  const { posts, next } = FeedView.parse(await response.json());
  return { posts: posts.map((post) => [post.picks?.jobId, post.picks?.action]), next };
}

// The approved plan: a job a payment booked for him shows first, and leaves the Feed when the minutes
// to hand it back end.
it('leads his Feed with the job just booked to him, to him alone, until his time to hand it back ends', async () => {
  const holder = await paid(3);
  const [mine, other] =
    holder === handymen.callum ? (['callum', 'dev'] as const) : (['dev', 'callum'] as const);
  // A job posted after it, which by date alone would come first.
  const later = (
    await seedQuoteFixture(t.db, business, {
      handyman: handymen.callum,
      customer: await seedFixtureCustomer(t.db, business, 'Tom Ashby'),
      lead: false,
    })
  ).jobId;
  await withBusiness(t.db, business, (scope) =>
    postJobToFeed(scope, later, new Date(NOW.getTime() + 60_000)),
  );

  const first = await pageFor(mine, 'limit=1');
  expect(first.posts).toEqual([
    [jobId, 'hand_back'],
    [later, 'none'],
  ]);
  // It is not sent a second time in its own place by date.
  const second = await pageFor(mine, `limit=1&before=${encodeURIComponent(first.next!)}`);
  expect(second.posts.map(([job]) => job)).not.toContain(jobId);
  expect((await pageFor(other, 'limit=1')).posts).toEqual([[later, 'none']]);

  // The hand-back time is an hour unless the setting says otherwise.
  vi.setSystemTime(new Date(NOW.getTime() + 61 * 60_000));
  try {
    expect((await pageFor(mine, 'limit=1')).posts).toEqual([[later, 'none']]);
    const all = await pageFor(mine, 'limit=20');
    expect(all.posts.filter(([, action]) => action === 'hand_back')).toEqual([]);
  } finally {
    vi.setSystemTime(NOW);
  }
}, 120_000);
