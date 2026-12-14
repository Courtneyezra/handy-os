/**
 * One customer for the desk: how to reach them, their jobs, and what has happened across those jobs,
 * to them, and to their messages, newest first. Read-only. The timeline is the event record's types
 * and times, with what became of each message; an event carries no words a person wrote, so none are
 * here.
 */
import type { DeskCustomerView, DeskMessageOutcome, EventType, Role } from '@handy-os/contracts';
import { jobContactPartyId, jobInvolves, schema, type BusinessScope } from '@handy-os/db';
import { spamTickOf } from '@handy-os/desk';
import { addressesOfParty, addressLine, optOutsOfParty } from '@handy-os/identity';
import { quoteFirstArrival } from '@handy-os/quoting';
import { and, desc, eq, inArray, isNull, notInArray, or } from 'drizzle-orm';
import { customerCharacter } from './customer-character';
import { invoiceRows, leadNames, quoteRows } from './customer-records';

const {
  bookings,
  checkouts,
  conversations,
  events,
  exceptions,
  jobs,
  objectives,
  parties,
  payments,
  properties,
  roleAssignments,
  turns,
} = schema;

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
    case 'spam_tagged':
      return 'read_as_not_a_customer';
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
const TEAM: readonly Role[] = [...STAFF, 'contractor'];

/** Whether they are staff or a handyman. A customer, tenant or landlord role does not make one. */
export async function isOfTheTeam(scope: BusinessScope, partyId: string): Promise<boolean> {
  const [role] = await scope.tx
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        eq(roleAssignments.partyId, partyId),
        inArray(roleAssignments.role, [...TEAM]),
        isNull(roleAssignments.revokedAt),
      ),
    )
    .limit(1);
  return !!role;
}

export async function deskCustomer(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<DeskCustomerView | null> {
  const [person] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  if (!person) return null;

  const theirs = await scope.tx
    .select({
      jobId: jobs.id,
      title: objectives.title,
      stage: jobs.stage,
      createdAt: jobs.createdAt,
      customerPartyId: jobs.customerPartyId,
      address: properties.address,
      postcode: properties.postcode,
      propertyId: jobs.propertyId,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), jobInvolves(partyId)))
    .orderBy(desc(jobs.createdAt));
  // Someone with no job still has a card: an enquiry not yet a job, a tenant or a landlord. This read
  // is not a way to look up staff or handymen.
  if (!theirs.length && (await isOfTheTeam(scope, partyId))) return null;
  const jobIds = theirs.map((job) => job.jobId);
  // The jobs they are the customer of. A tenant's repair is listed too, without its prices.
  const ownJobIds = theirs.filter((job) => job.customerPartyId === partyId).map((job) => job.jobId);
  const quoted = await quoteRows(scope, ownJobIds, now);
  const billed = await invoiceRows(scope, { partyId });
  const spam = await spamTickOf(scope, partyId);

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

  const money = await momentMoney(scope, ownJobIds, billed);
  // The record notes a quote's link once, when it is first made. Each version the customer was sent
  // is its own moment, dated by its message.
  const own = new Set(ownJobIds);
  const lines = shown.flatMap(({ event, outcome }) =>
    event.type === 'quote.link_created' && event.jobId && own.has(event.jobId)
      ? []
      : [{ event, outcome, extra: money.get(event.subjectId) ?? {} }],
  );
  for (const row of quoted) {
    const arrival = row.sentAt ? await quoteFirstArrival(scope, row.versionId) : null;
    if (!arrival) continue;
    const sent = recorded.find(
      (event) => event.type === 'turn.recorded' && event.subjectId === arrival.turnId,
    );
    lines.push({
      event: {
        id: row.versionId,
        type: 'quote.link_created',
        subjectTable: 'quote_versions',
        subjectId: row.versionId,
        payload: {},
        occurredAt: arrival.at,
        actor: sent?.actor ?? 'system:quoting',
        jobId: row.jobId,
      },
      outcome: null,
      extra: { versionNo: row.versionNo, amountPence: row.totalPence },
    });
  }
  lines.sort((a, b) => b.event.occurredAt.getTime() - a.event.occurredAt.getTime());

  const kept = lines.slice(0, TIMELINE_LIMIT);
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

  const handymen = await leadNames(scope, jobIds);
  const days = new Map(
    jobIds.length
      ? (
          await scope.tx
            .select({ jobId: bookings.jobId, day: bookings.firstDay })
            .from(bookings)
            .where(
              and(
                eq(bookings.businessId, scope.businessId),
                inArray(bookings.jobId, jobIds),
                eq(bookings.status, 'confirmed'),
              ),
            )
            .orderBy(bookings.createdAt)
        ).map((row) => [row.jobId, row.day])
      : [],
  );
  const accepted = new Set(
    quoted.filter((row) => row.state === 'paid' && row.invoice).map((row) => row.jobId),
  );
  const [first] = messages
    .filter((message) => message.direction === 'inbound')
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const stops = await optOutsOfParty(scope, partyId);

  return {
    partyId,
    name: person.name,
    contact: (await addressesOfParty(scope, partyId)).map(({ kind, value }) => ({ kind, value })),
    ...(spam ? { spam: { ...spam, since: spam.since.toISOString() } } : {}),
    jobs: theirs.map((job) => ({
      jobId: job.jobId,
      title: job.title,
      stage: job.stage,
      createdAt: job.createdAt.toISOString(),
      address: addressLine(job.address, job.postcode) || null,
      propertyId: job.propertyId,
      bookedDay: days.get(job.jobId) ?? null,
      handyman: handymen.get(job.jobId) ?? null,
      // The invoice is what they accepted, with anything agreed on it since.
      acceptedPence: accepted.has(job.jobId)
        ? quoted.find((row) => row.jobId === job.jobId)!.invoice!.totalPence
        : null,
    })),
    money: {
      owedPence: billed.reduce((sum, row) => sum + (row.status === 'open' ? row.leftPence : 0), 0),
      paidPence: billed.reduce((sum, row) => sum + row.paidPence, 0),
    },
    character: await customerCharacter(scope, {
      partyId,
      jobsPaid: accepted.size,
      anyBooked: days.size > 0,
    }),
    stopContact: stops.length
      ? {
          since: new Date(Math.min(...stops.map((stop) => stop.recordedAt.getTime()))).toISOString(),
          scopes: [...new Set(stops.map((stop) => stop.scope))],
        }
      : null,
    firstContact: first ? { channel: first.channel, at: first.occurredAt.toISOString() } : null,
    quotes: quoted,
    invoices: billed,
    notCustomer: theirs.length ? null : await notCustomer(scope, messages, settlements),
    timeline: kept.map(({ event, outcome, extra }) => ({
      ...extra,
      id: event.id,
      type: event.type,
      at: event.occurredAt.toISOString(),
      by: by(event.actor),
      outcome,
      jobId: event.jobId,
    })),
    total: lines.length,
  };
}

