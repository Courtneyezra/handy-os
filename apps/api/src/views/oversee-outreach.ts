/**
 * Oversee's outreach read: what the outreach skill has done and the call it handed over, counted from
 * the records outreach already keeps (see `OverseeOutreach` in @handy-os/contracts). It writes nothing,
 * sends nothing and dials nothing. A count is the number of distinct records behind it: a send is the
 * gate's recorded acceptance and stays counted if the provider later reports a failure, a delivery is
 * only a provider's receipt (repeated receipts are one), and a logged call is not a booking.
 *
 * Every count reads one cohort, the newest `OUTREACH_PROSPECT_LIMIT` prospects, and says how many
 * exist, so no number quietly covers a different window from its neighbour.
 */
import {
  outreachStage,
  type OutreachRecordRef,
  type OverseeOutreach,
  type OverseeWorkItem,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { autonomyLevel } from '@handy-os/desk';
import { can, type Principal } from '@handy-os/identity';
import {
  OUTREACH_ACTOR,
  openProspects,
  readCommitments,
  readOutreachEnabled,
  readOutreachReads,
} from '@handy-os/orchestration';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';

const { events, parties, turns, conversations, jobs, bookings } = schema;

const WHEN = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The newest prospects read together. Outreach takes up a handful a day, so this is months of work. */
export const OUTREACH_PROSPECT_LIMIT = 300;
const TOOLS = ['add_prospect', 'message_prospect', 'hand_over_call', 'close_prospect'] as const;
const REPLY_EXCERPT = 140;

const ref = (kind: OutreachRecordRef['kind'], id: string): OutreachRecordRef => ({ kind, id });

export interface OutreachCall {
  partyId: string;
  commitmentId: string;
  cardId: string;
  state: 'waiting' | 'taken' | 'closed';
}

/** The calls the skill handed over: each `outreach.call_handed` event, linked to its card's commitment. */
export async function outreachCalls(
  scope: BusinessScope,
  partyIds?: readonly string[],
): Promise<OutreachCall[]> {
  const handed = await scope.tx
    .select({ partyId: events.subjectId, exceptionId: sql<string>`${events.payload}->>'exceptionId'` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'outreach.call_handed'),
        partyIds ? inArray(events.subjectId, [...partyIds]) : undefined,
      ),
    )
    .orderBy(asc(events.seq));
  if (!handed.length) return [];
  const byCard = new Map((await readCommitments(scope)).map((row) => [row.sourceKey, row]));
  return handed.flatMap(({ partyId, exceptionId }) => {
    const row = byCard.get(`card:${exceptionId}`);
    if (!row) return [];
    return [
      {
        partyId,
        commitmentId: row.id,
        cardId: exceptionId,
        state: row.state === 'closed' ? ('closed' as const) : row.holderPartyId ? 'taken' : 'waiting',
      },
    ];
  });
}

