/**
 * The quote page's gallery of example work, and the business's Google reviews beside it: what the
 * customer's page shows of the business beyond the quote. Both are curated by the business (the
 * founder or Ben, `showcase.manage`), never by a handyman.
 *
 * An example is a `work_example` document in the one object store, uploaded as a profile photo is:
 * ask for a signed upload URL bound to the declared type, size and sha256, PUT the bytes there, then
 * confirm. Confirm checks the bytes are the file that was named and adds it to the end of the
 * gallery, the `quoting.work_gallery` setting, with its caption. The gallery's order, captions and
 * membership change only through that setting, so its history is the settings' own. The API never
 * takes the bytes.
 *
 * A gallery file is not a job's: its document has no job and no person.
 */
import { randomUUID } from 'node:crypto';
import {
  HERO_IMAGE_VARIANTS,
  imageVariantStorageKey,
  VIDEO_CLIP_VARIANT,
  isUuid,
  WORK_EXAMPLE_TYPES,
  WORK_GALLERY_MAX,
  type Actor,
  type BusinessReviews,
  type ImageVariants,
  type QuoteShowcaseView,
  type WorkExample,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import type { ObjectStore, SignedUpload } from '@handy-os/money';
import {
  loadBusinessReviews,
  loadHeroImage,
  loadQuoteVideos,
  loadWorkGallery,
  setQuotingSetting,
} from '@handy-os/quoting';
import { and, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { ensureImageVariants, recordedVariants } from './image-variants';
import { documentUploaded, signDocumentRead } from './storage';
import { teamFiles } from './team';

const { documents } = schema;
const SHA256 = /^[a-f0-9]{64}$/;

/** Why a gallery change was refused. */
export type WorkGalleryRefusal = 'invalid' | 'not_found' | 'not_uploaded' | 'full';

export class WorkGalleryError extends Error {
  constructor(readonly refusal: WorkGalleryRefusal) {
    super(`the work gallery change was refused: ${refusal}`);
    this.name = 'WorkGalleryError';
  }
}

/** The key an example's bytes are stored under: the business is in it. */
export const workExampleStorageKey = (businessId: string, sha256: string): string =>
  `${businessId}/business/work_example/${sha256}`;

/** Ask to upload an example: the document is recorded `local_only` and a signed URL is returned. */
export async function prepareWorkExample(
  scope: BusinessScope,
  input: { contentType: string; byteLength: number; sha256: string; by: Actor },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const contentType = input.contentType.toLowerCase();
  const sha256 = input.sha256.toLowerCase();
  const type = Object.hasOwn(WORK_EXAMPLE_TYPES, contentType) ? WORK_EXAMPLE_TYPES[contentType] : undefined;
  if (!type || !SHA256.test(sha256)) throw new WorkGalleryError('invalid');
  if (!Number.isInteger(input.byteLength) || input.byteLength <= 0 || input.byteLength > type.maxBytes)
    throw new WorkGalleryError('invalid');
  const storageKey = workExampleStorageKey(scope.businessId, sha256);
  const [held] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
  const documentId = held?.id ?? randomUUID();
  if (!held) {
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'work_example',
      storageKey,
      durability: 'local_only',
      contentHash: sha256,
      // The business's own material, of no job and no person: kept while the business keeps it.
      retentionClass: 'job_record',
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: input.by,
      subjectId: documentId,
      payload: { kind: 'work_example' },
      idempotencyKey: `document.recorded:${storageKey}`,
    });
  }
  const signed = await store.signUpload({ storageKey, contentType, byteLength: input.byteLength, sha256 });
  return { documentId, ...signed };
}

/**
 * The bytes are in the store: check they are the file that was named, mark the document stored when
 * the store is the durable one, and add it to the end of the gallery with its caption. An example
 * already in the gallery keeps its place and takes the new caption.
 */
export async function confirmWorkExample(
  scope: BusinessScope,
  input: { documentId: string; caption: string; real?: boolean | undefined; by: Actor },
  store: ObjectStore,
): Promise<void> {
  const { document, type } = await uploadedExample(scope, input.documentId, input.by, store);
  const { items } = await loadWorkGallery(scope);
  const example: WorkExample = {
    documentId: document.id,
    media: type.media,
    caption: input.caption.trim(),
    ...(input.real ? { real: true } : {}),
  };
  const at = items.findIndex((item) => item.documentId === document.id);
  if (at < 0 && items.length >= WORK_GALLERY_MAX) throw new WorkGalleryError('full');
  const next = at < 0 ? [...items, example] : items.map((item, i) => (i === at ? example : item));
  await setGallery(scope, next, input.by);
}

/**
 * A `work_example` document whose bytes are in the store and are the file that was named, marked
 * stored when the store is the durable one: what the hero image and Ben's Feed posts take.
 */
