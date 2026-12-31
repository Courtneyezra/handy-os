/**
 * Oversee's outreach read: what the outreach skill has done and the call it handed over, counted from
 * the records outreach already keeps (see `OverseeOutreach` in @handy-os/contracts). It writes nothing,
 * sends nothing and dials nothing. A count is the number of distinct records behind it: a delivery
 * receipt the provider repeats is one delivery, and a call that was logged is not a booking.
 */
import {
  nextOutreachStep,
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
  readOutreachFacts,
} from '@handy-os/orchestration';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

const WHEN = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const { events, parties, turns, conversations, partyIdentifiers, jobs, bookings } = schema;

/** More prospects than this are not read: outreach takes up a handful a day. */
export const OUTREACH_PROSPECT_LIMIT = 500;
const TOOLS = ['add_prospect', 'message_prospect', 'hand_over_call', 'close_prospect'] as const;
const REPLY_EXCERPT = 140;

const ref = (kind: OutreachRecordRef['kind'], id: string): OutreachRecordRef => ({ kind, id });

export interface OutreachCall {
  partyId: string;
  commitmentId: string;
  state: 'waiting' | 'taken' | 'closed';
}

/** The calls the skill handed over: each `outreach.call_handed` event, linked to its card's commitment. */
export async function outreachCalls(scope: BusinessScope): Promise<OutreachCall[]> {
  const handed = await scope.tx
    .select({ partyId: events.subjectId, exceptionId: sql<string>`${events.payload}->>'exceptionId'` })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'outreach.call_handed')))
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
        state: row.state === 'closed' ? ('closed' as const) : row.holderPartyId ? 'taken' : 'waiting',
      },
    ];
  });
}

