/**
 * The outreach prep skill's record (HAO-1113 piece 7): who the prospects are and how far each has got.
 * A prospect is an ordinary party with `outreach.*` events; nothing here is stored a second time, so
 * the stage is always read from the record (`readOutreachFacts`) and judged by `nextOutreachStep`
 * (@handy-os/contracts). The sending and the clock are the worker's `outreach.ts`.
 *
 * A past customer is found by code (`findWinBacks`); a partner or a friend a customer asked us to
 * contact is named by a person (`addProspect`) and is outreach's from then on. The one writer of a
 * prospect's start is `startProspect`, so every prospect has its `outreach.prospect_added` event.
 */
import {
  OUTREACH_TIMING,
  type OutreachProspectRequest,
  systemActor,
  type Actor,
  type OutreachCloseReason,
  type OutreachDecision,
  type OutreachFacts,
  type OutreachKind,
  type OutreachProspectAnswer,
  OUTREACH_CALL_READY_REASON,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { asksForCall, raiseException } from '@handy-os/desk';
import { addIdentifier, createParty, findPartyByAddress, parseEmail } from '@handy-os/identity';
import { and, asc, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';

const { events, jobs, landlords, partyIdentifiers, parties, turns, conversations } = schema;

export const OUTREACH_ACTOR = systemActor('outreach');

const DAY_MS = 24 * 60 * 60_000;

/** Begin a prospect's file. The same prospect begun twice is begun once. */
export async function startProspect(
  scope: BusinessScope,
  prospect: { partyId: string; kind: OutreachKind; referredByPartyId?: string; by: Actor; at: Date },
): Promise<void> {
  await appendEvent(scope, {
    type: 'outreach.prospect_added',
    actor: prospect.by,
    subjectId: prospect.partyId,
    partyId: prospect.partyId,
    payload: {
      kind: prospect.kind,
      ...(prospect.referredByPartyId ? { referredByPartyId: prospect.referredByPartyId } : {}),
    },
    idempotencyKey: `outreach.prospect_added:${prospect.partyId}`,
    occurredAt: prospect.at,
  });
}

/**
 * Record a decision no row shows. A withheld or approved message is recorded once per message however
 * often the clock revisits it; a refused add is recorded each time it is tried, told apart by when.
 */
export async function recordOutreachDecision(
  scope: BusinessScope,
  decision: {
    partyId: string;
    decision: OutreachDecision;
    step?: 1 | 2;
    by: Actor;
    at: Date;
  },
): Promise<void> {
  const key =
    decision.decision === 'duplicate_refused'
      ? `outreach.decided:${decision.decision}:${decision.partyId}:${decision.at.toISOString()}`
      : `outreach.decided:${decision.decision}:${decision.partyId}:${decision.step}`;
  const [existing] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)));
  if (existing) return;
  await appendEvent(scope, {
    type: 'outreach.decided',
    actor: decision.by,
    subjectId: decision.partyId,
    partyId: decision.partyId,
    payload: { decision: decision.decision, ...(decision.step ? { step: decision.step } : {}) },
    idempotencyKey: key,
    occurredAt: decision.at,
  });
}

/**
 * A person names a partner or a friend a customer asked us to contact. The prospect becomes a party
 * with the one email address they gave; an address the business already holds is refused, since that
 * person is someone's customer already and not a prospect.
 */
export async function addProspect(
  scope: BusinessScope,
  request: OutreachProspectRequest,
  by: Actor,
  at: Date,
): Promise<OutreachProspectAnswer> {
  const parsed = parseEmail(request.email);
  if (!parsed) return { ok: false, refusal: 'bad_email' };
  if (request.kind === 'referral') {
    if (!request.referredByPartyId) return { ok: false, refusal: 'referrer_needed' };
    const [referrer] = await scope.tx
      .select({ id: parties.id })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, request.referredByPartyId)));
    if (!referrer) return { ok: false, refusal: 'referrer_unknown' };
  }
  const address = { kind: 'email' as const, value: parsed };
  const known = await findPartyByAddress(scope, address);
  if (known) {
    await recordOutreachDecision(scope, { partyId: known.partyId, decision: 'duplicate_refused', by, at });
    return { ok: false, refusal: 'already_known' };
  }
  const partyId = await createParty(scope, { displayName: request.name, createdFrom: 'staff', by });
  await addIdentifier(scope, { partyId, address, source: 'outreach', by });
  await startProspect(scope, {
    partyId,
    kind: request.kind,
    ...(request.referredByPartyId ? { referredByPartyId: request.referredByPartyId } : {}),
    by,
    at,
  });
  return { ok: true, partyId };
}

