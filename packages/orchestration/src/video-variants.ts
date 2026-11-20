/**
 * A stored video's variants: a still image shown at once, and a smaller copy for phones that plays
 * before it has all arrived. The original is kept and is what every variant is made from.
 *
 * The worker makes them, one queued job per video (`media.prepare_video`), queued in the transaction
 * that stores the video. The document row records what was made (`documents.variants`); where each
 * is in the store follows from the document (`documentVariantKey`), so erasure and retention remove
 * them with the original. A reader gets the smaller copy once it exists and the original until then.
 *
 * Making them needs a decoder, which is not this package's: the worker passes one in (`VideoPreparer`).
 */
import {
  documentVariantKey,
  systemActor,
  videoPrepDedupeKey,
  type DocumentVariants,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import type { ObjectStore } from '@handy-os/money';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { signDocumentRead } from './storage';

const { documents, feedPosts } = schema;
const BY = systemActor('video-variants');

interface MadeFile {
  bytes: Uint8Array;
  width: number;
  height: number;
}

/** What a decoder made of one video: a JPEG still, and an MP4 that starts before it has all arrived. */
export interface PreparedVideo {
  poster: MadeFile;
  playback: MadeFile;
}

/** Makes a video's variants, or says the file cannot be decoded. Anything else it throws is retried. */
export type VideoPreparer = (video: {
  bytes: Uint8Array;
  contentType: string;
}) => Promise<PreparedVideo | 'unreadable'>;

export type VideoPrepOutcome = 'prepared' | 'unreadable' | 'skipped';

/** Queue the one job that makes this video's variants. Call it in the transaction that stores the video. */
export async function queueVideoPrep(scope: BusinessScope, documentId: string, now?: Date): Promise<void> {
  await enqueueJob(
    scope,
    { type: 'media.prepare_video', payload: { documentId }, dedupeKey: videoPrepDedupeKey(documentId) },
    now,
  );
}

const made = (variants: DocumentVariants): boolean => Object.keys(variants).length > 0;

/**
 * Make and record a video's variants. Safe to run twice: a document that already has them, is
 * erased, is not in the store or is not a video is left alone. The store is read and written between
 * two transactions, so no transaction waits on a decode; the second locks the row, so a document
 * erased meanwhile keeps no variant.
 */
export async function prepareVideoVariants(
  db: Database,
  context: BusinessContext,
  documentId: string,
  deps: { store: ObjectStore; prepare: VideoPreparer },
): Promise<VideoPrepOutcome> {
  const row = await withBusiness(db, context, async (scope) => {
    const [found] = await scope.tx
      .select({
        storageKey: documents.storageKey,
        variants: documents.variants,
        erasedAt: documents.erasedAt,
        jobId: documents.jobId,
      })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)));
    return found;
  });
  if (!row || row.erasedAt || made(row.variants)) return 'skipped';
  const head = await deps.store.head(row.storageKey);
  if (!head || !head.contentType.startsWith('video/')) return 'skipped';
  const original = await deps.store.get(row.storageKey);
  if (!original) return 'skipped';

  const result = await deps.prepare(original);
  const keys = {
    poster: documentVariantKey(context.businessId, documentId, 'poster'),
    playback: documentVariantKey(context.businessId, documentId, 'playback'),
  };
  if (result !== 'unreadable') {
    await deps.store.put(keys.poster, result.poster.bytes, 'image/jpeg');
    await deps.store.put(keys.playback, result.playback.bytes, 'video/mp4');
  }
  const variants: DocumentVariants =
    result === 'unreadable'
      ? { unreadable: true }
      : {
          poster: {
            contentType: 'image/jpeg',
            byteLength: result.poster.bytes.byteLength,
            width: result.poster.width,
            height: result.poster.height,
          },
          playback: {
            contentType: 'video/mp4',
            byteLength: result.playback.bytes.byteLength,
            width: result.playback.width,
            height: result.playback.height,
          },
        };
  const recorded = await withBusiness(db, context, async (scope) => {
    const [current] = await scope.tx
      .select({ erasedAt: documents.erasedAt, variants: documents.variants })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)))
      .for('update');
    if (!current || current.erasedAt) return false;
    if (made(current.variants)) return true;
    await scope.tx
      .update(documents)
      .set({ variants })
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)));
    await appendEvent(scope, {
      type: 'document.variants_prepared',
      actor: BY,
      subjectId: documentId,
      payload: { variants: result === 'unreadable' ? [] : ['poster', 'playback'] },
      idempotencyKey: `document.variants_prepared:${documentId}`,
      ...(row.jobId ? { jobId: row.jobId } : {}),
    });
    return true;
  });
  if (!recorded && result !== 'unreadable') {
    // Erased while it was being made: nothing of it stays.
    await deps.store.delete(keys.poster);
    await deps.store.delete(keys.playback);
    return 'skipped';
  }
  return result === 'unreadable' ? 'unreadable' : 'prepared';
}

/**
 * Queue a `media.prepare_video` for every video with no variants yet: the customer's videos, and
 * the videos in the Feed's posts (a work example or a past job's file does not say it is a video by
 * its kind). Answers how many it found. Running it again queues nothing twice.
 */
export async function queueVideoBackfill(scope: BusinessScope, now?: Date): Promise<number> {
  const posts = await scope.tx
    .select({ media: feedPosts.media })
    .from(feedPosts)
    .where(eq(feedPosts.businessId, scope.businessId));
  const inFeed = [
    ...new Set(
      posts.flatMap((post) => post.media.filter((m) => m.media === 'video').map((m) => m.documentId)),
    ),
  ];
  const waiting = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        isNull(documents.erasedAt),
        sql`${documents.variants} = '{}'::jsonb`,
        inFeed.length
          ? or(eq(documents.kind, 'customer_video'), inArray(documents.id, inFeed))
          : eq(documents.kind, 'customer_video'),
      ),
    );
  for (const { id } of waiting) await queueVideoPrep(scope, id, now);
  return waiting.length;
}

/**
 * Read links for a photo or a video as a phone should fetch it: a video's smaller copy once that
 * exists, the original until then, and its still image once made. Null while the original's upload
 * to the durable store is pending.
 */
export async function signMediaRead(
  store: ObjectStore,
  businessId: string,
  document: { id: string; storageKey: string; durability: string; variants: DocumentVariants },
): Promise<{ url: string | null; posterUrl?: string }> {
  const original = await signDocumentRead(store, document);
  if (!original) return { url: null };
  const { poster, playback } = document.variants;
  const smaller = playback
    ? await store.signRead(documentVariantKey(businessId, document.id, 'playback'))
    : null;
  const still = poster ? await store.signRead(documentVariantKey(businessId, document.id, 'poster')) : null;
  return { url: smaller ?? original, ...(still ? { posterUrl: still } : {}) };
}
