/**
 * A stored video's still image and smaller copy: made once by the queued job, recorded on the
 * document, read in place of the original, and gone with it. An embedded Postgres, the memory
 * object store and a decoder that returns fixed bytes; the real decoder is proved in the worker
 * (apps/worker/src/video-prep.test.ts).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentVariantKey, systemActor, videoPrepDedupeKey } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { importPastJob } from './feed';
import { memoryObjectStore, type MemoryObjectStore } from './storage';
import {
  prepareVideoVariants,
  queueVideoBackfill,
  signMediaRead,
  type VideoPreparer,
} from './video-variants';

const TEST = systemActor('test');
const VIDEO = new TextEncoder().encode('an invented video');
const POSTER = new TextEncoder().encode('its still');
const PLAYBACK = new TextEncoder().encode('its smaller copy');

let t: TestDatabase;
let seeded: SeededBusinesses;
let store: MemoryObjectStore;
let decoded = 0;

const prepare: VideoPreparer = async () => {
  decoded += 1;
  return {
    poster: { bytes: POSTER, width: 406, height: 720 },
    playback: { bytes: PLAYBACK, width: 406, height: 720 },
  };
};

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  store = memoryObjectStore();
});
afterAll(() => t.close());

const context = () => ({ businessId: seeded.first.businessId });

/** A customer's video as the intake leaves it: a document row and its bytes in the store. */
async function storedVideo(contentType = 'video/mp4'): Promise<string> {
  const documentId = randomUUID();
  const storageKey = `${context().businessId}/customer-media/${documentId}`;
  await store.put(storageKey, VIDEO, contentType);
  await withBusiness(t.db, context(), async (scope) => {
    await scope.tx.insert(schema.documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'customer_video',
      storageKey,
      durability: store.durability,
      retentionClass: 'job_record',
      partyId: seeded.first.parties.customer,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: TEST,
      subjectId: documentId,
      payload: { kind: 'customer_video' },
      idempotencyKey: `document.recorded:${storageKey}`,
    });
  });
  return documentId;
}

const rowOf = (documentId: string) =>
  withBusiness(t.db, context(), async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(schema.documents)
      .where(and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.id, documentId)));
    return row!;
  });

const pendingPrep = (documentId: string) =>
  t.admin(`select 1 from queue.jobs where dedupe_key = $1 and status = 'pending'`, [
    videoPrepDedupeKey(documentId),
  ]);

