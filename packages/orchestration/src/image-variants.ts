/**
 * Web-sized copies of a photo the business uploaded (`IMAGE_VARIANTS` in @handy-os/contracts).
 *
 * When a work example (a gallery example, the hero or a Feed post's picture), a handyman's photo or
 * scene, or a team member's photo is confirmed as stored, the original is read back once, resized to
 * each width its kind takes (never enlarged), encoded as WebP with its metadata stripped (a phone
 * photo's location goes with it), stored beside the original, and recorded on the document row with a
 * `document.variants_made` event. The original is kept as uploaded.
 *
 * A work example that is a video gets one copy, its poster: the first frame (`video-poster.ts`) made into the
 * `VIDEO_POSTER_VARIANT` size, stored and recorded exactly as a photo's copy is.
 *
 * Making them never refuses a confirm: a file the encoder cannot read keeps no variants, and the
 * page shows the original as it did before (a video, a dark card). A document confirmed before
 * variants existed is caught up by `backfillImageVariants`.
 */
import { createHash } from 'node:crypto';
import {
  IMAGE_VARIANT_CONTENT_TYPE,
  IMAGE_VARIANTS,
  IMAGE_VARIANTS_BY_KIND,
  ImageVariants,
  imageVariantStorageKey,
  type Actor,
  type ImageVariant,
  type ImageVariantName,
  VIDEO_POSTER_VARIANT,
  WORK_EXAMPLE_TYPES,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import type { ObjectStore } from '@handy-os/money';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import sharp from 'sharp';
import { documentUploaded } from './storage';
import { videoFirstFrame } from './video-poster';

const { documents } = schema;

const PHOTO_TYPE = /^image\/(jpeg|png|webp)$/;
/** A gallery video's types: those the gallery takes as video. */
const isVideoType = (contentType: string): boolean =>
  Object.hasOwn(WORK_EXAMPLE_TYPES, contentType) && WORK_EXAMPLE_TYPES[contentType]!.media === 'video';
/** Refuse to decode anything with more pixels than this: a decompression bomb, not a photo. */
const MAX_INPUT_PIXELS = 80_000_000;

/** One variant made, with its bytes, before it is stored. */
export interface MadeVariant extends ImageVariant {
  bytes: Uint8Array;
}

/**
 * Resize one photo's bytes to each named width as WebP. Rotated by its EXIF orientation first, so
 * a portrait phone photo stays upright once the metadata is gone. Null when the bytes are not an
 * image the encoder can read.
 */
export async function makeImageVariants(
  bytes: Uint8Array,
  names: readonly ImageVariantName[],
): Promise<MadeVariant[] | null> {
  try {
    const made: MadeVariant[] = [];
    for (const name of names) {
      const { width, quality } = IMAGE_VARIANTS[name];
      const { data, info } = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality, effort: 4 })
        .toBuffer({ resolveWithObject: true });
      const out = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      made.push({
        name,
        sha256: createHash('sha256').update(out).digest('hex'),
        width: info.width,
        height: info.height,
        byteLength: out.byteLength,
        bytes: out,
      });
    }
    return made;
  } catch {
    return null;
  }
}

interface PhotoDocument {
  id: string;
  kind: string;
  storageKey: string;
  partyId: string | null;
}

/**
 * Make and record the variants for one confirmed photo, if its kind takes any and it has none yet.
 * Answers the variants recorded, or null when none could be made (the page then shows the original).
 * Called inside the confirm's own transaction, after the bytes were checked.
 */
export async function ensureImageVariants(
  scope: BusinessScope,
  document: PhotoDocument,
  store: ObjectStore,
  by: Actor,
): Promise<ImageVariants | null> {
  const kindNames = IMAGE_VARIANTS_BY_KIND[document.kind];
  if (!kindNames?.length) return null;
  // Read the type before the bytes: a video example takes only its poster.
  const head = await store.head(document.storageKey);
  if (!head) return null;
  const video = document.kind === 'work_example' && isVideoType(head.contentType);
  if (!video && !PHOTO_TYPE.test(head.contentType)) return null;
  const names: readonly ImageVariantName[] = video ? [VIDEO_POSTER_VARIANT] : kindNames;
  const [row] = await scope.tx
    .select({ imageVariants: documents.imageVariants })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, document.id)));
  const held = row?.imageVariants ? ImageVariants.safeParse(row.imageVariants) : null;
  if (held?.success && names.every((name) => held.data.some((variant) => variant.name === name)))
    return held.data;

  const original = await store.get(document.storageKey);
  if (!original || original.contentType !== head.contentType) return null;
  const still = video ? await videoFirstFrame(original.bytes) : original.bytes;
  if (!still) return null;
  const made = await makeImageVariants(still, names);
  if (!made) return null;
  for (const variant of made)
    await store.put(
      imageVariantStorageKey(document.storageKey, variant.name),
      variant.bytes,
      IMAGE_VARIANT_CONTENT_TYPE,
    );
  const variants: ImageVariants = made.map(({ bytes: _bytes, ...variant }) => variant);
  await scope.tx
    .update(documents)
    .set({ imageVariants: variants })
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, document.id)));
  await appendEvent(scope, {
    type: 'document.variants_made',
    actor: by,
    subjectId: document.id,
    payload: { variants: variants.map((variant) => variant.name) },
    // The same bytes make the same variants, so a retried make is the same change. A video's
    // poster is a copy like any other, so it is recorded as one.
    idempotencyKey: `document.variants_made:${document.id}:${variants.map((v) => v.sha256).join(':')}`,
    ...(document.partyId ? { partyId: document.partyId } : {}),
  });
  return variants;
}

/** A document's recorded variants, or an empty list for one confirmed before they existed. */
export function recordedVariants(value: unknown): ImageVariants {
  if (value === null || value === undefined) return [];
  const parsed = ImageVariants.safeParse(value);
  return parsed.success ? parsed.data : [];
}

/**
 * Catch up the photos confirmed before variants were made, and the videos confirmed before posters
 * were: every live work example, profile photo (a handyman's scenes among them) and team photo of
 * this business whose bytes are in the store and that has no variants. Answers how many were made and
 * how many could not be (a file the encoder cannot read keeps showing its original). Safe to run
 * again: a photo with variants is skipped.
 */
export async function backfillImageVariants(
  scope: BusinessScope,
  store: ObjectStore,
  by: Actor,
): Promise<{ made: number; skipped: number }> {
  const rows = await scope.tx
    .select({
      id: documents.id,
      kind: documents.kind,
      storageKey: documents.storageKey,
      contentHash: documents.contentHash,
      durability: documents.durability,
      partyId: documents.partyId,
    })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        inArray(documents.kind, ['work_example', 'profile_photo', 'team_photo']),
        isNull(documents.erasedAt),
        isNull(documents.imageVariants),
      ),
    );
  let made = 0;
  let skipped = 0;
  for (const row of rows) {
    if (!(await documentUploaded(store, row))) {
      skipped += 1;
      continue;
    }
    if (await ensureImageVariants(scope, row, store, by)) made += 1;
    else skipped += 1;
  }
  return { made, skipped };
}
