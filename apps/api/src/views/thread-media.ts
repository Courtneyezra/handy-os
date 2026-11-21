/**
 * The customer's photos and videos in a job thread, as read links. The thread reader keeps words
 * only; a message that was a photo would otherwise reach the handyman as an empty bubble.
 */
import type { HandymanThreadView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { signMediaRead, type ObjectStore } from '@handy-os/orchestration';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { absoluteObjectUrl } from '../object-url';

const { documents, turns } = schema;
const MEDIA_KINDS = ['customer_photo', 'customer_video'] as const;

export async function withThreadMedia(
  scope: BusinessScope,
  thread: HandymanThreadView | null,
  store: ObjectStore | null | undefined,
  requestUrl: string,
): Promise<HandymanThreadView | null> {
  if (!thread || !store || !thread.messages.length) return thread;
  const rows = await scope.tx
    .select({ id: turns.id, media: turns.media })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        inArray(
          turns.id,
          thread.messages.map((message) => message.id),
        ),
      ),
    );
  const idsOf = new Map(
    rows.map((row) => [
      row.id,
      Array.isArray(row.media) ? row.media.filter((item): item is string => typeof item === 'string') : [],
    ]),
  );
  const all = [...new Set([...idsOf.values()].flat())];
  if (!all.length) return thread;
  const files = await scope.tx
    .select({
      id: documents.id,
      kind: documents.kind,
      storageKey: documents.storageKey,
      durability: documents.durability,
      variants: documents.variants,
    })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, thread.jobId),
        inArray(documents.id, all),
        inArray(documents.kind, MEDIA_KINDS),
        isNull(documents.erasedAt),
      ),
    );
  const byId = new Map(files.map((file) => [file.id, file]));
  const messages = [];
  for (const message of thread.messages) {
    const media: { url: string; kind: 'photo' | 'video'; posterUrl?: string }[] = [];
    for (const documentId of idsOf.get(message.id) ?? []) {
      const file = byId.get(documentId);
      const signed = file ? await signMediaRead(store, scope.businessId, file) : null;
      if (file && signed?.url)
        media.push({
          url: absoluteObjectUrl(requestUrl, signed.url),
          kind: file.kind === 'customer_video' ? 'video' : 'photo',
          ...(signed.posterUrl ? { posterUrl: absoluteObjectUrl(requestUrl, signed.posterUrl) } : {}),
        });
    }
    messages.push(media.length ? { ...message, media } : message);
  }
  return { ...thread, messages };
}