export interface WinBackCandidate {
  partyId: string;
  firstName: string | null;
}

/**
 * Past customers worth a message: their last job ended between `winBackAfterDays` and
 * `winBackUntilDays` ago, nothing has been opened since, they hold an email address, they are not a
 * landlord or a tenant's repair, and they were never taken up as a prospect. Oldest job end first, so
 * the same customers are not passed over again and again.
 */
export async function findWinBacks(
  scope: BusinessScope,
  now: Date,
  limit: number,
): Promise<WinBackCandidate[]> {
  const after = new Date(now.getTime() - OUTREACH_TIMING.winBackAfterDays * DAY_MS);
  const until = new Date(now.getTime() - OUTREACH_TIMING.winBackUntilDays * DAY_MS);
  const ended = scope.tx
    .select({
      partyId: jobs.customerPartyId,
      endedAt: sql<Date>`max(${events.occurredAt})`.as('ended_at'),
    })
    .from(events)
    .innerJoin(jobs, and(eq(jobs.businessId, events.businessId), eq(jobs.id, events.jobId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.stage_changed'),
        sql`${events.payload}->>'to' = 'done'`,
        isNull(jobs.tenantPartyId),
      ),
    )
    .groupBy(jobs.customerPartyId)
    .as('ended');
  const rows = await scope.tx
    .select({ partyId: ended.partyId, name: parties.displayName, endedAt: ended.endedAt })
    .from(ended)
    .innerJoin(parties, and(eq(parties.businessId, scope.businessId), eq(parties.id, ended.partyId)))
    .where(
      and(
        isNull(parties.mergedIntoPartyId),
        sql`${ended.endedAt} <= ${after.toISOString()}::timestamptz`,
        sql`${ended.endedAt} > ${until.toISOString()}::timestamptz`,
        // Nothing opened since: any later job, live or finished, means she is a customer today.
        notExists(
          scope.tx
            .select({ one: sql`1` })
            .from(jobs)
            .where(
              and(
                eq(jobs.businessId, scope.businessId),
                eq(jobs.customerPartyId, ended.partyId),
                sql`${jobs.stage} not in ('done', 'closed', 'cancelled', 'not_serviceable')`,
              ),
            ),
        ),
        notExists(
          scope.tx
            .select({ one: sql`1` })
            .from(landlords)
            .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, ended.partyId))),
        ),
        notExists(
          scope.tx
            .select({ one: sql`1` })
            .from(events)
            .where(
              and(
                eq(events.businessId, scope.businessId),
                eq(events.type, 'outreach.prospect_added'),
                eq(events.subjectId, ended.partyId),
              ),
            ),
        ),
        sql`exists (select 1 from party_identifiers i where i.business_id = ${scope.businessId}
          and i.party_id = ${ended.partyId} and i.kind = 'email' and i.erased_at is null)`,
      ),
    )
    .orderBy(asc(ended.endedAt), asc(ended.partyId))
    .limit(limit);
  return rows.map((row) => ({ partyId: row.partyId, firstName: row.name.split(/\s+/)[0] ?? null }));
}

/** Where the scan resumes: the `outreach.prospect_added` event it stopped after. */
export interface ProspectCursor {
  at: Date;
  eventId: string;
}

/**
 * The prospects the skill still has a step for: begun, and neither closed nor handed to a person,
 * oldest first, a page at a time. A caller that wants them all follows `next` until it is null, so a
 * file that is waiting on a reply never hides a newer one.
 */