export async function overseeOutreach(
  scope: BusinessScope,
  principal: Pick<Principal, 'roles' | 'partyId'>,
): Promise<OverseeOutreach> {
  const [counted] = await scope.tx
    .select({ total: sql<number>`count(*)::int` })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'outreach.prospect_added')));
  const cohort = await scope.tx
    .select({
      partyId: events.subjectId,
      name: parties.displayName,
      mergedInto: parties.mergedIntoPartyId,
    })
    .from(events)
    .innerJoin(parties, and(eq(parties.businessId, events.businessId), eq(parties.id, events.subjectId)))
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'outreach.prospect_added')))
    .orderBy(desc(events.seq))
    .limit(OUTREACH_PROSPECT_LIMIT);
  const ids = cohort.map((row) => row.partyId);
  const reads = await readOutreachReads(scope, ids);
  const prospects = cohort.flatMap((row) => {
    const read = reads.get(row.partyId);
    return read ? [{ ...row, ...read }] : [];
  });

  const levels = [];
  for (const tool of TOOLS) levels.push({ tool, level: await autonomyLevel(scope, tool, null) });

  const refused = ids.length
    ? await scope.tx
        .select({
          id: events.id,
          partyId: events.subjectId,
          reason: sql<string>`${events.payload}->>'reason'`,
        })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'send.refused'),
            eq(events.actor, OUTREACH_ACTOR),
            inArray(events.subjectId, ids),
          ),
        )
    : [];
  const refusedFor = (reason: string) => refused.filter((r) => r.reason === reason);
  const refusedParties = new Set(refused.map((r) => r.partyId));

  // A send is the gate's recorded acceptance (`turn.sent`); a later failure receipt does not unsend it.
  const sent = ids.length
    ? await scope.tx
        .selectDistinct({ id: turns.id, receipts: turns.deliveryReceipts })
        .from(events)
        .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
        .innerJoin(
          conversations,
          and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
        )
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'turn.sent'),
            eq(turns.approver, OUTREACH_ACTOR),
            inArray(conversations.partyId, ids),
          ),
        )
    : [];
  const delivered = sent.filter((t) => t.receipts.some((r) => r.status === 'delivered'));
  const failed = sent.filter((t) => t.receipts.at(-1)?.status === 'failed');

  const calls = await outreachCalls(scope, ids);
  const bookingRows = ids.length
    ? await scope.tx
        .selectDistinct({ id: bookings.id })
        .from(bookings)
        .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
        .innerJoin(
          events,
          and(
            eq(events.businessId, jobs.businessId),
            eq(events.subjectId, jobs.customerPartyId),
            eq(events.type, 'outreach.prospect_added'),
          ),
        )
        .where(
          and(
            eq(bookings.businessId, scope.businessId),
            eq(bookings.status, 'confirmed'),
            inArray(jobs.customerPartyId, ids),
            sql`${jobs.createdAt} > ${events.occurredAt}`,
          ),
        )
    : [];

  // Decisions are read from what outreach recorded; a past decision nobody recorded is not shown.
  const decided = await scope.tx
    .select({
      id: events.id,
      partyId: events.subjectId,
      decision: sql<string>`${events.payload}->>'decision'`,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'outreach.decided'),
        or(
          ids.length ? inArray(events.subjectId, ids) : sql`false`,
          sql`${events.payload}->>'decision' = 'duplicate_refused'`,
        ),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(OUTREACH_PROSPECT_LIMIT * 2);
  const decidedAs = (decision: string) => decided.filter((d) => d.decision === decision);
  const duplicateRefusals = decidedAs('duplicate_refused');
  const messaged = new Set(prospects.filter((p) => p.facts.messagedAt.length).map((p) => p.partyId));
  const checkRow = (
    id: OverseeOutreach['checks'][number]['id'],
    label: string,
    stopped: { ref: OutreachRecordRef; partyId: string }[],
    refusedAdds: OutreachRecordRef[] = [],
  ) => {
    const stoppedParties = new Set(stopped.map((r) => r.partyId));
    const cleared = [...messaged].filter((p) => !stoppedParties.has(p)).length;
    return {
      id,
      label,
      cleared,
      stopped: stoppedParties.size + refusedAdds.length,
      notChecked: Math.max(0, prospects.length - cleared - stoppedParties.size),
      records: [...refusedAdds, ...stopped.map((r) => r.ref)],
    };
  };
  const funnelRow = (
    id: OverseeOutreach['funnel'][number]['id'],
    label: string,
    records: OutreachRecordRef[],
  ) => ({ id, label, count: records.length, records });

  const canSee = can(principal as Principal, 'customers.see_contact');
  const named: NonNullable<OverseeOutreach['prospects']> = canSee
    ? prospects.map((p) => {
        const body = p.firstReply?.body.trim() ?? null;
        return {
          partyId: p.partyId,
          name: p.name,
          kind: p.facts.kind,
          stage: outreachStage(p.facts),
          reply: body && (body.length > REPLY_EXCERPT ? `${body.slice(0, REPLY_EXCERPT - 1)}…` : body),
        };
      })
    : [];

  const callRows = calls.map((c) => ({ partyId: c.partyId, commitmentId: c.commitmentId, state: c.state }));

  return {
    business: scope.businessId,
    enabled: await readOutreachEnabled(scope),
    window: { shown: prospects.length, total: counted?.total ?? 0 },
    tools: levels,
    checks: [
      checkRow(
        'eligibility',
        'Eligible: a prospect with an address to write to (prospects)',
        prospects
          .filter((p) => p.facts.closedReason === 'not_contactable' && !refusedParties.has(p.partyId))
          .map((p) => ({ ref: ref('party', p.partyId), partyId: p.partyId })),
      ),
      checkRow(
        'consent',
        'Consent: marketing consent where the business requires it (prospects)',
        refusedFor('no_marketing_consent').map((r) => ({ ref: ref('event', r.id), partyId: r.partyId })),
      ),
      checkRow(
        'opt_out',
        'Opt-out: nobody who asked us to stop is written to (prospects)',
        refusedFor('opted_out').map((r) => ({ ref: ref('event', r.id), partyId: r.partyId })),
      ),
      checkRow(
        'duplicate',
        'Duplicates: an add refused because the address is held (recorded from now on), and a prospect merged into another party (prospects)',
        prospects
          .filter((p) => p.mergedInto)
          .map((p) => ({ ref: ref('party', p.partyId), partyId: p.partyId })),
        duplicateRefusals.map((d) => ref('event', d.id)),
      ),
    ],
    funnel: [
      funnelRow(
        'withheld',
        'Messages withheld: its tool stood at never when the clock reached it (recorded from now on)',
        decidedAs('message_withheld').map((d) => ref('event', d.id)),
      ),
      funnelRow(
        'approved',
        'Messages approved to go through the gate (recorded from now on)',
        decidedAs('message_approved').map((d) => ref('event', d.id)),
      ),
      funnelRow(
        'sent',
        'Sent, on the gate’s record',
        sent.map((t) => ref('turn', t.id)),
      ),
      funnelRow(
        'delivered',
        'Delivered, on a provider’s receipt',
        delivered.map((t) => ref('turn', t.id)),
      ),
      funnelRow(
        'failed_after_send',
        'Failed after it was accepted',
        failed.map((t) => ref('turn', t.id)),
      ),
      funnelRow(
        'replied',
        'Replied',
        prospects.flatMap((p) => (p.firstReply ? [ref('turn', p.firstReply.turnId)] : [])),
      ),
      funnelRow(
        'asked_for_call',
        'Qualified: their latest reply asks to be called',
        prospects.flatMap((p) => (p.callRequestTurnId ? [ref('turn', p.callRequestTurnId)] : [])),
      ),
      funnelRow(
        'calls',
        'Calls handed to a person',
        calls.map((c) => ref('commitment', c.commitmentId)),
      ),
      funnelRow(
        'bookings',
        'Bookings, from the diary',
        bookingRows.map((b) => ref('booking', b.id)),
      ),
    ],
    calls: callRows,
    prospects: canSee ? named : null,
  };
}

