/**
 * Who the Feed sends a customer's photos to: the desk, and a handyman who holds the job or may take
 * it. The privacy notice says so (apps/web, `PrivacyPage.tsx`), and so does docs/compliance/dpia.md.
 * Read through `GET /v1/feed`, as the handyman app reads it. Invented people; no model.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, FeedView, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  assignLead,
  importPastJob,
  memoryObjectStore,
  postJobToFeed,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { createApp } from './app';
import { seedFixtureCustomer, seedQuoteFixture } from './quote-fixtures';

const NOW = new Date('2026-10-06T10:00:00Z');
const BY = systemActor('feed-pictures-test');
const PHOTO = readFileSync(`${JOURNEY_MEDIA_DIR}/dripping-tap.jpg`);

let t: TestDatabase;
let business: SeededBusiness;
let app: ReturnType<typeof createApp>;
/** Callum and Dev have the trades the job needs; Priya lays floors. */
const handymen: Record<'callum' | 'dev' | 'priya', string> = { callum: '', dev: '', priya: '' };
const store = memoryObjectStore();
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
  jobId = (await seedQuoteFixture(t.db, business, { handyman: handymen.callum, customer, lead: false }))
    .jobId;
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

it("sends an open job's customer photos only to a handyman who may take it, and to the desk", async () => {
  expect(await picturesFor('callum')).toBe(1);
  expect(await picturesFor('dev')).toBe(1);
  expect(await picturesFor('priya')).toBe(0);
  expect(await picturesFor('desk')).toBe(1);
});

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
