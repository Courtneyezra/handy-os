/**
 * One customer for the desk: how to reach them, their jobs, and what has happened across those jobs,
 * to them, and to their messages, newest first. Read-only. The timeline is the event record's types
 * and times, with what became of each message; an event carries no words a person wrote, so none are
 * here.
 */
import type { DeskCustomerView, DeskMessageOutcome, EventType, Role } from '@handy-os/contracts';
import { jobContactPartyId, jobInvolves, schema, type BusinessScope } from '@handy-os/db';
import { ignoredSenderOf } from '@handy-os/desk';
import { addressesOfParty } from '@handy-os/identity';
import { and, desc, eq, inArray, isNull, notInArray, or } from 'drizzle-orm';

const { conversations, events, exceptions, jobs, objectives, parties, roleAssignments, turns } = schema;

/** The most events one customer's timeline carries: the newest are kept. */
const TIMELINE_LIMIT = 300;

/** The record's own bookkeeping: nothing the desk's reader would call something that happened. */
const BOOKKEEPING: EventType[] = [
  'party.created',
  'party.identifier_added',
  'party.identifier_changed',
  'party.identifier_proven',
  'party.name_confirmed',
  // The message that opened it says the same, and says who wrote.
  'conversation.opened',
  'conversation.channel_state_changed',
  'conversation.job_linked',
  'conversation.control_changed',
  'casefile.opened',
  'casefile.recorded',
  'casefile.redacted',
  'case.picture_updated',
  'case.presentation_selected',
  'case.context_read',
  'case.context_marked',
  'agent.decided',
  'agent.rationale_recorded',
  'agent.rationale_redacted',
  'agent.decision_reviewed',
  'router.decided',
  'exception.context_changed',
  'exception.reassigned',
  'exception.redacted',
  'document.job_attributed',
  'document.job_unattributed',
];

/** The events about a message that are shown. How a send went is read off the message itself. */
const SHOWN_OF_A_MESSAGE = new Set<string>([
  'turn.recorded',
  'turn.intake_settled',
  'turn.held_for_job',
  'turn.complaint_passed',
  'turn.hold_done',
  'turn.redacted',
]);

type Message = Pick<
  typeof turns.$inferSelect,
  'id' | 'conversationId' | 'direction' | 'channel' | 'status' | 'occurredAt'
>;
interface Settlement {
  outcome: string;
  reason?: string;
}

const arrived = (message: Message) => message.status === 'sent' || message.status === 'delivered';

/** What a recorded message was, by who sent it and whether ours got there. */
function messageOutcome(message: Message, all: readonly Message[]): DeskMessageOutcome {
  const call = message.channel === 'call';
  if (message.direction === 'inbound') return call ? 'called' : 'wrote';
  if (call) return 'we_called';
  if (message.status === 'failed') return 'not_sent';
  if (message.status === 'unknown') return 'send_unknown';
  if (!arrived(message)) return 'sending';
  const answers = all.some(
    (other) =>
      other.conversationId === message.conversationId &&
      other.direction === 'inbound' &&
      other.occurredAt <= message.occurredAt,
  );
  return answers ? 'we_replied' : 'we_wrote';
}

/**
 * What the desk did with their message, where no other line on the timeline says it: a reply, a card
 * for Ben and a held message each show as themselves. Null leaves the settlement out.
 */
function settledOutcome(
  settled: Settlement,
  message: Message,
  all: readonly Message[],
  hasJobs: boolean,
): DeskMessageOutcome | null {
  if (settled.outcome === 'failed') return 'desk_failed';
  if (settled.outcome === 'routed') return 'passed_to_handyman';
  switch (settled.reason) {
    case 'router_unattached':
      return hasJobs ? 'read_as_not_a_job' : 'read_as_not_a_customer';
    case 'prefiltered':
      return 'stopped_unread';
    case 'acknowledgement':
      return 'no_reply_needed';
    case 'masked_relay':
      return 'passed_to_handyman';
    case 'none':
      return all.some(
        (other) =>
          other.conversationId === message.conversationId &&
          other.direction === 'outbound' &&
          arrived(other) &&
          other.occurredAt >= message.occurredAt,
      )
        ? null
        : 'no_reply_sent';
    default:
      return null;
  }
}

const STAFF: ReadonlySet<Role> = new Set<Role>(['owner', 'admin', 'operator']);

