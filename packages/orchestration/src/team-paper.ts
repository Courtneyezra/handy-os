/**
 * A paper a handyman sends back (the team skill, HAO-1113 piece 6): which of his photos the skill may
 * read, what it has read already, and the one writer that takes a renewed insurance certificate onto
 * his profile. What a reading is worth is `judgeReturnedPaper` (@handy-os/contracts); the reading, the
 * reply and the order of the steps are the worker's `team-paper.ts`.
 *
 * Only a photo he sent after the skill asked him for a paper is read, and only while that paper is
 * still not clear: nothing else a handyman sends is looked at.
 */
import { inboundDocumentIds } from '@handy-os/comms';
import {
  paperworkOf,
  paperworkToAsk,
  type PaperworkItem,
  type PaperReading,
  type ReturnedPaperOutcome,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, lockBusinessCapacity, schema, type BusinessScope } from '@handy-os/db';
import { ukDay } from '@handy-os/scheduling';
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { readPaperworkFacts, TEAM_ACTOR, teamMembers } from './team-skill';

const { contractorProfiles, documents, events, parties, partyIdentifiers, turns } = schema;

/** The last ask of the skill for this handyman, or null when it never asked him. */
async function lastAsk(scope: BusinessScope, partyId: string) {
  const [asked] = await scope.tx
    .select({ at: events.occurredAt, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'team.paperwork_asked'),
        eq(events.subjectId, partyId),
        eq(events.actor, TEAM_ACTOR),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return asked ? { at: asked.at, items: (asked.payload as { items: PaperworkItem[] }).items } : null;
}

/** Who sent an inbound turn, and the photo documents on it. */
async function turnFrom(scope: BusinessScope, turnId: string) {
  const [turn] = await scope.tx
    .select({
      at: turns.occurredAt,
      direction: turns.direction,
      body: turns.body,
      media: turns.media,
      partyId: partyIdentifiers.partyId,
    })
    .from(turns)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!turn || turn.direction !== 'inbound') return null;
  const ids = inboundDocumentIds(turn.media);
  const photos = ids.length
    ? await scope.tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(documents.id, ids),
            eq(documents.kind, 'customer_photo'),
            isNull(documents.erasedAt),
          ),
        )
    : [];
  // In the order he sent them.
  const kept = new Set(photos.map((photo) => photo.id));
  return { ...turn, photoIds: ids.filter((id) => kept.has(id)) };
}

/**
 * Queue the reading of a message a handyman sent with photos, when the skill has ever asked him for a
 * paper. Called as the desk sets his message aside (it answers customers only); the job checks the rest.
 */
export async function queueReturnedPaper(scope: BusinessScope, turnId: string, now: Date): Promise<void> {
  const turn = await turnFrom(scope, turnId);
  if (!turn?.photoIds.length || !(await lastAsk(scope, turn.partyId))) return;
  await enqueueJob(
    scope,
    { type: 'team.paper_returned', payload: { turnId }, dedupeKey: `team.paper_returned:${turnId}` },
    now,
  );
}

export interface ReturnedPaper {
  partyId: string;
  /** His name as the business holds it, which the paper must carry. */
  name: string;
  /** What he typed with the photos, read as untrusted context. */
  body: string;
  /** The papers the last ask named that are still not clear: only these are taken. */
  askedFor: PaperworkItem[];
  askedAt: Date;
  /** The photos of this message not read yet, in the order he sent them, as many as the ask still allows. */
  unread: string[];
  /** The insured-until day on his profile now. */
  insuredUntil: string | null;
}

/**
 * The photos of one message a working handyman sent after an ask that the skill may still read, or null
 * when there are none: he is no working handyman, the skill never asked him, the message came before
 * the ask, every paper the ask named is clear now, or this ask's readings are spent.
 */
export async function returnedPaperOf(
  scope: BusinessScope,
  turnId: string,
  limits: { readsPerAsk: number },
  now: Date,
): Promise<ReturnedPaper | null> {
  const turn = await turnFrom(scope, turnId);
  if (!turn?.photoIds.length) return null;
  const { partyId } = turn;
  if (!(await teamMembers(scope)).some((member) => member.partyId === partyId)) return null;
  const ask = await lastAsk(scope, partyId);
  if (!ask || turn.at < ask.at) return null;
  const facts = await readPaperworkFacts(scope, partyId);
  const open = paperworkToAsk(paperworkOf(facts, ukDay(now)));
  const askedFor = ask.items.filter((item) => open.includes(item));
  if (!askedFor.length) return null;
  const read = await scope.tx
    .select({ documentId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'team.paper_read'),
        eq(events.partyId, partyId),
        gte(events.occurredAt, ask.at),
      ),
    );
  const done = new Set(read.map((row) => row.documentId));
  const left = Math.max(0, limits.readsPerAsk - done.size);
  const unread = turn.photoIds.filter((id) => !done.has(id)).slice(0, left);
  if (!unread.length) return null;
  const [party] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return {
    partyId,
    name: party?.name ?? '',
    body: turn.body,
    askedFor,
    askedAt: ask.at,
    unread,
    insuredUntil: facts.insuredUntil,
  };
}

