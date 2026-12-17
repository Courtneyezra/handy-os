/**
 * Web-sized copies of a photo the business uploaded (`IMAGE_VARIANTS` in @handy-os/contracts).
 *
 * When a work example (a gallery example, the hero or a Feed post's picture), a handyman's photo or
 * scene, or a team member's photo is confirmed as stored, the original is read back once, resized to
 * each width its kind takes (never enlarged), encoded as WebP with its metadata stripped (a phone
 * photo's location goes with it), stored beside the original, and recorded on the document row with a
 * `document.variants_made` event. The original is kept as uploaded.
 *
 * A work example that is a video gets two copies (`video-poster.ts`): its poster, the first frame
 * made into the `VIDEO_POSTER_VARIANT` size, and its muted preview clip (`VIDEO_CLIP_VARIANT`). Both
 * are stored and recorded as a photo's copies are.
 *
 * Making them never refuses a confirm: a file the encoder cannot read keeps no variants, and the
 * page shows the original as it did before (a video, a dark card, moving with the whole clip). A
 * document confirmed before a copy existed is caught up by `backfillImageVariants`.
 */
import { createHash } from 'node:crypto';
import {
  IMAGE_VARIANT_CONTENT_TYPE,
  IMAGE_VARIANTS,
  IMAGE_VARIANTS_BY_KIND,
  ImageVariants,
  imageVariantStorageKey,
  type Actor,
  type CopyName,
  type ImageVariant,
  type ImageVariantName,
  VIDEO_CLIP_CONTENT_TYPE,
  VIDEO_CLIP_VARIANT,
  VIDEO_POSTER_VARIANT,
  WORK_EXAMPLE_TYPES,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import type { ObjectStore } from '@handy-os/money';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import sharp from 'sharp';
import { documentUploaded } from './storage';
import { videoFirstFrame, videoPreviewClip } from './video-poster';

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

/**
 * A customer's photo too large to send the description model whole, made small enough to send:
 * upright, its longer side at most 2,048 pixels, as JPEG with its metadata stripped. Null when the
 * bytes are not an image the encoder can read.
 */
export async function imageForReading(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const data = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .rotate()
      .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } catch {
    return null;
  }
}

/** A video's preview clip as a copy to store, measured from its own first frame. */
async function makeVideoClip(bytes: Uint8Array): Promise<MadeVariant | null> {
  const clip = await videoPreviewClip(bytes);
  const frame = clip && (await videoFirstFrame(clip));
  if (!clip || !frame) return null;
  const { width, height } = await sharp(frame).metadata();
  if (!width || !height) return null;
  return {
    name: VIDEO_CLIP_VARIANT,
    sha256: createHash('sha256').update(clip).digest('hex'),
    width,
    height,
    byteLength: clip.byteLength,
    bytes: clip,
  };
}

/** The copies a video lacks, of those it takes: each is made on its own, so one failing keeps the other. */
async function makeVideoCopies(bytes: Uint8Array, held: readonly ImageVariant[]): Promise<MadeVariant[]> {
  const lacks = (name: CopyName) => !held.some((variant) => variant.name === name);
  const made: MadeVariant[] = [];
  if (lacks(VIDEO_POSTER_VARIANT)) {
    const frame = await videoFirstFrame(bytes);
    made.push(...((frame && (await makeImageVariants(frame, [VIDEO_POSTER_VARIANT]))) || []));
  }
  if (lacks(VIDEO_CLIP_VARIANT)) {
    const clip = await makeVideoClip(bytes);
    if (clip) made.push(clip);
  }
  return made;
}

interface PhotoDocument {
  id: string;
  kind: string;
  storageKey: string;
  partyId: string | null;
}

/**
 * Make and record the copies one confirmed file takes and does not have yet. Answers the copies the
 * row then holds, or null when it holds none (the page then shows the original).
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
  const names: readonly CopyName[] = video ? [VIDEO_POSTER_VARIANT, VIDEO_CLIP_VARIANT] : kindNames;
  const [row] = await scope.tx
    .select({ imageVariants: documents.imageVariants })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, document.id)));
  const held = recordedVariants(row?.imageVariants);
  const complete = names.every((name) => held.some((variant) => variant.name === name));
  if (complete) return held;

  const original = await store.get(document.storageKey);
  if (!original || original.contentType !== head.contentType) return held.length ? held : null;
  const made = video
    ? await makeVideoCopies(original.bytes, held)
    : await makeImageVariants(original.bytes, kindNames);
  if (!made?.length) return held.length ? held : null;
  for (const variant of made)
    await store.put(
      imageVariantStorageKey(document.storageKey, variant.name),
      variant.bytes,
      variant.name === VIDEO_CLIP_VARIANT ? VIDEO_CLIP_CONTENT_TYPE : IMAGE_VARIANT_CONTENT_TYPE,
    );
  const variants: ImageVariants = [
    ...held.filter((variant) => !made.some((one) => one.name === variant.name)),
    ...made.map(({ bytes: _bytes, ...variant }) => variant),
  ];
  await scope.tx
    .update(documents)
    .set({ imageVariants: variants })
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, document.id)));
  await appendEvent(scope, {
    type: 'document.variants_made',
    actor: by,
    subjectId: document.id,
    payload: { variants: variants.map((variant) => variant.name) },
    // The same bytes make the same copies, so a retried make is the same change.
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
 * Catch up the files confirmed before their copies were made on confirm: every live work example,
 * profile photo (a handyman's scenes among them) and team photo of this business whose bytes are in
 * the store and that has no copies, and every video example that lacks one of its two. Answers how
 * many files gained a copy and how many could not (a file the encoder cannot read keeps showing its
 * original). Safe to run again: a file with all its copies is skipped.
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
      imageVariants: documents.imageVariants,
    })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        inArray(documents.kind, ['work_example', 'profile_photo', 'team_photo']),
        isNull(documents.erasedAt),
      ),
    );
  let made = 0;
  let skipped = 0;
  for (const row of rows) {
    const held = recordedVariants(row.imageVariants);
    if (held.length && !(await lacksVideoCopy(row, held, store))) continue;
    if (!(await documentUploaded(store, row))) {
      skipped += 1;
      continue;
    }
    const now = await ensureImageVariants(scope, row, store, by);
    if (now && now.length > held.length) made += 1;
    else skipped += 1;
  }
  return { made, skipped };
}

/** Whether this is a video example without its poster or its preview clip. */
async function lacksVideoCopy(
  document: { kind: string; storageKey: string },
  held: ImageVariants,
  store: ObjectStore,
): Promise<boolean> {
  if (document.kind !== 'work_example') return false;
  const names = [VIDEO_POSTER_VARIANT, VIDEO_CLIP_VARIANT];
  if (names.every((name) => held.some((variant) => variant.name === name))) return false;
  const head = await store.head(document.storageKey);
  return !!head && isVideoType(head.contentType);
}