export async function deskCustomer(scope: BusinessScope, partyId: string): Promise<DeskCustomerView | null> {
  const [person] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  if (!person) return null;

  const theirs = await scope.tx
    .select({ jobId: jobs.id, title: objectives.title, stage: jobs.stage, createdAt: jobs.createdAt })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), jobInvolves(partyId)))
    .orderBy(desc(jobs.createdAt));
  // Someone with no job is still a customer while they hold no role here: an enquiry not yet a job.
  // This read is not a way to look up staff or handymen.
  if (!theirs.length) {
    const [role] = await scope.tx
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.businessId, scope.businessId),
          eq(roleAssignments.partyId, partyId),
          isNull(roleAssignments.revokedAt),
        ),
      )
      .limit(1);
    if (role) return null;
  }
  const jobIds = theirs.map((job) => job.jobId);
  const ignored = await ignoredSenderOf(scope, partyId);

  const conversationIds = (
    await scope.tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.partyId, partyId)))
  ).map((row) => row.id);
  const messages: Message[] = conversationIds.length
    ? await scope.tx
        .select({
          id: turns.id,
          conversationId: turns.conversationId,
          direction: turns.direction,
          channel: turns.channel,
          status: turns.status,
          occurredAt: turns.occurredAt,
        })
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), inArray(turns.conversationId, conversationIds)))
    : [];
  const messageById = new Map(messages.map((message) => [message.id, message]));
  // A card raised before there is a job names only the conversation.
  const cardIds = conversationIds.length
    ? (
        await scope.tx
          .select({ id: exceptions.id })
          .from(exceptions)
          .where(
            and(
              eq(exceptions.businessId, scope.businessId),
              inArray(exceptions.conversationId, conversationIds),
            ),
          )
      ).map((row) => row.id)
    : [];

  const about = [
    eq(events.partyId, partyId),
    ...(jobIds.length ? [inArray(events.jobId, jobIds)] : []),
    ...[
      { table: 'turns' as const, ids: [...messageById.keys()] },
      { table: 'conversations' as const, ids: conversationIds },
      { table: 'exceptions' as const, ids: cardIds },
    ]
      .filter(({ ids }) => ids.length)
      .map(({ table, ids }) => and(eq(events.subjectTable, table), inArray(events.subjectId, ids))),
  ];
  const recorded = await scope.tx
    .select({
      id: events.id,
      type: events.type,
      subjectTable: events.subjectTable,
      subjectId: events.subjectId,
      payload: events.payload,
      occurredAt: events.occurredAt,
      actor: events.actor,
      jobId: events.jobId,
    })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), or(...about), notInArray(events.type, BOOKKEEPING)))
    // By when it happened, as Ben reads it; the record's own order settles events of one moment.
    .orderBy(desc(events.occurredAt), desc(events.seq));

  const settlements: Settlement[] = [];
  const settledMessages = new Set<string>();
  const shown: { event: (typeof recorded)[number]; outcome: DeskMessageOutcome | null }[] = [];
  for (const event of recorded) {
    // A shared job also carries the messages of the other people on it, which are not this one's.
    if (event.subjectTable === 'conversations' && !conversationIds.includes(event.subjectId)) continue;
    if (event.subjectTable !== 'turns') {
      shown.push({ event, outcome: null });
      continue;
    }
    const message = messageById.get(event.subjectId);
    if (!message || !SHOWN_OF_A_MESSAGE.has(event.type)) continue;
    if (event.type === 'turn.recorded') shown.push({ event, outcome: messageOutcome(message, messages) });
    else if (event.type === 'turn.intake_settled') {
      // A message retried after a failure settles again: only the last word on it stands.
      if (settledMessages.has(message.id)) continue;
      settledMessages.add(message.id);
      const settled = event.payload as Settlement;
      settlements.push(settled);
      const outcome = settledOutcome(settled, message, messages, theirs.length > 0);
      if (outcome) shown.push({ event, outcome });
    } else shown.push({ event, outcome: null });
  }

  const kept = shown.slice(0, TIMELINE_LIMIT);
  const others = [
    ...new Set(
      kept
        .map(({ event }) => event.actor.split(':'))
        .filter(([kind, id]) => kind === 'party' && id !== partyId)
        .map(([, id]) => id!),
    ),
  ];
  const roles = others.length
    ? await scope.tx
        .select({ partyId: roleAssignments.partyId, role: roleAssignments.role })
        .from(roleAssignments)
        .where(
          and(eq(roleAssignments.businessId, scope.businessId), inArray(roleAssignments.partyId, others)),
        )
    : [];
  const by = (actor: string): DeskCustomerView['timeline'][number]['by'] => {
    const [kind, id] = actor.split(':');
    if (kind === 'agent') return 'agent';
    if (kind !== 'party') return 'system';
    if (id === partyId) return 'them';
    const held = roles.filter((row) => row.partyId === id).map((row) => row.role);
    if (held.some((role) => STAFF.has(role))) return 'staff';
    return held.includes('contractor') ? 'handyman' : 'someone';
  };

  return {
    partyId,
    name: person.name,
    contact: (await addressesOfParty(scope, partyId)).map(({ kind, value }) => ({ kind, value })),
    ...(ignored ? { ignored: { addresses: ignored.addresses, since: ignored.since.toISOString() } } : {}),
    jobs: theirs.map((job) => ({ ...job, createdAt: job.createdAt.toISOString() })),
    notCustomer: theirs.length ? null : await notCustomer(scope, messages, settlements),
    timeline: kept.map(({ event, outcome }) => ({
      id: event.id,
      type: event.type,
      at: event.occurredAt.toISOString(),
      by: by(event.actor),
      outcome,
      jobId: event.jobId,
    })),
    total: shown.length,
  };
}

/** The desk's reading of someone with no job, newest settlement first. */
async function notCustomer(
  scope: BusinessScope,
  messages: readonly Message[],
  settlements: readonly Settlement[],
): Promise<DeskCustomerView['notCustomer']> {
  // A reply from us or a call from them, and anything the desk took up, makes them an enquiry.
  if (
    messages.some((m) => (m.direction === 'outbound' ? arrived(m) : m.channel === 'call')) ||
    settlements.some((s) => ['handled', 'routed', 'held_for_job'].includes(s.outcome))
  )
    return null;
  const last = settlements.find((s) => s.reason !== 'already_handled')?.reason;
  if (last === 'prefiltered') return 'stopped';
  if (last !== 'router_unattached') return null;
  const [reading] = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'router.decided'),
        inArray(
          events.subjectId,
          messages.map((m) => m.id),
        ),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return (reading?.payload as { action?: string } | undefined)?.action === 'route.supplier_or_spam'
    ? 'spam'
    : 'other';
}

/** The person a job names: its customer, or on a tenant's repair the tenant. */
export async function deskJobCustomer(scope: BusinessScope, jobId: string): Promise<DeskCustomerView | null> {
  const [job] = await scope.tx
    .select({ partyId: jobContactPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job ? deskCustomer(scope, job.partyId) : null;
}
