/**
 * What the landlord's chat tools read and check (@handy-os/agents `LandlordChangePorts`), and how the
 * photos and PDFs a landlord sends are found and read. Nothing here changes a record.
 */
import type { DescribeCall, DescribeResult, LandlordChangePorts } from '@handy-os/agents';
import { inboundDocumentIds, inboundPdfs, validCustomerMedia, type CustomerMediaDeps } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import type { CaseFile, ChatPaperSource } from '@handy-os/desk';
import { knownLandlordOf } from '@handy-os/identity';
import { draftLandlordChange, landlordVisitDays, type ChatFiles } from '@handy-os/orchestration';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';

const { caseFiles, documents, turns } = schema;

/** How far back "the paper I sent" reaches. */
const PAPER_SENT_WITHIN_MS = 2 * 86_400_000;

/** The files of the conversation's messages: a photo as the desk copied it, a PDF from the provider. */
export function chatFiles(media: CustomerMediaDeps): ChatFiles {
  return {
    store: media.store,
    async read(scope, source) {
      if ('ref' in source) {
        const file = await media.provider.read(source.ref).catch(() => null);
        return file && validCustomerMedia('pdf', file) ? file : null;
      }
      const [document] = await scope.tx
        .select({ storageKey: documents.storageKey })
        .from(documents)
        .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, source.documentId)));
      // A photo the copy failed for still points at the provider: it was never checked.
      if (!document || document.storageKey.startsWith('provider/')) return null;
      return media.store.get(document.storageKey);
    },
  };
}

/** The photos and PDFs they sent lately, newest first. */
async function sentFiles(scope: BusinessScope, conversationId: string, now: Date) {
  const rows = await scope.tx
    .select({ media: turns.media })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        eq(turns.direction, 'inbound'),
        gte(turns.occurredAt, new Date(now.getTime() - PAPER_SENT_WITHIN_MS)),
      ),
    )
    .orderBy(desc(turns.occurredAt));
  const ids = rows.flatMap((row) => inboundDocumentIds(row.media));
  const photos = new Set(
    ids.length
      ? (
          await scope.tx
            .select({ id: documents.id })
            .from(documents)
            .where(
              and(
                eq(documents.businessId, scope.businessId),
                inArray(documents.id, ids),
                eq(documents.kind, 'customer_photo'),
              ),
            )
        ).map((row) => row.id)
      : [],
  );
  return rows.flatMap((row): ChatPaperSource[] =>
    [
      ...inboundDocumentIds(row.media)
        .filter((id) => photos.has(id))
        .map((documentId) => ({ documentId })),
      ...inboundPdfs(row.media).map((ref) => ({ ref })),
    ].reverse(),
  );
}

/**
 * On a landlord's own conversation a PDF is a paper the desk can read, so it is shown on the thread
 * and not answered as a file that cannot be opened. True when a turn changed.
 */
export async function markLandlordPdfs(
  scope: BusinessScope,
  file: CaseFile,
  turnIds: readonly string[],
): Promise<boolean> {
  if (!file.landlordAccount) return false;
  const rows = await scope.tx
    .select({ id: turns.id, media: turns.media })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, [...turnIds])));
  let changed = false;
  for (const row of rows) {
    let left = inboundPdfs(row.media).length;
    const turn = file.turns.find((t) => t.id === row.id);
    if (!left || !turn?.unopened?.includes('document')) continue;
    turn.unopened = turn.unopened.filter((kind) => kind !== 'document' || left-- <= 0);
    turn.body = [turn.body, PDF_SENT].filter(Boolean).join('\n');
    changed = true;
  }
  return changed;
}

const PDF_SENT = '(sent a PDF)';

export interface LandlordChatDeps {
  /** Absent, no file can be read or filed. */
  media?: CustomerMediaDeps;
  describe?: (call: DescribeCall) => Promise<DescribeResult>;
}

/** The ports of one conversation, for the person it was opened for. */
export function landlordChangePorts(
  db: Database,
  context: BusinessContext,
  caseFileId: string,
  now: () => Date,
  deps: LandlordChatDeps,
): LandlordChangePorts {
  const asLandlord = <T>(
    run: (scope: BusinessScope, who: { landlordId: string; conversationId: string }) => Promise<T>,
  ) =>
    withBusiness(db, context, async (scope) => {
      const [owner] = await scope.tx
        .select({ partyId: caseFiles.partyId, conversationId: caseFiles.conversationId })
        .from(caseFiles)
        .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.id, caseFileId)));
      const landlord = owner && (await knownLandlordOf(scope, owner.partyId));
      if (!landlord) throw new Error('the conversation is not a landlord’s');
      return run(scope, { landlordId: landlord.landlordId, conversationId: owner.conversationId });
    });
  return {
    visitDays: (propertyId) =>
      asLandlord((scope, { landlordId }) => landlordVisitDays(scope, { landlordId, propertyId }, now())),
    draft: (change) =>
      asLandlord((scope, { landlordId }) => draftLandlordChange(scope, { landlordId, change }, now())),
    paper: (back) =>
      asLandlord(
        async (scope, { conversationId }) => (await sentFiles(scope, conversationId, now()))[back] ?? null,
      ),
    async readPaper(source) {
      const { media, describe } = deps;
      if (!media || !describe) return { refused: 'files cannot be read here' };
      const file = await asLandlord((scope) => chatFiles(media).read(scope, source));
      if (!file) return { refused: 'the file did not arrive as a photo or PDF' };
      const name = 'ref' in source ? source.ref : source.documentId;
      const read = await describe({
        path: name,
        mediaId: name,
        kind: 'image',
        mimeType: file.contentType,
        object: file,
        customerContext: null,
        purpose: 'paper',
      });
      return read.ok ? { reading: read.description } : { refused: 'the words on it could not be made out' };
    },
  };
}