/** The outreach run as one piece of work in Oversee's skill list, or null before any prospect was taken up. */
export async function outreachRunItem(scope: BusinessScope): Promise<OverseeWorkItem | null> {
  const [seen] = await scope.tx
    .select({
      n: sql<number>`count(*) filter (where ${events.type} = 'outreach.prospect_added')::int`,
      last: sql<Date | null>`max(${events.occurredAt})`,
    })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), sql`${events.type} like 'outreach.%'`));
  if (!seen || seen.n === 0) return null;
  let open = 0;
  for (let after; ;) {
    const page = await openProspects(scope, 200, after);
    open += page.length;
    if (page.length < 200) break;
    after = page.at(-1)!.next;
  }
  const enabled = await readOutreachEnabled(scope);
  const calls = await outreachCalls(scope);
  const live = calls.find((c) => c.state !== 'closed');
  const state: OverseeWorkItem['state'] = live
    ? 'needs_person'
    : open === 0
      ? 'done'
      : enabled
        ? 'running'
        : 'stopped';
  const last = new Date(seen.last!);
  return {
    id: scope.businessId,
    kind: 'outreach',
    title: 'Outreach run',
    person: null,
    place: null,
    skill: state === 'done' || state === 'stopped' ? null : 'outreach_prep',
    state,
    lastUpdate: last.toISOString(),
    nextStep: live
      ? 'A person rings the prospect who asked to be called'
      : open
        ? 'Handy messages or follows up the next prospect'
        : 'Nothing: every prospect is won, silent, stopped or with a person',
    dueLabel: null,
    closes: 'Every prospect is won, silent, stopped or handed to a call',
    doneBy: `Handy recorded its latest outreach step, ${WHEN.format(last)}`,
    nextHolder: live ? 'A person at the desk' : open ? 'Handy · outreach prep' : null,
    steps: calls.map((c) => ({
      label: 'Call the prospect',
      holder: c.state === 'taken' ? 'A person at the desk' : 'The outreach seat',
      state: c.state === 'closed' ? 'Closed' : c.state === 'taken' ? 'Taken' : 'Open',
      dueLabel: null,
      closedBy: c.state === 'closed' ? 'The call was recorded on the card' : null,
    })),
    lead: null,
    receipt: null,
  };
}
