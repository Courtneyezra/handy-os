/**
 * RETENTION: the scheduled removal of records that have outlived their period (retention-policy.ts).
 *
 * One pass, for one business: find what has aged out, delete its stored files, then redact its rows
 * in place with an event each (`reason: 'retention'`). The rows the events point at lose their
 * personal content; the event record is untouched. A pass takes at most `limit` records of each sort,
 * so a backlog is worked off over several passes rather than in one long transaction, and running a
 * pass twice changes nothing the first one did.
 *
 *   call_recording   a `call_recording` document's file, from when it was recorded
 *   transcript       the words on a call's turn (a `voice_note_transcript` document's file too,
 *                    where an older call recorded one),
 *                    and the call text and amendments copied into a case file (open or closed)
 *   customer_media   a customer's `customer_photo` and `customer_video` files
 *   conversation     the words of a `conversation` turn, a kept message that never became one
 *                    (counted with the turns), and the desk's record of a closed file, from its
 *                    last change
 *   transient        anything recorded as `transient`
 *
 * It changes turns, kept messages, documents and case files and no other table. A document of a kind erasure keeps
 * for a legal obligation (`KEPT_DOCUMENT_KINDS`: invoices, quotes, certificates, receipts, price
 * photos) is never swept, even one recorded as `transient`; nor is a turn recorded as a job or
 * financial record, or the handyman's own photos of the work.
 *
 * Nothing runs while the policy is switched off (`compliance.retention_enabled`), which is the
 * default. Proved by the V1 journey `retention-ages-out-recordings-and-media` and retention.test.ts.
 */