export async function openProspects(
  scope: BusinessScope,
  limit: number,
  after?: ProspectCursor,
): Promise<{ partyId: string; next: ProspectCursor }[]> {
  const rows = await scope.tx
    .select({ partyId: events.subjectId, at: events.occurredAt, eventId: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'outreach.prospect_added'),
        after
          ? sql`(${events.occurredAt}, ${events.id}) > (${after.at.toISOString()}::timestamptz, ${after.eventId}::uuid)`
          : undefined,
        notExists(
          scope.tx
            .select({ one: sql`1` })
            .from(sql`events c`)
            .where(
              sql`c.business_id = ${events.businessId} and c.subject_id = ${events.subjectId}
                and c.type in ('outreach.closed', 'outreach.call_handed')`,
            ),
        ),
      ),
    )
    .orderBy(asc(events.occurredAt), asc(events.id))
    .limit(limit);
  return rows.map((row) => ({ partyId: row.partyId, next: { at: row.at, eventId: row.eventId } }));
}

/** A reply's own words: what they quoted of an earlier message is not what they are asking now. */
export function ownWords(body: string): string {
  const own: string[] = [];
  for (const line of body.split('\n')) {
    if (/^\s*(?:on .{5,120} wrote:|-{2,}\s*original message|from:\s)/i.test(line)) break;
    if (!/^\s*>/.test(line)) own.push(line);
  }
  return own.join('\n');
}

const RE_RING_ASKED =
  /\b(?:could|can|would|will|might)\s+(?:you\s+|ben\s+|someone\s+|somebody\s+|anyone\s+|one of you\s+)?(?:please\s+)?(?:ring|call|phone)\b/i;
const RE_CALL_DECLINED =
  /\b(?:(?:don['’]?t|do not|no need to|please don['’]?t|rather not|not)\s+(?:\w+\s+){0,2}(?:ring|call|phone)|no (?:phone )?calls?|(?:email|e-mail|writing|text) only)\b/i;

/**
 * What a reply says about a call: `ask` when they want to be rung, `decline` when they took it back
 * or want no call, null when it says nothing about one (examples by email, a thank you). The desk's
 * own reading (`asksForCall`) stays as it is; the approved "Could Ben ring at ten?" is added here.
 */
export function callIntent(body: string): 'ask' | 'decline' | null {
  const words = ownWords(body);
  if (RE_CALL_DECLINED.test(words) && !asksForCall(words)) return 'decline';
  if (asksForCall(words) || RE_RING_ASKED.test(words)) return 'ask';
  return null;
}

/** What a prospect's record says, read once for many prospects. */
export interface OutreachRead {
  facts: OutreachFacts;
  /** The reply turn that asks to be rung now, or null: the latest reply that says anything about a call decides. */
  callRequestTurnId: string | null;
  /** The prospect's first reply after our first message, for staff to read. */
  firstReply: { turnId: string; body: string } | null;
}