export async function uploadedWorkExample(
  scope: BusinessScope,
  documentId: string,
  by: Actor,
  store: ObjectStore,
): Promise<{ documentId: string; media: WorkExample['media'] }> {
  const { document, type } = await uploadedExample(scope, documentId, by, store);
  return { documentId: document.id, media: type.media };
}

async function uploadedExample(
  scope: BusinessScope,
  documentId: string,
  by: Actor,
  store: ObjectStore,
): Promise<{ document: { id: string }; type: { media: WorkExample['media']; maxBytes: number } }> {
  if (!isUuid(documentId)) throw new WorkGalleryError('not_found');
  const [document] = await scope.tx
    .select({
      id: documents.id,
      kind: documents.kind,
      storageKey: documents.storageKey,
      contentHash: documents.contentHash,
      durability: documents.durability,
      erasedAt: documents.erasedAt,
    })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)));
  if (!document || document.kind !== 'work_example' || document.erasedAt)
    throw new WorkGalleryError('not_found');
  const head = await store.head(document.storageKey);
  const type =
    head && Object.hasOwn(WORK_EXAMPLE_TYPES, head.contentType)
      ? WORK_EXAMPLE_TYPES[head.contentType]
      : undefined;
  if (!head || !type || head.byteLength > type.maxBytes) throw new WorkGalleryError('not_uploaded');
  if (!(await documentUploaded({ durability: 'local_only', get: store.get.bind(store) }, document)))
    throw new WorkGalleryError('not_uploaded');
  if (store.durability === 'stored' && document.durability !== 'stored') {
    await scope.tx
      .update(documents)
      .set({ durability: 'stored' })
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, document.id)));
    await appendEvent(scope, {
      type: 'document.stored',
      actor: by,
      subjectId: document.id,
      payload: { durability: 'stored' },
      idempotencyKey: `document.stored:${document.id}`,
    });
  }
  // A photo gets its web-sized copies now, once, and a video its poster; a file the encoder cannot
  // read, none.
  await ensureImageVariants(scope, { ...document, partyId: null }, store, by);
  return { document, type };
}

/**
 * Set the quote page's hero image to an uploaded photo (never a video), or clear it with null. The
 * photo is decoration behind the greeting; it is not added to the gallery.
 */
export async function setHeroImage(
  scope: BusinessScope,
  input: { documentId: string | null; by: Actor },
  store: ObjectStore,
): Promise<void> {
  if (input.documentId === null) {
    await setQuotingSetting(scope, 'quoting.hero_image', false, input.by);
    return;
  }
  const { document, type } = await uploadedExample(scope, input.documentId, input.by, store);
  if (type.media !== 'photo') throw new WorkGalleryError('invalid');
  await setQuotingSetting(scope, 'quoting.hero_image', { documentId: document.id }, input.by);
}

/** The hero image's stored file, or null while none is set or its file was erased. */
export async function heroImageFile(
  scope: BusinessScope,
): Promise<{ id: string; storageKey: string; durability: string; variants: ImageVariants } | null> {
  const documentId = await loadHeroImage(scope);
  if (!documentId) return null;
  const [row] = await scope.tx
    .select({
      id: documents.id,
      kind: documents.kind,
      storageKey: documents.storageKey,
      durability: documents.durability,
      imageVariants: documents.imageVariants,
      erasedAt: documents.erasedAt,
    })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)));
  return row && row.kind === 'work_example' && !row.erasedAt
    ? {
        id: row.id,
        storageKey: row.storageKey,
        durability: row.durability,
        variants: recordedVariants(row.imageVariants),
      }
    : null;
}

/** Whether the business has a hero image to show. */
export const hasHeroImage = async (scope: BusinessScope): Promise<boolean> =>
  (await heroImageFile(scope)) !== null;

/**
 * The hero photo cropped to a link preview's size (width by height) as a JPEG, or null while none is
 * set, its bytes are missing or the encoder cannot read them: the preview is then drawn without it.
 * It reads the largest web-sized copy, else the original.
 */
