/**
 * The web-sized copies of a photo: made when it is confirmed, stored beside the original and
 * recorded on its row with an event; never made of a file the encoder cannot read; caught up for a
 * photo confirmed before they existed. A gallery video's poster and its short muted preview clip are
 * made and recorded the same way.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import {
  IMAGE_VARIANTS_BY_KIND,
  imageVariantStorageKey,
  systemActor,
  VIDEO_CLIP_VARIANT,
  VIDEO_POSTER_VARIANT,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { memoryObjectStore } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import {
  backfillImageVariants,
  imageForReading,
  makeImageVariants,
  recordedVariants,
} from './image-variants';
import { samplePhoto, sampleVideo } from './testing';
import { videoFirstFrame } from './video-poster';
import { confirmWorkExample, prepareWorkExample } from './work-gallery';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const by = systemActor('test');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('making the copies', () => {
  it('makes a WebP no wider than each size, smaller than the original, and never enlarges', async () => {
    const original = await samplePhoto(2400, 1600);
    const made = (await makeImageVariants(original, ['w1600', 'w800', 'w600']))!;
    expect(made.map(({ name, width, height }) => ({ name, width, height }))).toEqual([
      { name: 'w1600', width: 1600, height: 1067 },
      { name: 'w800', width: 800, height: 533 },
      { name: 'w600', width: 600, height: 400 },
    ]);
    for (const variant of made) {
      expect((await sharp(variant.bytes).metadata()).format).toBe('webp');
      expect(variant.byteLength).toBe(variant.bytes.byteLength);
      expect(variant.sha256).toBe(sha(variant.bytes));
      expect(variant.byteLength).toBeLessThan(original.byteLength / 4);
    }
    // A photo smaller than a size keeps its own width.
    const small = (await makeImageVariants(await samplePhoto(500, 400), ['w800']))!;
    expect([small[0]!.width, small[0]!.height]).toEqual([500, 400]);
  });

  it('turns a phone photo upright by its orientation, then drops its metadata', async () => {
    const sideways = await sharp(await samplePhoto(1200, 800))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const [variant] = (await makeImageVariants(new Uint8Array(sideways), ['w600']))!;
    expect([variant!.width, variant!.height]).toEqual([600, 900]);
    const metadata = await sharp(variant!.bytes).metadata();
    expect(metadata.orientation).toBeUndefined();
    expect(metadata.exif).toBeUndefined();
  });

  it('makes nothing of bytes that are not a photo', async () => {
    expect(await makeImageVariants(new TextEncoder().encode('not a photo'), ['w600'])).toBeNull();
  });

  // A customer's photo can be up to 100 MB, more than the description model takes in one request.
  it('makes a customer photo small enough to read: upright, at most 2,048 pixels, JPEG without metadata', async () => {
    const sideways = await sharp(await samplePhoto(3000, 2000))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const reading = (await imageForReading(new Uint8Array(sideways)))!;
    const metadata = await sharp(reading).metadata();
    expect([metadata.format, metadata.width, metadata.height]).toEqual(['jpeg', 1365, 2048]);
    expect(metadata.exif).toBeUndefined();
    expect(await imageForReading(new TextEncoder().encode('not a photo'))).toBeNull();
  });
});

describe('on confirm, and caught up later', () => {
  it('stores the copies beside the original and records them on the row with an event', async () => {
    const store = memoryObjectStore({ durability: 'stored' });
    const bytes = await samplePhoto(2000, 1500);
    const documentId = await withBusiness(t.db, seeded.first, async (scope) => {
      const asked = await prepareWorkExample(
        scope,
        { contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256: sha(bytes), by },
        store,
      );
      await store.receive(asked.url.split('/').at(-1)!, bytes, 'image/jpeg');
      await confirmWorkExample(scope, { documentId: asked.documentId, caption: 'A hung door', by }, store);
      return asked.documentId;
    });
    const { row, events } = await withBusiness(t.db, seeded.first, async (scope) => {
      const [row] = await scope.tx
        .select()
        .from(schema.documents)
        .where(and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.id, documentId)));
      const events = await scope.tx
        .select({ type: schema.events.type, payload: schema.events.payload })
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.subjectId, documentId)));
      return { row: row!, events };
    });
    const variants = recordedVariants(row.imageVariants);
    expect(variants.map((variant) => variant.name)).toEqual(IMAGE_VARIANTS_BY_KIND.work_example);
    for (const variant of variants) {
      const stored = await store.get(imageVariantStorageKey(row.storageKey, variant.name));
      expect(stored?.contentType).toBe('image/webp');
      expect(sha(stored!.bytes)).toBe(variant.sha256);
    }
    // The original is kept as it was uploaded.
    expect(sha((await store.get(row.storageKey))!.bytes)).toBe(sha(bytes));
    expect(events).toContainEqual({
      type: 'document.variants_made',
      payload: { variants: ['w1600', 'w800', 'w600'] },
    });

    // Confirming it again (a new caption) makes nothing new.
    await withBusiness(t.db, seeded.first, (scope) =>
      confirmWorkExample(scope, { documentId, caption: 'A rehung door', by }, store),
    );
    const again = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ type: schema.events.type })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, documentId),
            eq(schema.events.type, 'document.variants_made'),
          ),
        ),
    );
    expect(again).toHaveLength(1);
  });

  it('confirms a file the encoder cannot read, with no copies: the page shows its original', async () => {
    const store = memoryObjectStore({ durability: 'stored' });
    const bytes = new TextEncoder().encode('a photo the encoder cannot read');
    const variants = await withBusiness(t.db, seeded.first, async (scope) => {
      const asked = await prepareWorkExample(
        scope,
        { contentType: 'image/png', byteLength: bytes.byteLength, sha256: sha(bytes), by },
        store,
      );
      await store.receive(asked.url.split('/').at(-1)!, bytes, 'image/png');
      await confirmWorkExample(scope, { documentId: asked.documentId, caption: 'A shelf', by }, store);
      const [row] = await scope.tx
        .select({ imageVariants: schema.documents.imageVariants })
        .from(schema.documents)
        .where(
          and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.id, asked.documentId)),
        );
      return row!.imageVariants;
    });
    expect(variants).toBeNull();
  });

  it('catches up a photo uploaded before copies were made, once, and only in its own business', async () => {
    const store = memoryObjectStore();
    const bytes = await samplePhoto(1000, 1000);
    // Uploaded, never confirmed with copies: as a photo from before they existed stands.
    const documentId = await withBusiness(t.db, seeded.second, async (scope) => {
      const asked = await prepareWorkExample(
        scope,
        { contentType: 'image/jpeg', byteLength: bytes.byteLength, sha256: sha(bytes), by },
        store,
      );
      await store.receive(asked.url.split('/').at(-1)!, bytes, 'image/jpeg');
      return asked.documentId;
    });
    // The first business has nothing of the second's to catch up.
    const first = await withBusiness(t.db, seeded.first, (scope) => backfillImageVariants(scope, store, by));
    expect(first.made).toBe(0);
    const caught = await withBusiness(t.db, seeded.second, (scope) =>
      backfillImageVariants(scope, store, by),
    );
    expect(caught).toEqual({ made: 1, skipped: 0 });
    const row = await withBusiness(t.db, seeded.second, async (scope) => {
      const [found] = await scope.tx
        .select({ imageVariants: schema.documents.imageVariants })
        .from(schema.documents)
        .where(and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.id, documentId)));
      return found!;
    });
    expect(recordedVariants(row.imageVariants).map((variant) => variant.width)).toEqual([1000, 800, 600]);
    expect(
      await withBusiness(t.db, seeded.second, (scope) => backfillImageVariants(scope, store, by)),
    ).toEqual({ made: 0, skipped: 0 });
  });
});

/** What ffmpeg says of an MP4: its length in seconds, its picture's size and whether it has sound. */
async function probe(bytes: Uint8Array) {
  const dir = await mkdtemp(join(tmpdir(), 'handy-probe-'));
  try {
    await writeFile(join(dir, 'clip.mp4'), bytes);
    const said = await new Promise<string>((resolve) =>
      // With no output named ffmpeg describes the input and exits in error, which is expected.
      execFile(
        process.env['FFMPEG_PATH'] || 'ffmpeg',
        ['-hide_banner', '-i', join(dir, 'clip.mp4')],
        (_error, _stdout, stderr) => resolve(stderr),
      ),
    );
    const [, h, m, s] = /Duration: (\d+):(\d+):([\d.]+)/.exec(said)!;
    const [, width, height] = /Video: .*?, (\d+)x(\d+)/.exec(said)!;
    return {
      seconds: Number(h) * 3600 + Number(m) * 60 + Number(s),
      size: [Number(width), Number(height)],
      sound: said.includes('Audio:'),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A reel confirmed into the first business's gallery: its document id. */
async function confirmedReel(store: ReturnType<typeof memoryObjectStore>, bytes: Uint8Array) {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const asked = await prepareWorkExample(
      scope,
      { contentType: 'video/mp4', byteLength: bytes.byteLength, sha256: sha(bytes), by },
      store,
    );
    await store.receive(asked.url.split('/').at(-1)!, bytes, 'video/mp4');
    await confirmWorkExample(
      scope,
      { documentId: asked.documentId, caption: 'A floor going down', real: true, by },
      store,
    );
    return asked.documentId;
  });
}

const documentRow = (documentId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(schema.documents)
      .where(and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.id, documentId)));
    return row!;
  });