/** Read what `nextOutreachStep` judges from the record, for every given party in four queries. A party never begun is absent. */
export async function readOutreachReads(
  scope: BusinessScope,
  partyIds: readonly string[],
): Promise<Map<string, OutreachRead>> {
  const result = new Map<string, OutreachRead>();
  if (!partyIds.length) return result;
  const ids = [...partyIds];
  const mine = await scope.tx
    .select({
      partyId: events.subjectId,
      type: events.type,
      at: events.occurredAt,
      payload: events.payload,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.subjectId, ids),
        sql`${events.type} like 'outreach.%'`,
      ),
    )
    .orderBy(asc(events.seq));
  const inbound = await scope.tx
    .select({
      id: turns.id,
      partyId: conversations.partyId,
      at: turns.occurredAt,
      body: turns.body,
      redactedAt: turns.redactedAt,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        inArray(conversations.partyId, ids),
        eq(turns.direction, 'inbound'),
      ),
    )
    .orderBy(asc(turns.occurredAt), asc(turns.id));
  const jobRows = await scope.tx
    .select({ partyId: jobs.customerPartyId, at: jobs.createdAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.customerPartyId, ids)));

  for (const partyId of ids) {
    const events_ = mine.filter((e) => e.partyId === partyId);
    const added = events_.find((e) => e.type === 'outreach.prospect_added');
    if (!added) continue;
    const messagedAt = events_.filter((e) => e.type === 'outreach.messaged').map((e) => e.at);
    const closed = events_.find((e) => e.type === 'outreach.closed');
    const handed = events_.find((e) => e.type === 'outreach.call_handed');
    const replies = messagedAt[0]
      ? inbound.filter((t) => t.partyId === partyId && t.at > messagedAt[0]!)
      : [];
    let callRequestTurnId: string | null = null;
    for (const reply of [...replies].reverse()) {
      if (reply.redactedAt) continue;
      const intent = callIntent(reply.body);
      if (intent === null) continue;
      if (intent === 'ask') callRequestTurnId = reply.id;
      break;
    }
    const first = replies.find((t) => !t.redactedAt);
    result.set(partyId, {
      facts: {
        kind: (added.payload as { kind: OutreachKind }).kind,
        messagedAt,
        repliedAt: replies[0]?.at ?? null,
        askedForCall: callRequestTurnId !== null,
        wonJob: jobRows.some((j) => j.partyId === partyId && j.at > added.at),
        handedOverAt: handed?.at ?? null,
        closedReason: closed ? (closed.payload as { reason: OutreachCloseReason }).reason : null,
      },
      callRequestTurnId,
      firstReply: first ? { turnId: first.id, body: first.body } : null,
    });
  }
  return result;
}

/** Read what `nextOutreachStep` judges from the record. A party that was never begun reads as null. */
export async function readOutreachFacts(
  scope: BusinessScope,
  partyId: string,
): Promise<OutreachFacts | null> {
  return (await readOutreachReads(scope, [partyId])).get(partyId)?.facts ?? null;
}

/** The reply that asks this prospect's call now, or null: what an Operate call item must rest on. */
export async function callRequestOf(
  scope: BusinessScope,
  partyId: string,
): Promise<{ turnId: string } | null> {
  const turnId = (await readOutreachReads(scope, [partyId])).get(partyId)?.callRequestTurnId;
  return turnId ? { turnId } : null;
}

/**
 * Hand a prospect who asked to be rung to a person: one held card on the outreach seat and the event
 * that records it. Handing the same prospect over again returns the first card and writes nothing.
 */
export async function handOverCallToPerson(
  scope: BusinessScope,
  input: { partyId: string; at: Date },
): Promise<{ exceptionId: string; handed: boolean } | null> {
  const [conversation] = await scope.tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.partyId, input.partyId)))
    .orderBy(sql`${conversations.createdAt} desc`, sql`${conversations.id} desc`)
    .limit(1);
  if (!conversation) return null;
  const [earlier] = await scope.tx
    .select({ exceptionId: sql<string>`${events.payload}->>'exceptionId'` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'outreach.call_handed'),
        eq(events.subjectId, input.partyId),
      ),
    );
  if (earlier) return { exceptionId: earlier.exceptionId, handed: false };
  const card = await raiseException(scope, {
    kind: 'held',
    reason: OUTREACH_CALL_READY_REASON,
    key: `outreach_call:${input.partyId}`,
    context: { prospectPartyId: input.partyId },
    conversationId: conversation.id,
    by: OUTREACH_ACTOR,
    at: input.at,
  });
  await appendEvent(scope, {
    type: 'outreach.call_handed',
    actor: OUTREACH_ACTOR,
    subjectId: input.partyId,
    partyId: input.partyId,
    payload: { exceptionId: card.id },
    idempotencyKey: `outreach.call_handed:${input.partyId}`,
    occurredAt: input.at,
  });
  return { exceptionId: card.id, handed: true };
}

/** The address a prospect's message goes to: their one stored email. */
export async function prospectEmail(scope: BusinessScope, partyId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ value: partyIdentifiers.value })
    .from(partyIdentifiers)
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        eq(partyIdentifiers.partyId, partyId),
        eq(partyIdentifiers.kind, 'email'),
        isNull(partyIdentifiers.erasedAt),
      ),
    )
    .orderBy(asc(partyIdentifiers.createdAt))
    .limit(1);
  return row?.value ?? null;
}