import { appendEvent } from '@handy-os/db';
import {
  copyNamesOfKind,
  imageVariantStorageKey,
  systemActor,
  type Actor,
  type DocumentKind,
} from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { and, asc, eq, inArray, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { KEPT_DOCUMENT_KINDS, type FileEraser } from './erasure';
import {
  markDocumentErased,
  redactCaseFile,
  redactInboundReceipt,
  redactEmailLog,
  redactTurn,
  type Redaction,
} from './redact';
import {
  loadRetentionPolicy,
  retentionCutoff,
  type RetentionKind,
  type RetentionPolicy,
} from './retention-policy';

const { caseFiles, documents, emailLog, exceptions, googleReviews, growthDrafts, inboundReceipts, turns } =
  schema;

export const RETENTION_ACTOR: Actor = systemActor('retention');

const DOCUMENT_KINDS_BY_RETENTION: ReadonlyArray<[RetentionKind, readonly DocumentKind[]]> = [
  ['call_recording', ['call_recording']],
  ['transcript', ['voice_note_transcript']],
  ['customer_media', ['customer_photo', 'customer_video']],
  ['conversation', ['email_attachment']],
  ['visit_video', ['visit_video']],
];

export interface RetentionReport {
  /** False when the policy is switched off: nothing but the kept Google reviews, which have their own period, was looked at. */
  ran: boolean;
  documents: number;
  turns: number;
  caseFiles: number;
}

interface Due {
  documents: Array<{ id: string; storageKey: string }>;
  turns: string[];
  /** Kept messages that never became turns, past the conversation period. */
  receipts: string[];
  /** Kept staff emails past the conversation period. */
  emails: string[];
  caseFiles: string[];
}

/**
 * One retention pass for one business at `now`. `policy` replaces the stored one (a test, or a run
 * an operator starts by hand); without it the business's settings decide, and an unswitched policy
 * runs nothing.
 */
export async function sweepRetention(
  db: Database,
  context: BusinessContext,
  deps: { files: FileEraser; now: Date; policy?: RetentionPolicy; limit?: number },
): Promise<RetentionReport> {
  const limit = deps.limit ?? 500;
  const found = await withBusiness(db, context, async (scope) => {
    const policy = deps.policy ?? (await loadRetentionPolicy(scope));
    const reviewCutoff = retentionCutoff(policy, 'google_review', deps.now);
    return {
      reviewCutoff,
      all: policy.enabled
        ? {
            ...(await due(scope, policy, deps.now, limit)),
            transcriptCutoff: retentionCutoff(policy, 'transcript', deps.now),
          }
        : null,
    };
  });
  // A reviewer's name and words are deleted on their own 90 days even while the wider policy is switched off:
  // that switch gates every other kind, and a review's period was agreed on its own.
  if (!found.all) {
    await withBusiness(db, context, (scope) =>
      redactGoogleReviews(scope, found.reviewCutoff, deps.now, limit),
    );
    return { ran: false, documents: 0, turns: 0, caseFiles: 0 };
  }
  const all = found.all;

  const transcriptCount = await withBusiness(db, context, async (scope) => {
    const cutoff = all.transcriptCutoff.toISOString();
    const records = await scope.tx
      .select()
      .from(caseFiles)
      .where(
        and(
          eq(caseFiles.businessId, scope.businessId),
          isNull(caseFiles.redactedAt),
          all.caseFiles.length ? notInArray(caseFiles.id, all.caseFiles) : undefined,
          sql`exists (
        select 1 from jsonb_array_elements(coalesce(${caseFiles.record}->'turns', '[]'::jsonb)) as t
        where t->>'channel' = 'call' and (t->>'at')::timestamptz < ${cutoff}::timestamptz
        and (
          coalesce(t->>'body', '') <> '' or coalesce(t->>'text', '') <> '' or coalesce(t->>'summary', '') <> ''
          or exists (
            select 1 from jsonb_array_elements(coalesce(${caseFiles.record}->'context'->'picture'->'evidence', '[]'::jsonb)) as e
            where e->>'turnId' = t->>'id' and coalesce(e->>'quote', '') <> ''
          )
          or exists (
            select 1 from jsonb_array_elements(coalesce(${caseFiles.record}->'amendments', '[]'::jsonb)) as a
            where a->>'turnId' = t->>'id' and (
              coalesce(a->>'body', '') <> '' or coalesce(a->>'text', '') <> '' or coalesce(a->>'summary', '') <> ''
            )
          )
        )
      )`,
        ),
      )
      .orderBy(asc(caseFiles.id))
      .limit(Math.max(0, limit - all.caseFiles.length))
      .for('update', { skipLocked: true });
    let count = 0;
    for (const file of records) {
      const data = structuredClone(file.record);
      const expired = new Set<string>();
      if (Array.isArray(data.turns))
        for (const turn of data.turns) {
          if (
            turn &&
            typeof turn === 'object' &&
            turn.channel === 'call' &&
            new Date(turn.at) < all.transcriptCutoff
          )
            expired.add(turn.id);
        }
      let changed = false;
      for (const key of ['turns', 'amendments']) {
        if (!Array.isArray(data[key])) continue;
        data[key] = data[key].map((item: Record<string, unknown>) => {
          if (!expired.has(String(key === 'turns' ? item.id : item.turnId))) return item;
          const next = { ...item };
          for (const field of ['body', 'text', 'summary'])
            if (typeof next[field] === 'string' && next[field] !== '') {
              next[field] = '';
              changed = true;
            }
          return next;
        });
      }
      const context = data.context as
        | {
            picture?: {
              evidence?: { turnId: string | null; quote: string | null; sourceFingerprint?: string }[];
            };
          }
        | undefined;
      const evidence = context?.picture?.evidence;
      if (Array.isArray(evidence))
        for (const item of evidence)
          if (item.turnId && expired.has(item.turnId) && item.quote != null) {
            item.quote = null;
            delete item.sourceFingerprint;
            changed = true;
          }
      if (!changed) continue;
      count += 1;
      await scope.tx
        .update(caseFiles)
        .set({ record: data, revision: file.revision + 1 })
        .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.id, file.id)));
      await appendEvent(scope, {
        type: 'casefile.redacted',
        actor: RETENTION_ACTOR,
        subjectId: file.id,
        payload: { reason: 'retention' },
        idempotencyKey: `casefile.transcripts:${file.id}:${file.revision}`,
        occurredAt: deps.now,
      });
    }
    return count;
  });
  return withBusiness(db, context, async (scope) => {
    const how: Redaction = { reason: 'retention', actor: RETENTION_ACTOR, now: deps.now };
    let documentCount = 0;
    let turnCount = 0;
    let fileCount = transcriptCount;
    for (const file of all.documents) {
      const [current] = await scope.tx
        .select()
        .from(documents)
        .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, file.id)))
        .for('update');
      if (current && !current.erasedAt) {
        await deps.files.delete(current.storageKey);
        // A file's web-sized copies go with it; an absent one is not an error.
        for (const name of copyNamesOfKind(current.kind))
          await deps.files.delete(imageVariantStorageKey(current.storageKey, name));
        if (current.kind === 'customer_photo' || current.kind === 'customer_video')
          await deps.files.delete(`${scope.businessId}/customer-media/${current.id}`);
        if (await markDocumentErased(scope, file.id, how)) documentCount += 1;
      }
    }
    for (const id of all.turns) if (await redactTurn(scope, id, how)) turnCount += 1;
    for (const id of all.receipts) if (await redactInboundReceipt(scope, id, how)) turnCount += 1;
    for (const id of all.emails) if (await redactEmailLog(scope, id, how)) turnCount += 1;
    for (const id of all.caseFiles) if (await redactCaseFile(scope, id, how)) fileCount += 1;
    await redactGoogleReviews(scope, found.reviewCutoff, how.now, limit);
    return { ran: true, documents: documentCount, turns: turnCount, caseFiles: fileCount };
  });
}