/** Where each unread photo of the message is kept now: the store's key, once the desk's copy made it. */
export async function returnedPhotoKeys(
  scope: BusinessScope,
  documentIds: readonly string[],
): Promise<Map<string, string>> {
  if (!documentIds.length) return new Map();
  const rows = await scope.tx
    .select({ id: documents.id, storageKey: documents.storageKey })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), inArray(documents.id, [...documentIds])));
  return new Map(rows.map((row) => [row.id, row.storageKey]));
}

/**
 * The sides of a Gas Safe card he sent after the ask that wait for the other side, newest first: those
 * read since the ask and since the last card the skill sent on, so a card goes to Ben's check once.
 */
export async function keptGasSides(
  scope: BusinessScope,
  partyId: string,
  since: Date,
): Promise<{ documentId: string; side: 'front' | 'back' }[]> {
  const rows = await scope.tx
    .select({
      documentId: events.subjectId,
      side: sql<'front' | 'back'>`${events.payload}->>'side'`,
      outcome: sql<ReturnedPaperOutcome>`${events.payload}->>'outcome'`,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'team.paper_read'),
        eq(events.partyId, partyId),
        gte(events.occurredAt, since),
        sql`${events.payload}->>'outcome' in ('gas_side_kept', 'gas_sent_for_check')`,
      ),
    )
    .orderBy(desc(events.seq));
  const sent = rows.findIndex((row) => row.outcome === 'gas_sent_for_check');
  return (sent < 0 ? rows : rows.slice(0, sent)).map(({ documentId, side }) => ({ documentId, side }));
}

/** One photo read, on its document, with what code made of it. Called once a photo; a second read is never made. */
export async function recordPaperRead(
  scope: BusinessScope,
  input: {
    documentId: string;
    partyId: string;
    reading: Pick<PaperReading, 'paper' | 'side'> | null;
    outcome: ReturnedPaperOutcome;
  },
  now: Date,
): Promise<void> {
  await appendEvent(scope, {
    type: 'team.paper_read',
    actor: TEAM_ACTOR,
    subjectId: input.documentId,
    partyId: input.partyId,
    payload: {
      partyId: input.partyId,
      paper: input.reading?.paper ?? 'other',
      side: input.reading?.paper === 'gas_safe' ? input.reading.side : null,
      outcome: input.outcome,
    },
    idempotencyKey: `team.paper_read:${input.documentId}`,
    occurredAt: now,
  });
}

/**
 * THE WRITER of a renewed insurance day: the day a certificate he sent back shows, once code judged it
 * his and later than the one on file. It holds the capacity lock, because who is insured is who may
 * be offered work, and takes nothing when the day on file has since become as late (Ben vetting him
 * by hand meanwhile wins). True when it wrote.
 */
export async function takeRenewedInsurance(
  scope: BusinessScope,
  input: { partyId: string; insuredUntil: string; documentId: string },
  now: Date,
): Promise<boolean> {
  await lockBusinessCapacity(scope);
  const [profile] = await scope.tx
    .select({ id: contractorProfiles.id, insuredUntil: contractorProfiles.insuredUntil })
    .from(contractorProfiles)
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, input.partyId)),
    )
    .for('update');
  if (!profile || (profile.insuredUntil && profile.insuredUntil >= input.insuredUntil)) return false;
  await scope.tx
    .update(contractorProfiles)
    .set({ insuredUntil: input.insuredUntil, updatedBy: TEAM_ACTOR, updatedAt: now })
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.id, profile.id)));
  await appendEvent(scope, {
    type: 'team.insurance_taken',
    actor: TEAM_ACTOR,
    subjectId: profile.id,
    partyId: input.partyId,
    payload: { partyId: input.partyId, insuredUntil: input.insuredUntil, documentId: input.documentId },
    idempotencyKey: `team.insurance_taken:${input.documentId}`,
    occurredAt: now,
  });
  return true;
}