export async function heroPreviewPhoto(
  scope: BusinessScope,
  store: ObjectStore,
  size: { width: number; height: number },
): Promise<Uint8Array | null> {
  const file = await heroImageFile(scope);
  if (!file) return null;
  const copy = HERO_IMAGE_VARIANTS.map((name) => file.variants.find((v) => v.name === name)).find(Boolean);
  const stored = await store.get(copy ? imageVariantStorageKey(file.storageKey, copy.name) : file.storageKey);
  if (!stored) return null;
  try {
    const data = await sharp(stored.bytes, { limitInputPixels: 80_000_000, failOn: 'error' })
      .rotate()
      .resize({ width: size.width, height: size.height, fit: 'cover' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } catch {
    return null;
  }
}

/** A short-lived read of the hero image, or null while none is set. */
export async function heroImageRead(scope: BusinessScope, store: ObjectStore): Promise<string | null> {
  const file = await heroImageFile(scope);
  return file ? signDocumentRead(store, file) : null;
}

/**
 * The gallery as it should now stand: every example named must already be in it (a new one comes in
 * only by upload), and one left out is removed. Its file stays in the store as the record.
 */
export async function arrangeWorkGallery(
  scope: BusinessScope,
  input: {
    items: ReadonlyArray<{ documentId: string; caption: string; real?: boolean | undefined }>;
    by: Actor;
  },
): Promise<void> {
  const { items } = await loadWorkGallery(scope);
  const held = new Map(items.map((item) => [item.documentId, item]));
  const ids = input.items.map((item) => item.documentId);
  if (new Set(ids).size !== ids.length || ids.some((id) => !held.has(id)))
    throw new WorkGalleryError('invalid');
  await setGallery(
    scope,
    // `real` is said again on every arrangement: left out, the item is an example.
    input.items.map((item) => {
      const { documentId, media } = held.get(item.documentId)!;
      return { documentId, media, caption: item.caption.trim(), ...(item.real ? { real: true } : {}) };
    }),
    input.by,
  );
}

async function setGallery(scope: BusinessScope, items: WorkExample[], by: Actor): Promise<void> {
  await setQuotingSetting(scope, 'quoting.work_gallery', { items }, by);
}

/** Set the business's Google rating and reviews as copied from Google, or clear them with null. */
export async function setBusinessReviews(
  scope: BusinessScope,
  reviews: BusinessReviews | null,
  by: Actor,
): Promise<void> {
  await setQuotingSetting(scope, 'quoting.reviews', reviews ?? false, by);
}

/**
 * The gallery's examples whose files can be read, in order, each with its stored file. An example
 * whose file was erased, or is not yet in a durable store, is left out.
 */
export async function workGalleryFiles(
  scope: BusinessScope,
): Promise<Array<WorkExample & { storageKey: string; durability: string; variants: ImageVariants }>> {
  const { items } = await loadWorkGallery(scope);
  if (!items.length) return [];
  const rows = await scope.tx
    .select({
      id: documents.id,
      kind: documents.kind,
      storageKey: documents.storageKey,
      durability: documents.durability,
      imageVariants: documents.imageVariants,
      erasedAt: documents.erasedAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        inArray(
          documents.id,
          items.map((item) => item.documentId),
        ),
      ),
    );
  const files = new Map(
    rows.filter((row) => row.kind === 'work_example' && !row.erasedAt).map((row) => [row.id, row]),
  );
  return items.flatMap((item) => {
    const file = files.get(item.documentId);
    return file
      ? [
          {
            ...item,
            storageKey: file.storageKey,
            durability: file.durability,
            variants: recordedVariants(file.imageVariants),
          },
        ]
      : [];
  });
}

/** A short-lived read of one gallery example's file, or null when it is not in the gallery. */
export async function workExampleRead(
  scope: BusinessScope,
  documentId: string,
  store: ObjectStore,
): Promise<string | null> {
  if (!isUuid(documentId)) return null;
  const file = (await workGalleryFiles(scope)).find((item) => item.documentId === documentId);
  return file ? signDocumentRead(store, file) : null;
}

/** A short-lived read of a gallery video's muted preview clip, or null when it has none. */
export async function workPreviewRead(
  scope: BusinessScope,
  documentId: string,
  store: ObjectStore,
): Promise<string | null> {
  if (!isUuid(documentId)) return null;
  const file = (await workGalleryFiles(scope)).find((item) => item.documentId === documentId);
  if (!file?.variants.some((variant) => variant.name === VIDEO_CLIP_VARIANT)) return null;
  return signDocumentRead(store, {
    storageKey: imageVariantStorageKey(file.storageKey, VIDEO_CLIP_VARIANT),
    durability: file.durability,
  });
}

/**
 * What the desk shows of the quote page's showcase: the reviews, each example and team member with a
 * read URL, and the videos.
 */
export async function quoteShowcase(
  scope: BusinessScope,
  store: ObjectStore | undefined,
): Promise<QuoteShowcaseView> {
  const reviews = await loadBusinessReviews(scope);
  const hero = await heroImageFile(scope);
  const files = await workGalleryFiles(scope);
  const gallery = await Promise.all(
    files.map(async ({ storageKey, durability, variants: _variants, ...item }) => ({
      ...item,
      url: store ? await signDocumentRead(store, { storageKey, durability }) : null,
    })),
  );
  const team = await Promise.all(
    (await teamFiles(scope)).map(async ({ storageKey, durability, variants: _variants, ...member }) => ({
      ...member,
      url: store ? await signDocumentRead(store, { storageKey, durability }) : null,
    })),
  );
  return {
    hero: hero ? { documentId: hero.id, url: store ? await signDocumentRead(store, hero) : null } : null,
    reviews,
    gallery,
    team,
    videos: (await loadQuoteVideos(scope)).items,
  };
}