async function due(scope: BusinessScope, policy: RetentionPolicy, now: Date, limit: number): Promise<Due> {
  const { tx, businessId } = scope;
  const cutoff = (kind: RetentionKind) => retentionCutoff(policy, kind, now);

  const files: Due['documents'] = [];
  const documentsWhere = (...conditions: Parameters<typeof and>) =>
    tx
      .select({ id: documents.id, storageKey: documents.storageKey })
      .from(documents)
      .where(
        and(
          eq(documents.businessId, businessId),
          isNull(documents.erasedAt),
          // The papers of the job and the money are never swept, whatever class one was recorded under.
          notInArray(documents.kind, [...KEPT_DOCUMENT_KINDS]),
          ...conditions,
        ),
      )
      .orderBy(asc(documents.createdAt))
      .limit(limit);
  for (const [kind, kinds] of DOCUMENT_KINDS_BY_RETENTION)
    files.push(
      ...(await documentsWhere(inArray(documents.kind, [...kinds]), lt(documents.createdAt, cutoff(kind)))),
    );
  files.push(
    ...(await documentsWhere(
      eq(documents.retentionClass, 'transient'),
      lt(documents.createdAt, cutoff('transient')),
    )),
  );

  const turnsWhere = (...conditions: Parameters<typeof and>) =>
    tx
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.businessId, businessId), isNull(turns.redactedAt), ...conditions))
      .orderBy(asc(turns.occurredAt))
      .limit(limit);
  const turnIds = [
    ...(await turnsWhere(
      eq(turns.channel, 'call'),
      ne(turns.body, ''),
      lt(turns.occurredAt, cutoff('transcript')),
    )),
    ...(await turnsWhere(
      eq(turns.retentionClass, 'conversation'),
      ne(turns.channel, 'call'),
      lt(turns.occurredAt, cutoff('conversation')),
    )),
    ...(await turnsWhere(eq(turns.retentionClass, 'transient'), lt(turns.occurredAt, cutoff('transient')))),
  ].map((row) => row.id);

  const receiptIds = await tx
    .select({ id: inboundReceipts.id })
    .from(inboundReceipts)
    .where(
      and(
        eq(inboundReceipts.businessId, businessId),
        isNull(inboundReceipts.redactedAt),
        lt(inboundReceipts.receivedAt, cutoff('conversation')),
      ),
    )
    .orderBy(asc(inboundReceipts.receivedAt))
    .limit(limit);

  const emailIds = await tx
    .select({ id: emailLog.id })
    .from(emailLog)
    .where(
      and(
        eq(emailLog.businessId, businessId),
        isNull(emailLog.redactedAt),
        lt(emailLog.receivedAt, cutoff('conversation')),
      ),
    )
    .orderBy(asc(emailLog.receivedAt))
    .limit(limit);

  const fileIds = await tx
    .select({ id: caseFiles.id })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, businessId),
        isNull(caseFiles.redactedAt),
        eq(caseFiles.isOpen, false),
        eq(caseFiles.retentionClass, 'conversation'),
        lt(caseFiles.updatedAt, cutoff('conversation')),
      ),
    )
    .orderBy(asc(caseFiles.updatedAt))
    .limit(limit);

  const unique = new Map(files.map((file) => [file.id, file]));
  return {
    documents: [...unique.values()],
    turns: [...new Set(turnIds)],
    receipts: receiptIds.map((row) => row.id),
    emails: emailIds.map((row) => row.id),
    caseFiles: fileIds.map((row) => row.id),
  };
}