describe('a gallery video’s copies', () => {
  it('makes its first frame into a poster and its first five seconds into a silent clip a card wide', async () => {
    const bytes = await sampleVideo(720, 1280, 8, 'testsrc2', true);
    // ffmpeg is installed wherever the checks run (CI's runner and the deployment image).
    expect(bytes, 'ffmpeg must be installed to make a sample clip').not.toBeNull();
    expect((await probe(bytes!)).sound).toBe(true);
    const store = memoryObjectStore({ durability: 'stored' });
    const documentId = await confirmedReel(store, bytes!);
    const row = await documentRow(documentId);
    const variants = recordedVariants(row.imageVariants);
    expect(variants.map(({ name, width, height }) => ({ name, width, height }))).toEqual([
      { name: VIDEO_POSTER_VARIANT, width: 600, height: 1067 },
      { name: VIDEO_CLIP_VARIANT, width: 480, height: 854 },
    ]);
    const poster = await store.get(imageVariantStorageKey(row.storageKey, VIDEO_POSTER_VARIANT));
    expect(poster?.contentType).toBe('image/webp');
    expect((await sharp(poster!.bytes).metadata()).format).toBe('webp');
    expect(sha(poster!.bytes)).toBe(variants[0]!.sha256);
    const clip = await store.get(imageVariantStorageKey(row.storageKey, VIDEO_CLIP_VARIANT));
    expect(clip?.contentType).toBe('video/mp4');
    expect(sha(clip!.bytes)).toBe(variants[1]!.sha256);
    expect(await probe(clip!.bytes)).toEqual({ seconds: 5, size: [480, 854], sound: false });
    const events = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ type: schema.events.type, payload: schema.events.payload })
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.subjectId, documentId))),
    );
    expect(events).toContainEqual({
      type: 'document.variants_made',
      payload: { variants: ['w600', 'clip'] },
    });
    // The upload itself is kept as it was.
    expect(sha((await store.get(row.storageKey))!.bytes)).toBe(sha(bytes!));
  });

  it('catches up the clip of a video that has only its poster, once', async () => {
    const store = memoryObjectStore();
    const bytes = (await sampleVideo(360, 640, 1, 'smptebars'))!;
    // As a video confirmed before preview clips stands: uploaded, its poster alone made and recorded.
    const documentId = await withBusiness(t.db, seeded.first, async (scope) => {
      const asked = await prepareWorkExample(
        scope,
        { contentType: 'video/mp4', byteLength: bytes.byteLength, sha256: sha(bytes), by },
        store,
      );
      await store.receive(asked.url.split('/').at(-1)!, bytes, 'video/mp4');
      const [poster] = (await makeImageVariants((await videoFirstFrame(bytes))!, [VIDEO_POSTER_VARIANT]))!;
      const { bytes: still, ...recorded } = poster!;
      const at = and(
        eq(schema.documents.businessId, scope.businessId),
        eq(schema.documents.id, asked.documentId),
      );
      const [row] = await scope.tx
        .update(schema.documents)
        .set({ imageVariants: [recorded] })
        .where(at)
        .returning({ storageKey: schema.documents.storageKey });
      await store.put(imageVariantStorageKey(row!.storageKey, VIDEO_POSTER_VARIANT), still, 'image/webp');
      await appendEvent(scope, {
        type: 'document.variants_made',
        actor: by,
        subjectId: asked.documentId,
        payload: { variants: [VIDEO_POSTER_VARIANT] },
        idempotencyKey: `document.variants_made:${asked.documentId}:${recorded.sha256}`,
      });
      return asked.documentId;
    });
    const run = () => withBusiness(t.db, seeded.first, (scope) => backfillImageVariants(scope, store, by));
    expect(await run()).toEqual({ made: 1, skipped: expect.any(Number) });
    expect(recordedVariants((await documentRow(documentId)).imageVariants).map((v) => v.name)).toEqual([
      VIDEO_POSTER_VARIANT,
      VIDEO_CLIP_VARIANT,
    ]);
    expect((await run()).made).toBe(0);
  });

  it('makes no poster of a file ffmpeg cannot read, and still confirms it', async () => {
    const store = memoryObjectStore({ durability: 'stored' });
    const bytes = new TextEncoder().encode('a clip ffmpeg cannot read');
    const variants = await withBusiness(t.db, seeded.first, async (scope) => {
      const asked = await prepareWorkExample(
        scope,
        { contentType: 'video/mp4', byteLength: bytes.byteLength, sha256: sha(bytes), by },
        store,
      );
      await store.receive(asked.url.split('/').at(-1)!, bytes, 'video/mp4');
      await confirmWorkExample(scope, { documentId: asked.documentId, caption: 'A wall', by }, store);
      const [row] = await scope.tx
        .select({ imageVariants: schema.documents.imageVariants })
        .from(schema.documents)
        .where(
          and(eq(schema.documents.businessId, scope.businessId), eq(schema.documents.id, asked.documentId)),
        );
      return row!.imageVariants;
    });
    expect(variants).toBeNull();
  });
});