export async function overseeOutreach(
  scope: BusinessScope,
  principal: Pick<Principal, 'roles' | 'partyId'>,
  now: Date,
): Promise<OverseeOutreach> {
  const added = await scope.tx
    .select({ partyId: events.subjectId, name: parties.displayName })
    .from(events)
    .innerJoin(parties, and(eq(parties.businessId, events.businessId), eq(parties.id, events.subjectId)))
    .where(and(eq(events.businessId, scope.businessId), eq(events.type, 'outreach.prospect_added')))
    .orderBy(asc(events.seq))
    .limit(OUTREACH_PROSPECT_LIMIT);
  const ids = added.map((row) => row.partyId);
  const levels = [];
  for (const tool of TOOLS) levels.push({ tool, level: await autonomyLevel(scope, tool, null) });
  const withheldTool = levels.find((l) => l.tool === 'message_prospect')!.level === 'never';

  const prospects = [];
  for (const row of added) {
    const facts = await readOutreachFacts(scope, row.partyId);
    if (facts) prospects.push({ ...row, facts });
  }

  const emails = ids.length
    ? await scope.tx
        .select({ partyId: partyIdentifiers.partyId, value: partyIdentifiers.value })
        .from(partyIdentifiers)
        .where(
          and(
            eq(partyIdentifiers.businessId, scope.businessId),
            eq(partyIdentifiers.kind, 'email'),
            isNull(partyIdentifiers.erasedAt),
          ),
        )
    : [];
  // An address several parties hold is one person written to once: the earliest prospect keeps it, the rest are duplicates.
  const holders = new Map<string, string[]>();
  for (const { partyId, value } of emails) holders.set(value, [...(holders.get(value) ?? []), partyId]);
  const duplicates = new Set<string>();
  for (const [, who] of holders) {
    if (who.length < 2) continue;
    const mine = ids.filter((id) => who.includes(id));
    const heldByOthers = who.some((id) => !ids.includes(id));
    for (const id of heldByOthers ? mine : mine.slice(1)) duplicates.add(id);
  }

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
  const optedOut = refusedFor('opted_out');
  const noConsent = refusedFor('no_marketing_consent');
  const refusedParties = new Set(refused.map((r) => r.partyId));
  const unreachable = prospects.filter(
    (p) => p.facts.closedReason === 'not_contactable' && !refusedParties.has(p.partyId),
  );

  const sentTurns = ids.length
    ? await scope.tx
        .select({
          id: turns.id,
          partyId: conversations.partyId,
          receipts: turns.deliveryReceipts,
        })
        .from(turns)
        .innerJoin(
          conversations,
          and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
        )
        .where(
          and(
            eq(turns.businessId, scope.businessId),
            eq(turns.direction, 'outbound'),
            eq(turns.approver, OUTREACH_ACTOR),
            inArray(turns.status, ['sent', 'delivered']),
            inArray(conversations.partyId, ids),
          ),
        )
    : [];
  const deliveredTurns = sentTurns.filter((t) => t.receipts.some((r) => r.status === 'delivered'));

  const calls = await outreachCalls(scope);
  const wonBookings = ids.length
    ? await scope.tx
        .select({ id: bookings.id })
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
            sql`${jobs.createdAt} > ${events.occurredAt}`,
          ),
        )
    : [];

  const withheld = withheldTool
    ? prospects.filter((p) => nextOutreachStep(p.facts, now)?.step === 'message')
    : [];
  const asked = prospects.filter((p) => p.facts.askedForCall);
  const replied = prospects.filter((p) => p.facts.repliedAt);
  const checkRow = (
    id: OverseeOutreach['checks'][number]['id'],
    label: string,
    stopped: OutreachRecordRef[],
  ) => ({
    id,
    label,
    passed: Math.max(0, prospects.length - new Set(stopped.map((r) => r.id)).size),
    stopped: new Set(stopped.map((r) => r.id)).size,
    records: stopped,
  });
  const funnelRow = (
    id: OverseeOutreach['funnel'][number]['id'],
    label: string,
    records: OutreachRecordRef[],
  ) => ({
    id,
    label,
    count: records.length,
    records,
  });

  let named: OverseeOutreach['prospects'] = null;
  if (can(principal as Principal, 'customers.see_contact')) {
    named = [];
    for (const p of prospects) {
      const [first] = await scope.tx
        .select({ body: turns.body, redactedAt: turns.redactedAt })
        .from(turns)
        .innerJoin(
          conversations,
          and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
        )
        .where(
          and(
            eq(turns.businessId, scope.businessId),
            eq(conversations.partyId, p.partyId),
            eq(turns.direction, 'inbound'),
          ),
        )
        .orderBy(asc(turns.occurredAt))
        .limit(1);
      const body = first && !first.redactedAt ? first.body.trim() : null;
      named.push({
        partyId: p.partyId,
        name: p.name,
        kind: p.facts.kind,
        stage: outreachStage(p.facts),
        reply: body && (body.length > REPLY_EXCERPT ? `${body.slice(0, REPLY_EXCERPT - 1)}…` : body),
      });
    }
  }

  return {
    business: scope.businessId,
    enabled: await readOutreachEnabled(scope),
    tools: levels,
    checks: [
      checkRow(
        'eligibility',
        'Eligible: a prospect with an address to write to',
        unreachable.map((p) => ref('party', p.partyId)),
      ),
      checkRow(
        'consent',
        'Consent: marketing consent where the business requires it',
        noConsent.map((r) => ref('event', r.id)),
      ),
      checkRow(
        'opt_out',
        'Opt-out: nobody who asked us to stop is written to',
        optedOut.map((r) => ref('event', r.id)),
      ),
      checkRow(
        'duplicate',
        'Duplicates: one address is one prospect',
        [...duplicates].map((id) => ref('party', id)),
      ),
    ],
    funnel: [
      funnelRow(
        'withheld',
        'Drafts withheld: a message is not sent while its tool stands at never',
        withheld.map((p) => ref('party', p.partyId)),
      ),
      funnelRow(
        'sent',
        'Sent',
        sentTurns.map((t) => ref('turn', t.id)),
      ),
      funnelRow(
        'delivered',
        'Delivered, on a provider’s receipt',
        deliveredTurns.map((t) => ref('turn', t.id)),
      ),
      funnelRow(
        'replied',
        'Replied',
        replied.map((p) => ref('party', p.partyId)),
      ),
      funnelRow(
        'asked_for_call',
        'Qualified: asked to be called',
        asked.map((p) => ref('party', p.partyId)),
      ),
      funnelRow(
        'calls',
        'Calls handed to a person',
        calls.map((c) => ref('commitment', c.commitmentId)),
      ),
      funnelRow(
        'bookings',
        'Bookings, from the diary',
        wonBookings.map((b) => ref('booking', b.id)),
      ),
    ],
    calls,
    prospects: named,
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
  const open = (await openProspects(scope, OUTREACH_PROSPECT_LIMIT)).length;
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
    nextHolder: live
      ? live.state === 'taken'
        ? 'A person at the desk'
        : 'The outreach seat'
      : open
        ? 'Handy · outreach prep'
        : null,
    steps: calls.map((c) => ({
      label: 'Call the prospect',
      holder: c.state === 'waiting' ? 'The outreach seat' : 'A person at the desk',
      state: c.state === 'closed' ? 'Closed' : c.state === 'taken' ? 'Taken' : 'Open',
      dueLabel: null,
      closedBy: c.state === 'closed' ? 'The call was recorded on the card' : null,
    })),
    lead: null,
    receipt: null,
    ...(live ? { callCommitmentId: live.commitmentId } : {}),
  };
}
