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
  type OutreachFacts,
  type OutreachKind,
  type OutreachProspectAnswer,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { asksForCall } from '@handy-os/desk';
import { addIdentifier, createParty, findPartyByAddress, parseEmail } from '@handy-os/identity';
import { and, asc, eq, gt, isNull, notExists, sql } from 'drizzle-orm';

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
  if (await findPartyByAddress(scope, address)) return { ok: false, refusal: 'already_known' };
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

/** The prospects the skill still has a step for: begun, and neither closed nor handed to a person. */
export async function openProspects(scope: BusinessScope, limit: number): Promise<{ partyId: string }[]> {
  const rows = await scope.tx
    .select({ partyId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'outreach.prospect_added'),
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
  return rows;
}

/** Read what `nextOutreachStep` judges from the record. A party that was never begun reads as null. */
export async function readOutreachFacts(
  scope: BusinessScope,
  partyId: string,
): Promise<OutreachFacts | null> {
  const mine = await scope.tx
    .select({ type: events.type, at: events.occurredAt, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, partyId),
        sql`${events.type} like 'outreach.%'`,
      ),
    )
    .orderBy(asc(events.seq));
  const added = mine.find((e) => e.type === 'outreach.prospect_added');
  if (!added) return null;
  const messagedAt = mine.filter((e) => e.type === 'outreach.messaged').map((e) => e.at);
  const closed = mine.find((e) => e.type === 'outreach.closed');
  const handed = mine.find((e) => e.type === 'outreach.call_handed');
  let repliedAt: Date | null = null;
  let askedForCall = false;
  if (messagedAt[0]) {
    const replies = await scope.tx
      .select({ at: turns.occurredAt, body: turns.body, redactedAt: turns.redactedAt })
      .from(turns)
      .innerJoin(
        conversations,
        and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
      )
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(conversations.partyId, partyId),
          eq(turns.direction, 'inbound'),
          gt(turns.occurredAt, messagedAt[0]),
        ),
      )
      .orderBy(asc(turns.occurredAt));
    repliedAt = replies[0]?.at ?? null;
    askedForCall = replies.some((reply) => !reply.redactedAt && asksForCall(reply.body));
  }
  const [job] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, partyId),
        gt(jobs.createdAt, added.at),
      ),
    )
    .limit(1);
  return {
    kind: (added.payload as { kind: OutreachKind }).kind,
    messagedAt,
    repliedAt,
    askedForCall,
    wonJob: !!job,
    handedOverAt: handed?.at ?? null,
    closedReason: closed ? (closed.payload as { reason: OutreachCloseReason }).reason : null,
  };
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