type Moment = Pick<DeskCustomerView['timeline'][number], 'amountPence' | 'invoiceNumber' | 'versionNo'>;

/** What each payment and invoice moment names, by the row its event is about. */
async function momentMoney(
  scope: BusinessScope,
  ownJobIds: readonly string[],
  billed: DeskCustomerView['invoices'],
): Promise<Map<string, Moment>> {
  const moments = new Map<string, Moment>();
  for (const invoice of billed)
    moments.set(invoice.invoiceId, { amountPence: invoice.totalPence, invoiceNumber: invoice.number });
  if (!billed.length && !ownJobIds.length) return moments;
  const numbers = new Map(billed.map((invoice) => [invoice.invoiceId, invoice.number]));
  if (billed.length)
    for (const payment of await scope.tx
      .select({ id: payments.id, invoiceId: payments.invoiceId, amountPence: payments.amountPence })
      .from(payments)
      .where(
        and(eq(payments.businessId, scope.businessId), inArray(payments.invoiceId, [...numbers.keys()])),
      ))
      moments.set(payment.id, {
        amountPence: payment.amountPence,
        invoiceNumber: numbers.get(payment.invoiceId)!,
      });
  if (ownJobIds.length)
    for (const checkout of await scope.tx
      .select({ id: checkouts.id, invoiceId: checkouts.invoiceId, amountPence: checkouts.amountPence })
      .from(checkouts)
      .where(
        and(
          eq(checkouts.businessId, scope.businessId),
          inArray(checkouts.jobId, [...ownJobIds]),
          eq(checkouts.status, 'paid'),
        ),
      )) {
      const invoiceNumber = checkout.invoiceId ? numbers.get(checkout.invoiceId) : undefined;
      moments.set(checkout.id, {
        amountPence: checkout.amountPence,
        ...(invoiceNumber ? { invoiceNumber } : {}),
      });
    }
  return moments;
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
  if (last === 'spam_tagged') return 'spam';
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
export async function deskJobCustomer(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<DeskCustomerView | null> {
  const [job] = await scope.tx
    .select({ partyId: jobContactPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job ? deskCustomer(scope, job.partyId, now) : null;
}
