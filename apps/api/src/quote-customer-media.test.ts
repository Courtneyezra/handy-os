/**
 * Her own photos and videos on her quote page: the link lists only the files the job's customer sent
 * of that job, and its media address serves only those. Another job's files, even her own, and
 * another business's files are never listed and never served. The repository's free-licence test
 * media only (`packages/evals/journeys/media/README.md`).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  attributeTurnToJob,
  inboundDocumentIds,
  receiveMessage,
  storeCustomerTurnMedia,
} from '@handy-os/comms';
import { QUOTE_PAGE_ROUTES, QuotePageView, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { JOURNEY_MEDIA_DIR, V1_MEDIA_DIR } from '@handy-os/evals';
import { createFakeDocumentStore, createFakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const image = {
  bytes: new Uint8Array(readFileSync(join(JOURNEY_MEDIA_DIR, 'dripping-tap.jpg'))),
  contentType: 'image/jpeg',
};
const video = {
  bytes: new Uint8Array(readFileSync(join(V1_MEDIA_DIR, 'synthetic-customer-video.mp4'))),
  contentType: 'video/mp4',
};

let t: TestDatabase;
let seeded: SeededBusinesses;
const store = memoryObjectStore({ durability: 'stored' });
let routes: (request: Request) => Promise<Response>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    photos: store,
    paymentWebhookSecretFor: () => null,
    publicBaseUrl: `${API}/`,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
});
afterAll(() => t.close());

/** A photo and a video from the business's customer, stored and attributed to the job. */
async function sent(business: SeededBusiness, jobId: string): Promise<string[]> {
  const received = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: business.customerPhone,
      to: business.businessPhone,
      body: 'Here are a picture and a video.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      media: [
        { contentType: image.contentType, ref: 'photo' },
        { contentType: video.contentType, ref: 'video' },
      ],
    },
    { now: () => NOW },
  );
  if (received.outcome !== 'recorded') throw new Error('missing test turn');
  await storeCustomerTurnMedia(t.db, business, received.turnId, {
    store,
    provider: { read: async (ref) => (ref === 'photo' ? image : video) },
  });
  await withBusiness(t.db, business, (scope) =>
    attributeTurnToJob(scope, { turnId: received.turnId, jobId, by: systemActor('test-fixture') }),
  );
  const [turn] = await t.admin<{ media: unknown }>('select media from turns where id=$1', [received.turnId]);
  return inboundDocumentIds(turn!.media);
}

const mediaPath = (token: string, documentId: string) =>
  QUOTE_PAGE_ROUTES.customerMedia.replace(':token', token).replace(':documentId', documentId);
const get = (address: string) => routes(new Request(`${API}${address}`));

async function page(token: string): Promise<QuotePageView> {
  const response = await get(QUOTE_PAGE_ROUTES.view.replace(':token', token));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
}

it('lists and serves only her own media of this job, never another job’s or another business’s', async () => {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const mine = await seedQuoteFixture(t.db, seeded.first, { handyman });
  const other = await seedQuoteFixture(t.db, seeded.first, { handyman, title: 'Another job of hers' });

  // Nothing sent yet: the page carries no media at all.
  expect((await page(mine.token)).customerMedia).toBeUndefined();

  const own = await sent(seeded.first, mine.jobId);
  const otherJob = await sent(seeded.first, other.jobId);
  const otherBusiness = await sent(seeded.second, seeded.second.jobId);
  expect(own).toHaveLength(2);

  const view = await page(mine.token);
  // One message's files share a moment, so their order within it is not asserted.
  expect(view.customerMedia).toHaveLength(2);
  expect(view.customerMedia).toEqual(
    expect.arrayContaining([
      { url: `${API}${mediaPath(mine.token, own[0]!)}`, media: 'photo' },
      { url: `${API}${mediaPath(mine.token, own[1]!)}`, media: 'video' },
    ]),
  );
  // The other job's link lists its own files, not hers of this job.
  expect((await page(other.token)).customerMedia?.map((m) => m.url).sort()).toEqual(
    otherJob.map((id) => `${API}${mediaPath(other.token, id)}`).sort(),
  );

  // Her own: a redirect to a short-lived read of the very bytes she sent.
  for (const [index, documentId] of own.entries()) {
    const redirected = await get(mediaPath(mine.token, documentId));
    expect(redirected.status).toBe(302);
    const read = new URL(redirected.headers.get('location')!);
    expect(await store.readGranted(read.pathname.split('/').at(-1)!)).toEqual(index === 0 ? image : video);
  }

  // Any other file through this link is not found: another job's, another business's, an unknown id.
  for (const documentId of [...otherJob, ...otherBusiness, randomUUID()]) {
    const refused = await get(mediaPath(mine.token, documentId));
    expect(refused.status).toBe(404);
    expect(refused.headers.get('location')).toBeNull();
  }
  // An unknown link serves nothing either.
  expect((await get(mediaPath('not-a-real-link-token', own[0]!))).status).toBe(404);
});

/**
 * HAO-2059 part voice-only: the handyman's photos of a change the customer has answered are served
 * through her link; those of a change still being priced are not, and his voice note never is.
 */
it('serves his photos of an answered change, never of one being priced, and never a voice note', async () => {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman });
  const file = async (kind: 'extra_work_photo' | 'extra_work_voice', contentType: string) => {
    const documentId = randomUUID();
    const storageKey = `tests/extra-work/${documentId}`;
    const bytes = kind === 'extra_work_photo' ? image.bytes : Uint8Array.from([9, 9, 9]);
    await store.put(storageKey, bytes, contentType);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.documents).values({
        id: documentId,
        businessId: scope.businessId,
        kind,
        storageKey,
        durability: 'stored',
        retentionClass: 'job_record',
        jobId: fixture.jobId,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        subjectId: documentId,
        actor: systemActor('test'),
        payload: { kind },
        idempotencyKey: `test:${documentId}`,
        jobId: fixture.jobId,
      });
    });
    return documentId;
  };
  const find = (status: 'declined' | 'pricing', photoId: string, voiceId: string) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.extraWork).values({
        id,
        businessId: scope.businessId,
        jobId: fixture.jobId,
        status,
        description: 'Loose rail',
        foundBy: handyman,
        photoIds: [photoId],
        voiceId,
        voiceSeconds: 40,
        bookedMinutes: 60,
        ...(status === 'declined'
          ? { answer: { at: NOW.toISOString(), title: 'Fix a rail', pricePence: 5000, changes: [] } }
          : {}),
      });
      await appendEvent(scope, {
        type: 'extra.work_found',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId: fixture.jobId },
        idempotencyKey: `test:${id}`,
        jobId: fixture.jobId,
      });
    });

  const priced = await file('extra_work_photo', 'image/jpeg');
  const answered = await file('extra_work_photo', 'image/jpeg');
  const voice = await file('extra_work_voice', 'audio/mp4');
  await find('pricing', priced, voice);
  expect((await get(mediaPath(fixture.token, priced))).status).toBe(404);

  await find('declined', answered, voice);
  const served = await get(mediaPath(fixture.token, answered));
  expect(served.status).toBe(302);
  expect(
    await store.readGranted(new URL(served.headers.get('location')!).pathname.split('/').at(-1)!),
  ).toEqual(image);
  expect((await get(mediaPath(fixture.token, voice))).status).toBe(404);
});