/**
 * A Google reviewer's name and words, our drafted reply and the reply's words on its growth draft are deleted
 * once the review has been closed (its reply posted or declined, or answered elsewhere) for its period. The
 * row stays as ids and state, and its event carries no words.
 */
async function redactGoogleReviews(
  scope: BusinessScope,
  cutoff: Date,
  now: Date,
  limit: number,
): Promise<number> {
  const due = await scope.tx
    .select({
      id: googleReviews.id,
      growthDraftId: googleReviews.growthDraftId,
      state: googleReviews.state,
      declinedAt: exceptions.resolvedAt,
    })
    .from(googleReviews)
    .leftJoin(
      exceptions,
      and(
        eq(exceptions.businessId, googleReviews.businessId),
        eq(exceptions.googleReviewId, googleReviews.id),
        ne(exceptions.resolution, 'approved'),
      ),
    )
    .where(
      and(
        eq(googleReviews.businessId, scope.businessId),
        isNull(googleReviews.redactedAt),
        // A seat's decline starts the ninety days itself: no later Google read has to find the card closed.
        or(
          lt(googleReviews.closedAt, cutoff),
          and(eq(googleReviews.state, 'with_seat'), lt(exceptions.resolvedAt, cutoff)),
        ),
      ),
    )
    .orderBy(asc(googleReviews.closedAt))
    .limit(limit)
    .for('update', { skipLocked: true, of: googleReviews });
  for (const review of due) {
    await scope.tx
      .update(googleReviews)
      .set({
        reviewerName: null,
        words: null,
        reply: null,
        redactedAt: now,
        ...(review.state === 'with_seat' ? { state: 'declined', closedAt: review.declinedAt } : {}),
      })
      .where(and(eq(googleReviews.businessId, scope.businessId), eq(googleReviews.id, review.id)));
    // The reply greets the reviewer by name, on the draft and on the copy the founder's edit kept.
    if (review.growthDraftId)
      await scope.tx
        .update(growthDrafts)
        .set({
          fields: sql`${growthDrafts.fields} || '{"reply":"-"}'::jsonb`,
          originalFields: sql`case when ${growthDrafts.originalFields} is null then null else ${growthDrafts.originalFields} || '{"reply":"-"}'::jsonb end`,
        })
        .where(and(eq(growthDrafts.businessId, scope.businessId), eq(growthDrafts.id, review.growthDraftId)));
    if (review.growthDraftId)
      await appendEvent(scope, {
        type: 'growth_draft.redacted',
        actor: RETENTION_ACTOR,
        subjectId: review.growthDraftId,
        payload: { reason: 'retention' },
        idempotencyKey: `growth_draft.redacted:${review.growthDraftId}`,
        occurredAt: now,
      });
    await appendEvent(scope, {
      type: 'google_review.redacted',
      actor: RETENTION_ACTOR,
      subjectId: review.id,
      payload: { reason: 'retention' },
      idempotencyKey: `google_review.redacted:${review.id}`,
      occurredAt: now,
    });
  }
  return due.length;
}