describe("a stored video's variants", () => {
  it('are made once, recorded on the document, and read in place of the original', async () => {
    const documentId = await storedVideo();
    const before = await rowOf(documentId);
    const original = await signMediaRead(store, context().businessId, before);
    expect(original.url).not.toBeNull();
    expect(original.posterUrl).toBeUndefined();

    decoded = 0;
    expect(await prepareVideoVariants(t.db, context(), documentId, { store, prepare })).toBe('prepared');
    const after = await rowOf(documentId);
    expect(after.variants).toEqual({
      poster: { contentType: 'image/jpeg', byteLength: POSTER.byteLength, width: 406, height: 720 },
      playback: { contentType: 'video/mp4', byteLength: PLAYBACK.byteLength, width: 406, height: 720 },
    });
    // The original is kept, and the two copies are where the document says they are.
    expect((await store.get(after.storageKey))?.bytes).toEqual(VIDEO);
    const keys = (['poster', 'playback'] as const).map((variant) =>
      documentVariantKey(context().businessId, documentId, variant),
    );
    expect((await store.get(keys[0]!))?.contentType).toBe('image/jpeg');
    expect((await store.get(keys[1]!))?.contentType).toBe('video/mp4');

    const read = await signMediaRead(store, context().businessId, after);
    expect(read.url).not.toBe(original.url);
    const token = (url: string) => url.split('/').pop()!.split('?')[0]!;
    expect((await store.readGranted(token(read.url!)))?.bytes).toEqual(PLAYBACK);
    expect((await store.readGranted(token(read.posterUrl!)))?.bytes).toEqual(POSTER);

    // The job is delivered at least once: a second run decodes nothing and records nothing.
    expect(await prepareVideoVariants(t.db, context(), documentId, { store, prepare })).toBe('skipped');
    expect(decoded).toBe(1);
    const events = await t.admin(
      `select 1 from events where type = 'document.variants_prepared' and subject_id = $1`,
      [documentId],
    );
    expect(events).toHaveLength(1);
  });

  it('marks a file that cannot be decoded, so it is not tried on every sweep', async () => {
    const documentId = await storedVideo();
    const outcome = await prepareVideoVariants(t.db, context(), documentId, {
      store,
      prepare: async () => 'unreadable',
    });
    expect(outcome).toBe('unreadable');
    const row = await rowOf(documentId);
    expect(row.variants).toEqual({ unreadable: true });
    const read = await signMediaRead(store, context().businessId, row);
    expect(read.url).not.toBeNull();
    expect(read.posterUrl).toBeUndefined();
  });

  it('leaves a photo, a missing file and another business alone', async () => {
    const photo = await storedVideo('image/jpeg');
    expect(await prepareVideoVariants(t.db, context(), photo, { store, prepare })).toBe('skipped');
    expect((await rowOf(photo)).variants).toEqual({});
    const video = await storedVideo();
    const other = { businessId: seeded.second.businessId };
    expect(await prepareVideoVariants(t.db, other, video, { store, prepare })).toBe('skipped');
    expect(await prepareVideoVariants(t.db, context(), randomUUID(), { store, prepare })).toBe('skipped');
  });

  it('keeps nothing of a video erased while its copies were being made', async () => {
    const documentId = await storedVideo();
    const erasing: VideoPreparer = async (video) => {
      await withBusiness(t.db, context(), async (scope) => {
        await scope.tx
          .update(schema.documents)
          .set({ erasedAt: new Date() })
          .where(and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.id, documentId)));
        await appendEvent(scope, {
          type: 'document.erased',
          actor: TEST,
          subjectId: documentId,
          payload: { reason: 'erasure' },
          idempotencyKey: `document.erased:${documentId}`,
        });
      });
      return prepare(video);
    };
    expect(await prepareVideoVariants(t.db, context(), documentId, { store, prepare: erasing })).toBe(
      'skipped',
    );
    expect((await rowOf(documentId)).variants).toEqual({});
    for (const variant of ['poster', 'playback'] as const)
      expect(await store.get(documentVariantKey(context().businessId, documentId, variant))).toBeNull();
  });

  it('queues the job with a past job stored as a video, and the sweep finds what was never queued', async () => {
    const stray = await storedVideo();
    expect(await pendingPrep(stray)).toHaveLength(0);
    await withBusiness(t.db, context(), (scope) =>
      importPastJob(
        scope,
        {
          sourceRef: 'past-video-1',
          title: 'Refit a kitchen tap',
          parts: ['Refit the tap'],
          district: 'NG1',
          postedAt: new Date('2026-09-01T10:00:00Z'),
          files: [
            { bytes: new TextEncoder().encode('a past video'), contentType: 'video/mp4', media: 'video' },
          ],
        },
        TEST,
        store,
      ),
    );
    const queued = await t.admin<{ dedupe_key: string }>(
      `select dedupe_key from queue.jobs where type = 'media.prepare_video'`,
    );
    expect(queued).toHaveLength(1);

    const found = await withBusiness(t.db, context(), (scope) => queueVideoBackfill(scope));
    expect(found).toBeGreaterThanOrEqual(2);
    expect(await pendingPrep(stray)).toHaveLength(1);
    // Asked again, it queues nothing twice.
    const total = async () =>
      (await t.admin(`select 1 from queue.jobs where type = 'media.prepare_video'`)).length;
    const first = await total();
    await withBusiness(t.db, context(), (scope) => queueVideoBackfill(scope));
    expect(await total()).toBe(first);
  });
});
