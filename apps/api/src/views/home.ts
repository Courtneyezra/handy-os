/**
 * Ben's home on the desk: `GET /v1/desk/home`.
 *
 * The home is one card: how many things need him, one flow bar of the live jobs by stage (New,
 * Chatting, Quote, Sent, Booked, `FLOW_STAGES`) with the stuck ones counted, and the fixed actions
 * and queue items that need him. Beside it are the quotes that have gone quiet (`quote_quiet`),
 * watched for him with nothing to decide. The same read carries the team board (each handyman's
 * Monday to Friday, the customer price booked this week, and his live customers, with the jobs nobody
 * holds apart) and what happened lately: what the system did on its own, the cards it closed, the
 * enquiries, the customers' messages and calls, and the handymen's visits.
 *
 * The Pipeline tab's cards (`./pipeline.ts`) are in the same answer.
 *
 * It decides nothing and sends nothing. Every proposal is a fixed rule over the rows, never a model:
 *
 *   offer_again   an `unassigned` card on the queue: offer it round again, or give it to the
 *                 handyman not yet offered it with the emptiest week
 *   nudge         a customer's message has waited on the handyman who holds the job for
 *                 `HOME_NUDGE_AFTER_MINUTES`, the same test his Messages tab makes
 *
 * The queue is `exceptionsQueue` (./desk.ts), the same list the Needs me tab reads; a watch
 * (`WATCH_HOLD_REASONS`, or a quiet quote) marks a row amber and never counts as needing him, and a
 * note (`isNoteItem`) neither marks nor counts. A day
 * off is read through the one resolver (`capacityOverDays`). What leaves here about a customer is a
 * job's title and its postcode district: no name, no number, no door.
 */
import { readHandymanThread, liveSpamTags } from '@handy-os/comms';
import {
  CALL_CARDS_ACTOR,
  FLOW_STAGES,
  HOME_DONE_LIMIT,
  HOME_NUDGE_AFTER_MINUTES,
  isNoteItem,
  isUuid,
  isWatchItem,
  QUOTE_QUIET_WATCH_DAYS,
  RETIRED_CARDS_ACTOR,
  RETIRED_OFFER_CARD_REASONS,
  STRICT_HANDOFFS_ACTOR,
  type DeskHomeView,
  type FlowStage,
  type HomeFlowJob,
  type HomeFlowSegment,
  type HomeTurn,
  type DiarySlot,
  type ExceptionItem,
  type HomeCustomer,
  type HomeDay,
  type HomeDone,
  type HomeDoneKind,
  type HomeFlag,
  type HomeHandyman,
  type HomeJudgement,
  type HomeProposal,
  type HomeQuietQuote,
  type HomeCallback,
  type HomeRing,
  type JobStage,
  type ProgressStep,
  exceptionTitle,
} from '@handy-os/contracts';
import { jobContactPartyId, schema, type BusinessScope } from '@handy-os/db';
import { postcodeDistrict } from '@handy-os/domain';
import {
  loadCurrentQuoteVersions,
  quoteLinksWereSent,
  quoteQuietness,
  callbackList,
  ringContext,
  ringList,
  unbookedQuotesSent,
} from '@handy-os/quoting';
import { capacityOverDays, diaryHomeVisits, heldExtraVisits } from '@handy-os/scheduling';
import { and, asc, desc, eq, gte, inArray, isNull, lt, max, ne, notInArray, or, sql } from 'drizzle-orm';
import { exceptionsQueue, loadHandymen, type ExceptionSource } from './desk';
import { OPEN_STAGES } from './jobs';
import { addCalendarDays, londonDate, zonedInstant } from './london';
import { FROM_OLD_APP } from './customer-records';
import { BOOKED_STAGES, pipelineOf, reasonOf, type QuoteProgress } from './pipeline';

const {
  assignments,
  bookings,
  caseFiles,
  conversations,
  events,
  invoices,
  jobs,
  objectives,
  offers,
  parties,
  payments,
  properties,
  quoteVersions,
  quotes,
  turns,
} = schema;

/** How far back the latest list reads. */
const DONE_DAYS = 7;
const DISTRICT = /^[A-Z]{1,2}\d[A-Z\d]?$/;
/** The bases a day is closed on because he does not work it, rather than because it is full or past. */
const OFF_BASES: ReadonlySet<string> = new Set([
  'not_engaged',
  'blocked',
  'bank_holiday',
  'holiday',
  'nothing',
]);
/** The senders of a customer follow-up the desk sends by itself. */
const CHASE_SENDERS: ReadonlySet<string> = new Set([
  'system.lead_followup',
  'system.greeting_followup',
  'system.quote_followup',
]);
const DONE_TYPES = [
  'casefile.marked_scoped',
  'quote.version_drafted',
  'quote.version_approved',
  'offer.made',
  'booking.confirmed',
  'turn.recorded',
] as const;

const isoDay = (date: { year: number; month: number; day: number }) =>
  `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;

export const districtOf = (postcode: string | null): string | null => {
  const district = postcode ? postcodeDistrict(postcode) : null;
  return district && DISTRICT.test(district) ? district : null;
};

/** The UK day, its midnight, and Monday to Friday of its week. */
export function calendar(now: Date): { day: string; dayStart: Date; week: string[] } {
  const today = londonDate(now);
  const noon = new Date(`${isoDay(today)}T12:00:00Z`);
  const fromMonday = (noon.getUTCDay() + 6) % 7;
  const week = Array.from({ length: 5 }, (_, index) =>
    isoDay(addCalendarDays(today.year, today.month, today.day, index - fromMonday)),
  );
  return {
    day: isoDay(today),
    dayStart: zonedInstant(today.year, today.month, today.day, 0, 0),
    week,
  };
}

export interface LiveJob {
  jobId: string;
  title: string;
  district: string | null;
  stage: JobStage;
  progress: ProgressStep | null;
  createdAt: Date;
  customerPartyId: string;
  lead: { partyId: string; assignedAt: Date } | null;
  bookedDay: string | null;
  /** The half of that day, when it is the confirmed booking's first. */
  bookedSlot: DiarySlot | null;
  /** Every day its confirmed booking and its later visits for extra work take. */
  bookedDays: string[];
}

/**
 * The days a job is booked on, its later visits for extra work among them. The day it is known by
 * is the booking's first, until the booking is past and a later visit is ahead.
 */
function bookedOn(
  place: { firstDay: string; days: string[] } | undefined,
  later: readonly { days: string[] }[],
  today: string,
): { bookedDay: string | null; bookedDays: string[] } {
  if (!place) return { bookedDay: null, bookedDays: [] };
  const extra = later.flatMap((visit) => visit.days).sort();
  const next = place.days.some((day) => day >= today) ? undefined : extra.find((day) => day >= today);
  return { bookedDay: next ?? place.firstDay, bookedDays: [...place.days, ...extra] };
}

/** Every live job: its title, district, standing, who holds it, and the days it is booked on. */
export async function liveJobs(scope: BusinessScope, today: string): Promise<LiveJob[]> {
  const rows = await scope.tx
    .select({
      jobId: jobs.id,
      title: objectives.title,
      postcode: properties.postcode,
      stage: jobs.stage,
      progress: jobs.progressStep,
      createdAt: jobs.createdAt,
      customerPartyId: jobContactPartyId,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        inArray(jobs.stage, [...OPEN_STAGES]),
        isNull(jobs.closedAt),
      ),
    );
  if (!rows.length) return [];
  const ids = rows.map((row) => row.jobId);
  const leads = await scope.tx
    .select({
      jobId: assignments.jobId,
      partyId: assignments.contractorPartyId,
      assignedAt: assignments.assignedAt,
    })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, ids),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const leadOf = new Map(leads.map((row) => [row.jobId, row]));
  const places = await scope.tx
    .select({ jobId: bookings.jobId, firstDay: bookings.firstDay, days: bookings.days, slot: bookings.slot })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        inArray(bookings.jobId, ids),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
      ),
    );
  const placeOf = new Map(places.map((row) => [row.jobId, row]));
  const later = await heldExtraVisits(scope);
  return rows.map((row) => {
    const lead = leadOf.get(row.jobId);
    const place = placeOf.get(row.jobId);
    const on = bookedOn(
      place,
      later.filter((visit) => visit.jobId === row.jobId),
      today,
    );
    return {
      jobId: row.jobId,
      title: row.title,
      district: districtOf(row.postcode),
      stage: row.stage,
      progress: row.progress,
      createdAt: row.createdAt,
      customerPartyId: row.customerPartyId,
      lead: lead ? { partyId: lead.partyId, assignedAt: lead.assignedAt } : null,
      ...on,
      bookedSlot: place && on.bookedDay === place.firstDay ? (place.slot as DiarySlot) : null,
    };
  });
}

/** Titles and districts for jobs off the live list (a done-for-you item, a card on a closed job). */
export async function jobFacts(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, { title: string; district: string | null }>> {
  const ids = [...new Set(jobIds)].filter(isUuid);
  if (!ids.length) return new Map();
  const rows = await scope.tx
    .select({ jobId: jobs.id, title: objectives.title, postcode: properties.postcode })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, ids)));
  return new Map(rows.map((row) => [row.jobId, { title: row.title, district: districtOf(row.postcode) }]));
}

interface Week {
  days: HomeDay[];
  bookedHalves: number;
  workingHalves: number;
  bookedPence: number;
}

/**
 * Each handyman's Monday to Friday: the halves his confirmed bookings take, the days he does not
 * work (read through the resolver), and the customer price of the jobs whose first day is this week.
 * A day already past counts as worked: the resolver closes it as past, not as off.
 */
export async function weeks(
  scope: BusinessScope,
  handymen: readonly string[],
  week: readonly string[],
  now: Date,
): Promise<{ byHandyman: Map<string, Week>; bookedPence: number }> {
  const [monday, friday] = [week[0]!, week.at(-1)!];
  const booked = await scope.tx
    .select({
      jobId: bookings.jobId,
      partyId: bookings.contractorPartyId,
      days: bookings.days,
      firstDay: bookings.firstDay,
      slot: bookings.slot,
    })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.changeOfBookingId),
        sql`${bookings.firstDay} <= ${friday} and ${bookings.lastDay} >= ${monday}`,
      ),
    );
  const startingThisWeek = booked.filter((row) => row.firstDay >= monday && row.firstDay <= friday);
  const bills = startingThisWeek.length
    ? await scope.tx
        .select({ jobId: invoices.jobId, total: invoices.totalGrossPence })
        .from(invoices)
        .where(
          and(
            eq(invoices.businessId, scope.businessId),
            inArray(
              invoices.jobId,
              startingThisWeek.map((row) => row.jobId),
            ),
          ),
        )
        .orderBy(asc(invoices.number))
    : [];
  // A job's last invoice is the one that stands.
  const priceOf = new Map(bills.map((row) => [row.jobId, row.total ?? 0]));
  const byHandyman = new Map<string, Week>();
  for (const partyId of handymen) {
    const capacity = await capacityOverDays(
      scope,
      { contractorPartyId: partyId, from: monday, days: 5 },
      now,
    );
    const mine: Pick<(typeof booked)[number], 'days' | 'slot'>[] = [
      ...booked.filter((row) => row.partyId === partyId),
      ...(await heldExtraVisits(scope, partyId)),
      ...(await diaryHomeVisits(scope, partyId)),
    ];
    let bookedHalves = 0;
    let workingHalves = 0;
    const days = week.map((day, index): HomeDay => {
      // The home screen counts halves of the daytime: an evening is neither.
      const here = mine.filter((row) => row.days.includes(day) && row.slot !== 'evening');
      const am = here.some((row) => row.slot !== 'pm');
      const pm = here.some((row) => row.slot !== 'am');
      const basis = capacity[index]?.basis ?? 'nothing';
      const off = !here.length && OFF_BASES.has(basis);
      if (!off) {
        workingHalves += 2;
        bookedHalves += Number(am) + Number(pm);
      }
      return { day, am, pm, off };
    });
    const bookedPence = startingThisWeek
      .filter((row) => row.partyId === partyId)
      .reduce((sum, row) => sum + (priceOf.get(row.jobId) ?? 0), 0);
    byHandyman.set(partyId, { days, bookedHalves, workingHalves, bookedPence });
  }
  return {
    byHandyman,
    bookedPence: startingThisWeek.reduce((sum, row) => sum + (priceOf.get(row.jobId) ?? 0), 0),
  };
}

const percentOf = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((100 * part) / whole) : null;

/**
 * The jobs whose customer has waited on the handyman past the nudge limit: his Messages tab's own
 * test (her message, or a call the office took for him, is the last thing on the thread since he
 * was given the job), read for each job he holds.
 */
export async function waitingOnHandymen(
  scope: BusinessScope,
  live: readonly LiveJob[],
  now: Date,
): Promise<Map<string, string>> {
  const waiting = new Map<string, string>();
  for (const job of live) {
    if (!job.lead) continue;
    const thread = await readHandymanThread(scope, {
      jobId: job.jobId,
      partyId: job.lead.partyId,
      desk: false,
      now,
    });
    const last = thread?.messages
      .filter((message) => message.status !== 'pending' && (!message.call || message.office))
      .at(-1);
    if (!last || !(last.from === 'customer' || last.office)) continue;
    const since = Date.parse(last.at);
    if (since < job.lead.assignedAt.getTime()) continue;
    if (now.getTime() - since >= HOME_NUDGE_AFTER_MINUTES * 60_000) waiting.set(job.jobId, last.at);
  }
  return waiting;
}

/** The handymen each job has been offered to already. */
async function offeredTo(scope: BusinessScope, jobIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (!jobIds.length) return out;
  const rows = await scope.tx
    .select({ jobId: offers.jobId, partyId: offers.contractorPartyId })
    .from(offers)
    .where(and(eq(offers.businessId, scope.businessId), inArray(offers.jobId, [...jobIds])));
  for (const row of rows) out.set(row.jobId, (out.get(row.jobId) ?? new Set()).add(row.partyId));
  return out;
}

const DONE_KIND: Record<(typeof DONE_TYPES)[number], HomeDoneKind> = {
  'casefile.marked_scoped': 'scoped',
  'quote.version_drafted': 'quote_drafted',
  'quote.version_approved': 'quote_sent',
  'offer.made': 'offered',
  'booking.confirmed': 'booked',
  'turn.recorded': 'chased',
};

const STEP_KIND: Record<ProgressStep, HomeDoneKind> = {
  on_my_way: 'set_off',
  arrived: 'arrived',
  complete: 'finished',
};

/** One thing that happened, before the job it is about is read. */
interface Happening {
  id: string;
  seq: number;
  at: Date;
  kind: HomeDoneKind;
  jobId: string | null;
  /** Set on a customer's message or call. */
  customerPartyId: string | null;
  handymanPartyId: string | null;
  sure?: number;
}

/** One source of the latest list. `from` is its oldest row's place when its limit cut it short. */
interface Source {
  happenings: Happening[];
  from: number | null;
}

const cutAt = (rows: readonly { seq: number }[], limit: number): number | null =>
  rows.length === limit ? rows.at(-1)!.seq : null;

const field = (payload: unknown, key: string): string | null => {
  const value = (payload as Record<string, unknown> | null)?.[key];
  return typeof value === 'string' && isUuid(value) ? value : null;
};

/** The days of the event record the latest list reads. */
const inWindow = (scope: BusinessScope, now: Date) =>
  and(
    eq(events.businessId, scope.businessId),
    gte(events.occurredAt, new Date(now.getTime() - DONE_DAYS * 86_400_000)),
    lt(events.occurredAt, new Date(now.getTime() + 1)),
  );

/** What the system did on its own: events no person's actor wrote. */
async function doneForYou(scope: BusinessScope, now: Date): Promise<Source> {
  // Chosen before the limit: otherwise the desk's many other messages fill it and the list is empty.
  const chases = and(
    sql`${events.payload}->>'direction' = 'outbound'`,
    inArray(sql<string>`${events.payload}->>'sender'`, [...CHASE_SENDERS]),
  );
  // Some rows name no job and are dropped below, so more are read than are shown.
  const limit = HOME_DONE_LIMIT * 4;
  const kept = await scope.tx
    .select({
      id: events.id,
      seq: events.seq,
      type: events.type,
      subject: events.subjectTable,
      subjectId: events.subjectId,
      jobId: events.jobId,
      at: events.occurredAt,
      payload: events.payload,
    })
    .from(events)
    .where(
      and(
        inWindow(scope, now),
        inArray(events.type, [...DONE_TYPES]),
        or(ne(events.type, 'turn.recorded'), chases),
        or(sql`${events.actor} like 'agent:%'`, sql`${events.actor} like 'system:%'`),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(limit);

  // The job each is about: on the event, in its payload, or through the row it names.
  const direct = (row: (typeof kept)[number]) =>
    row.jobId ?? (row.subject === 'jobs' ? row.subjectId : null) ?? field(row.payload, 'jobId');
  const lookups = async <T extends string>(
    subject: T,
    read: (ids: string[]) => Promise<{ id: string; jobId: string | null }[]>,
  ) => {
    const ids = kept.filter((row) => !direct(row) && row.subject === subject).map((row) => row.subjectId);
    return ids.length
      ? new Map((await read([...new Set(ids)])).map((row) => [row.id, row.jobId]))
      : new Map<string, string | null>();
  };
  const viaVersion = await lookups('quote_versions', (ids) =>
    scope.tx
      .select({ id: quoteVersions.id, jobId: quotes.jobId })
      .from(quoteVersions)
      .innerJoin(
        quotes,
        and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
      )
      .where(and(eq(quoteVersions.businessId, scope.businessId), inArray(quoteVersions.id, ids))),
  );
  const viaCase = await lookups('case_files', (ids) =>
    scope.tx
      .select({ id: caseFiles.id, jobId: conversations.jobId })
      .from(caseFiles)
      .innerJoin(
        conversations,
        and(
          eq(conversations.businessId, caseFiles.businessId),
          eq(conversations.id, caseFiles.conversationId),
        ),
      )
      .where(and(eq(caseFiles.businessId, scope.businessId), inArray(caseFiles.id, ids))),
  );
  const viaBooking = await lookups('bookings', (ids) =>
    scope.tx
      .select({ id: bookings.id, jobId: bookings.jobId })
      .from(bookings)
      .where(and(eq(bookings.businessId, scope.businessId), inArray(bookings.id, ids))),
  );
  const viaTurn = await lookups('turns', (ids) =>
    scope.tx
      .select({ id: turns.id, jobId: turns.jobId })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, ids))),
  );
  const jobOf = (row: (typeof kept)[number]): string | null =>
    direct(row) ??
    (row.subject === 'quote_versions'
      ? viaVersion.get(row.subjectId)
      : row.subject === 'case_files'
        ? viaCase.get(row.subjectId)
        : row.subject === 'bookings'
          ? viaBooking.get(row.subjectId)
          : row.subject === 'turns'
            ? viaTurn.get(row.subjectId)
            : null) ??
    null;
  return {
    from: cutAt(kept, limit),
    happenings: kept.flatMap((row): Happening[] => {
      const jobId = jobOf(row);
      return jobId && isUuid(jobId)
        ? [
            {
              id: row.id,
              seq: row.seq,
              at: row.at,
              kind: DONE_KIND[row.type as (typeof DONE_TYPES)[number]],
              jobId,
              customerPartyId: null,
              handymanPartyId: field(row.payload, 'contractorPartyId'),
            },
          ]
        : [];
    }),
  };
}

const isRetiredOffer = ({ kind, reason }: { kind: string; reason: string | null }) =>
  Object.entries(RETIRED_OFFER_CARD_REASONS).some(
    ([of, reasons]) => of === kind && (reasons as readonly (string | null)[]).includes(reason),
  );

/** The cards the system closed because today's rules would not raise them. */
async function closedBySystem(scope: BusinessScope, now: Date): Promise<Source> {
  const { conversations, exceptions } = schema;
  const rows = await scope.tx
    .select({
      id: events.id,
      seq: events.seq,
      at: events.occurredAt,
      actor: events.actor,
      kind: exceptions.kind,
      reason: exceptions.reason,
      jobId: exceptions.jobId,
      conversationJobId: conversations.jobId,
      partyId: conversations.partyId,
    })
    .from(events)
    .innerJoin(
      exceptions,
      and(eq(exceptions.businessId, events.businessId), eq(exceptions.id, events.subjectId)),
    )
    .leftJoin(
      conversations,
      and(
        eq(conversations.businessId, exceptions.businessId),
        eq(conversations.id, exceptions.conversationId),
      ),
    )
    .where(
      and(
        inWindow(scope, now),
        eq(events.type, 'exception.resolved'),
        inArray(events.actor, [RETIRED_CARDS_ACTOR, CALL_CARDS_ACTOR, STRICT_HANDOFFS_ACTOR]),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(HOME_DONE_LIMIT);
  return {
    from: cutAt(rows, HOME_DONE_LIMIT),
    happenings: rows.map((row): Happening => {
      const call = row.actor === CALL_CARDS_ACTOR;
      const handoff = row.actor === STRICT_HANDOFFS_ACTOR;
      return {
        id: row.id,
        seq: row.seq,
        at: row.at,
        kind: handoff
          ? 'handoff_card_closed'
          : call
            ? 'call_card_closed'
            : row.kind === 'message_unsent'
              ? 'notice_card_closed'
              : isRetiredOffer(row)
                ? 'offer_card_closed'
                : 'card_retired',
        jobId: handoff ? (row.jobId ?? row.conversationJobId) : row.jobId,
        // Only a call or hand-over card may name a customer; the others are found by their job.
        customerPartyId: call || handoff ? row.partyId : null,
        handymanPartyId: null,
      };
    }),
  };
}

/** New enquiries, and the handymen setting off, arriving and finishing. */
async function jobSteps(scope: BusinessScope, now: Date): Promise<Source> {
  const rows = await scope.tx
    .select({
      id: events.id,
      seq: events.seq,
      type: events.type,
      actor: events.actor,
      subjectId: events.subjectId,
      at: events.occurredAt,
      payload: events.payload,
    })
    .from(events)
    .where(
      and(
        inWindow(scope, now),
        or(
          and(eq(events.type, 'job.created'), sql`${events.payload}->>'stage' = 'enquiry'`),
          eq(events.type, 'job.progress_reported'),
        ),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(HOME_DONE_LIMIT);
  return {
    from: cutAt(rows, HOME_DONE_LIMIT),
    happenings: rows.map((row): Happening => {
      const step = row.type === 'job.progress_reported' ? (row.payload as { step: ProgressStep }).step : null;
      const by = step && row.actor.startsWith('party:') ? row.actor.slice('party:'.length) : null;
      return {
        id: row.id,
        seq: row.seq,
        at: row.at,
        kind: step ? STEP_KIND[step] : 'enquiry',
        jobId: row.subjectId,
        customerPartyId: null,
        handymanPartyId: by,
      };
    }),
  };
}

/** The stops the desk honoured on its own: each reading that took a conversation for a sure stop. */
async function stopsHonoured(scope: BusinessScope, now: Date): Promise<Source> {
  const rows = await scope.tx
    .select({
      id: events.id,
      seq: events.seq,
      at: events.occurredAt,
      jobId: turns.jobId,
      conversationJobId: conversations.jobId,
      partyId: conversations.partyId,
    })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        inWindow(scope, now),
        eq(events.type, 'router.decided'),
        sql`${events.payload}->>'action' = 'communication.classified'`,
        sql`${events.payload}->'arguments'->>'previousControl' is not null`,
      ),
    )
    .orderBy(desc(events.seq))
    .limit(HOME_DONE_LIMIT);
  return {
    from: cutAt(rows, HOME_DONE_LIMIT),
    happenings: rows.map((row): Happening => ({
      id: row.id,
      seq: row.seq,
      at: row.at,
      kind: 'stop_honoured',
      jobId: row.jobId ?? row.conversationJobId,
      customerPartyId: row.partyId,
      handymanPartyId: null,
    })),
  };
}

/**
 * The customers' messages and calls. Those in a row on one conversation, with nothing sent between,
 * are one item at the newest, merged before the limit so one burst cannot fill the list.
 *
 * The events are ranked on their own and only the rows kept are looked up: joined into the ranking, a
 * planner short of statistics read every turn again for each event.
 */
async function customersWriting(
  scope: BusinessScope,
  now: Date,
  handymen: readonly string[],
): Promise<Source> {
  const theirs = handymen.length
    ? await scope.tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(eq(conversations.businessId, scope.businessId), inArray(conversations.partyId, [...handymen])),
        )
    : [];
  const kind = sql`case
    when ${events.payload}->>'direction' <> 'inbound' then 'sent'
    when ${events.payload}->>'channel' = 'call' then 'customer_called'
    else 'customer_wrote' end`;
  const conversation = sql<string>`${events.payload}->>'conversationId'`;
  const runs = scope.tx
    .select({
      id: events.id,
      seq: events.seq,
      at: events.occurredAt,
      turnId: events.subjectId,
      kind: sql<'customer_wrote' | 'customer_called' | 'sent'>`${kind}`.as('kind'),
      following: sql<
        string | null
      >`lead(${kind}) over (partition by ${conversation} order by ${events.seq})`.as('following'),
    })
    .from(events)
    .where(
      and(
        inWindow(scope, now),
        eq(events.type, 'turn.recorded'),
        theirs.length
          ? notInArray(
              conversation,
              theirs.map((row) => row.id),
            )
          : undefined,
      ),
    )
    .as('runs');
  const rows = await scope.tx
    .select()
    .from(runs)
    .where(and(ne(runs.kind, 'sent'), sql`${runs.following} is distinct from ${runs.kind}`))
    .orderBy(desc(runs.seq))
    .limit(HOME_DONE_LIMIT);
  const kept = rows.length
    ? await scope.tx
        .select({ id: turns.id, jobId: turns.jobId, conversationId: turns.conversationId })
        .from(turns)
        .where(
          and(
            eq(turns.businessId, scope.businessId),
            inArray(
              turns.id,
              rows.map((row) => row.turnId),
            ),
          ),
        )
    : [];
  const about = kept.length
    ? await scope.tx
        .select({ id: conversations.id, jobId: conversations.jobId, partyId: conversations.partyId })
        .from(conversations)
        .where(
          and(
            eq(conversations.businessId, scope.businessId),
            inArray(conversations.id, [...new Set(kept.map((turn) => turn.conversationId))]),
          ),
        )
    : [];
  const turnOfId = new Map(kept.map((turn) => [turn.id, turn]));
  const conversationOfId = new Map(about.map((row) => [row.id, row]));
  return {
    from: cutAt(rows, HOME_DONE_LIMIT),
    happenings: rows.map((row): Happening => {
      const turn = turnOfId.get(row.turnId)!;
      const on = conversationOfId.get(turn.conversationId)!;
      return {
        id: row.id,
        seq: row.seq,
        at: row.at,
        kind: row.kind as HomeDoneKind,
        jobId: turn.jobId ?? on.jobId,
        customerPartyId: on.partyId,
        handymanPartyId: null,
      };
    }),
  };
}

/** What the desk tagged as spam, and what was unticked. */
async function spamSteps(scope: BusinessScope, now: Date): Promise<Source> {
  const { spamTags } = schema;
  const rows = await scope.tx
    .select({
      id: events.id,
      seq: events.seq,
      at: events.occurredAt,
      type: events.type,
      actor: events.actor,
      partyId: spamTags.partyId,
      sure: spamTags.confidence,
    })
    .from(events)
    .innerJoin(spamTags, and(eq(spamTags.businessId, events.businessId), eq(spamTags.id, events.subjectId)))
    .where(and(inWindow(scope, now), inArray(events.type, ['spam_tag.added', 'spam_tag.removed'])))
    .orderBy(desc(events.seq))
    .limit(HOME_DONE_LIMIT);
  return {
    from: cutAt(rows, HOME_DONE_LIMIT),
    happenings: rows
      // A person's own tag is theirs to know about; the desk's is what this list tells them.
      .filter((row) => row.type === 'spam_tag.removed' || row.actor.startsWith('agent:'))
      .map((row): Happening => {
        const tagged = row.type === 'spam_tag.added';
        return {
          id: row.id,
          seq: row.seq,
          at: row.at,
          kind: tagged ? 'spam_tagged' : 'spam_unticked',
          jobId: null,
          customerPartyId: row.partyId,
          handymanPartyId: null,
          ...(tagged && row.sure !== null ? { sure: row.sure } : {}),
        };
      }),
  };
}

/**
 * What happened in the last week, newest first, and how far back the answer goes when the limit cut
 * it short. A source that was cut says nothing about what is older than its oldest row, so nothing
 * older is shown from any other.
 */
async function latestOf(
  scope: BusinessScope,
  now: Date,
  names: ReadonlyMap<string, string>,
): Promise<{ done: HomeDone[]; doneSince: string | null }> {
  const sources = [
    await doneForYou(scope, now),
    await closedBySystem(scope, now),
    await jobSteps(scope, now),
    await stopsHonoured(scope, now),
    await spamSteps(scope, now),
    await customersWriting(scope, now, [...names.keys()]),
  ];
  const cuts = sources.flatMap((source) => (source.from === null ? [] : [source.from]));
  const floor = cuts.length ? Math.max(...cuts) : null;
  const whole = sources
    .flatMap((source) => source.happenings)
    .filter((one) => floor === null || one.seq >= floor);
  const facts = await jobFacts(
    scope,
    whole.flatMap((one) => (one.jobId ? [one.jobId] : [])),
  );
  const placed = whole
    .filter((one) => !one.jobId || facts.has(one.jobId))
    .sort((a, b) => b.at.getTime() - a.at.getTime() || b.seq - a.seq);
  const shown = placed.slice(0, HOME_DONE_LIMIT);
  const jobIds = [...new Set(shown.flatMap((one) => (one.jobId ? [one.jobId] : [])))];
  const jobCustomers = new Map(
    jobIds.length
      ? (
          await scope.tx
            .select({ id: jobs.id, customer: jobs.customerPartyId })
            .from(jobs)
            .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, jobIds)))
        ).map((row) => [row.id, row.customer])
      : [],
  );
  const customerOf = (one: Happening) =>
    one.customerPartyId ?? (one.jobId ? (jobCustomers.get(one.jobId) ?? null) : null);
  // What a tagged sender writes is kept and left alone: the list says so, not that they await a reply.
  const taggedSince = new Map(
    (await liveSpamTags(scope)).map((tag) => [tag.partyId, tag.taggedAt.getTime()]),
  );
  const kindOf = (one: Happening): HomeDoneKind => {
    const since = one.customerPartyId ? taggedSince.get(one.customerPartyId) : undefined;
    return (one.kind === 'customer_wrote' || one.kind === 'customer_called') &&
      since !== undefined &&
      one.at.getTime() > since
      ? 'spam_ignored'
      : one.kind;
  };
  const customerIds = [...new Set(shown.flatMap((one) => customerOf(one) ?? []))];
  const customerNames = customerIds.length
    ? new Map(
        (
          await scope.tx
            .select({ id: parties.id, name: parties.displayName })
            .from(parties)
            .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, customerIds)))
        ).map((row) => [row.id, row.name]),
      )
    : new Map<string, string>();
  return {
    done: shown.map((one): HomeDone => {
      const job = one.jobId ? facts.get(one.jobId)! : null;
      const customer = customerOf(one);
      return {
        id: one.id,
        at: one.at.toISOString(),
        kind: kindOf(one),
        ...(one.sure !== undefined ? { sure: one.sure } : {}),
        jobId: one.jobId,
        ...(customer ? { customerPartyId: customer } : {}),
        ...(customer && customerNames.get(customer) ? { customerName: customerNames.get(customer)! } : {}),
        title: job?.title ?? 'No job yet',
        district: job?.district ?? null,
        handymanName: one.handymanPartyId ? (names.get(one.handymanPartyId) ?? null) : null,
      };
    }),
    doneSince:
      floor !== null || placed.length > shown.length ? (shown.at(-1)?.at.toISOString() ?? null) : null,
  };
}

interface Talk {
  lastOut: Date | null;
  /** When the customer's first word since `lastOut` came. */
  unanswered: Date | null;
  /** The customer has written or rung. */
  heard: boolean;
}

/**
 * What each job and its own contact (on a tenant's repair, the tenant) last said to each other: a
 * handyman's thread on the job says nothing about them, and a call out or an unsent message answers
 * nothing they wrote. Folded here from two single-table reads, because as one join a planner short of
 * statistics read every turn again for each job.
 */
async function jobTalk(scope: BusinessScope, live: readonly LiveJob[]): Promise<Map<string, Talk>> {
  const theirs = await scope.tx
    .select({ id: conversations.id, jobId: conversations.jobId, partyId: conversations.partyId })
    .from(conversations)
    .where(
      and(
        eq(conversations.businessId, scope.businessId),
        inArray(conversations.partyId, [...new Set(live.map((job) => job.customerPartyId))]),
      ),
    );
  const said = theirs.length
    ? await scope.tx
        .select({
          conversationId: turns.conversationId,
          jobId: turns.jobId,
          direction: turns.direction,
          channel: turns.channel,
          status: turns.status,
          at: turns.occurredAt,
        })
        .from(turns)
        .where(
          and(
            eq(turns.businessId, scope.businessId),
            inArray(
              turns.conversationId,
              theirs.map((row) => row.id),
            ),
          ),
        )
        .orderBy(asc(turns.occurredAt))
    : [];
  const conversationOfId = new Map(theirs.map((row) => [row.id, row]));
  const customerOf = new Map(live.map((job) => [job.jobId, job.customerPartyId]));
  const talk = new Map<string, Talk>();
  for (const turn of said) {
    const on = conversationOfId.get(turn.conversationId)!;
    const jobId = turn.jobId ?? on.jobId;
    if (!jobId || customerOf.get(jobId) !== on.partyId) continue;
    const so = talk.get(jobId) ?? { lastOut: null, unanswered: null, heard: false };
    talk.set(jobId, so);
    if (turn.direction === 'inbound') {
      so.heard = true;
      if (!so.unanswered && (!so.lastOut || turn.at > so.lastOut)) so.unanswered = turn.at;
    } else if (turn.channel !== 'call' && turn.status !== 'pending' && turn.status !== 'failed') {
      so.lastOut = turn.at;
      so.unanswered = null;
    }
  }
  return talk;
}

/** What each live job's record says about waiting, each read once for all of them. */
async function jobClocks(
  scope: BusinessScope,
  live: readonly LiveJob[],
  now: Date,
): Promise<{ lastAt: Map<string, Date>; talk: Map<string, Talk>; paid: Set<string> }> {
  if (!live.length) return { lastAt: new Map(), talk: new Map(), paid: new Set() };
  const ids = live.map((job) => job.jobId);
  const newest = await scope.tx
    .select({ jobId: events.jobId, at: max(events.occurredAt) })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.jobId, ids),
        lt(events.occurredAt, new Date(now.getTime() + 1)),
      ),
    )
    .groupBy(events.jobId);
  const talk = await jobTalk(scope, live);
  const taken = await scope.tx
    .selectDistinct({ jobId: payments.jobId })
    .from(payments)
    .where(and(eq(payments.businessId, scope.businessId), inArray(payments.jobId, ids)));
  return {
    lastAt: new Map(newest.flatMap((row) => (row.jobId && row.at ? [[row.jobId, row.at]] : []))),
    talk,
    paid: new Set(taken.map((row) => row.jobId)),
  };
}

const flagRank = (flag: HomeFlag | null) => (flag?.tone === 'red' ? 0 : flag?.tone === 'amber' ? 1 : 2);

/** Red first, then amber, then booked soonest, then by title. */
const byFlagThenDay = (a: HomeCustomer, b: HomeCustomer) =>
  flagRank(a.flag) - flagRank(b.flag) ||
  (a.bookedDay ?? '9999').localeCompare(b.bookedDay ?? '9999') ||
  a.title.localeCompare(b.title) ||
  a.jobId.localeCompare(b.jobId);

/** How far each live job's quote has got: none yet, drafted and not sent, or sent to the customer. */
async function quoteStates(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, QuoteProgress>> {
  const versions = await loadCurrentQuoteVersions(scope, jobIds);
  const sent = await quoteLinksWereSent(
    scope,
    [...versions.values()].filter((version) => version.status === 'approved').map((version) => version.id),
  );
  return new Map(
    [...versions].map(([jobId, version]) => [
      jobId,
      sent.has(version.id)
        ? 'sent'
        : version.status === 'approved' && version.createdBy === FROM_OLD_APP
          ? 'old_app'
          : 'drafted',
    ]),
  );
}

/**
 * The segment a live job is on, as a fixed rule over its rows (`FLOW_STAGES`). A booked job that is
 * not done is on Booked when its booking falls this week or earlier, and on no segment when it is
 * all in a later week.
 */
function stageOf(
  job: LiveJob,
  quote: QuoteProgress | undefined,
  heard: boolean,
  week: readonly string[],
): FlowStage | null {
  if (BOOKED_STAGES.has(job.stage) || job.bookedDays.length)
    return job.bookedDays.some((day) => day <= week.at(-1)!) ? 'booked' : null;
  if (quote === 'old_app' && !heard) return null;
  if (quote === 'sent') return 'sent';
  if (quote === 'drafted') return 'quote';
  return job.stage === 'enquiry' ? 'new' : 'chatting';
}

/** Whose move it is: Ben's when it is stuck, else the stage says. `asked`: the desk wrote last. */
function turnOf(stage: FlowStage, stuck: boolean, held: boolean, offered: boolean, asked: boolean): HomeTurn {
  if (stuck) return 'you';
  switch (stage) {
    case 'new':
      return 'desk';
    case 'chatting':
      return held ? 'handyman' : asked ? 'customer' : 'desk';
    case 'quote':
      return held || offered ? 'handyman' : 'desk';
    case 'sent':
      return 'customer';
    case 'booked':
      return 'handyman';
  }
}

/** The unbooked quotes gone quiet in the days one is watched for, newest quote first. */
async function quietQuotesOf(
  scope: BusinessScope,
  now: Date,
  live: ReadonlyMap<string, LiveJob>,
): Promise<HomeQuietQuote[]> {
  const recent = await unbookedQuotesSent(scope, {
    from: new Date(now.getTime() - QUOTE_QUIET_WATCH_DAYS * 86_400_000 + 1),
    until: new Date(now.getTime() + 1),
  });
  const out: HomeQuietQuote[] = [];
  for (const quote of recent) {
    const job = live.get(quote.jobId);
    if (!job) continue;
    const { quiet, followUps } = await quoteQuietness(scope, quote, now);
    if (!quiet) continue;
    out.push({
      jobId: quote.jobId,
      title: job.title,
      district: job.district,
      quotedAt: quote.sentAt.toISOString(),
      reach: quote.reach,
      stop: quote.stop,
      followUps,
    });
  }
  return out;
}

export async function deskHome(
  scope: BusinessScope,
  now: Date,
  extras: readonly ExceptionSource[] = [],
): Promise<DeskHomeView> {
  const { day, dayStart, week } = calendar(now);
  const queue = await exceptionsQueue(scope, now, extras);
  const handymen = await loadHandymen(scope);
  const names = new Map(handymen.map((handyman) => [handyman.partyId, handyman.name]));
  const live = await liveJobs(scope, day);
  const liveById = new Map(live.map((job) => [job.jobId, job]));
  const { byHandyman, bookedPence } = await weeks(
    scope,
    handymen.map((handyman) => handyman.partyId),
    week,
    now,
  );
  const percentOfHandyman = (partyId: string) => {
    const week = byHandyman.get(partyId);
    return week ? percentOf(week.bookedHalves, week.workingHalves) : null;
  };

  // The queue, split: watches, the offers that ran out (a one-tap yes), and the rest (his judgement).
  // A note is none of these: it asks nothing of him.
  const watches = queue.items.filter((item) => isWatchItem({ kind: item.kind, reason: reasonOf(item) }));
  const decided = queue.items.filter((item) => !watches.includes(item) && !isNoteItem(item));
  const ranOut = decided.filter(
    (item): item is Extract<ExceptionItem, { kind: 'unassigned' }> =>
      item.kind === 'unassigned' && item.assignee === 'desk' && item.job !== null,
  );
  const judged = decided.filter((item) => !ranOut.includes(item as never));
  const offered = await offeredTo(
    scope,
    ranOut.map((item) => item.job!.jobId),
  );
  const facts = await jobFacts(
    scope,
    decided.flatMap((item) => (item.job && !liveById.has(item.job.jobId) ? [item.job.jobId] : [])),
  );
  const districtOfJob = (jobId: string | undefined) =>
    jobId ? (liveById.get(jobId)?.district ?? facts.get(jobId)?.district ?? null) : null;

  // The emptiest week among those not offered it yet; nobody who works no day this week.
  const roomiest = (jobId: string) =>
    handymen
      .filter((handyman) => !offered.get(jobId)?.has(handyman.partyId))
      .map((handyman) => ({ handyman, percent: percentOfHandyman(handyman.partyId) }))
      .filter((entry) => entry.percent !== null)
      .sort((a, b) => a.percent! - b.percent! || a.handyman.name.localeCompare(b.handyman.name))[0]
      ?.handyman ?? null;

  const waiting = await waitingOnHandymen(scope, live, now);
  const proposals: HomeProposal[] = [
    ...ranOut.map((item): HomeProposal => {
      const giveTo = roomiest(item.job!.jobId);
      return {
        kind: 'offer_again',
        exceptionId: item.id,
        jobId: item.job!.jobId,
        title: item.job!.title,
        district: districtOfJob(item.job!.jobId),
        reason: item.reason,
        since: item.since,
        giveTo: giveTo ? { partyId: giveTo.partyId, name: giveTo.name } : null,
      };
    }),
    ...[...waiting].flatMap(([jobId, since]): HomeProposal[] => {
      const job = liveById.get(jobId)!;
      const name = job.lead ? names.get(job.lead.partyId) : undefined;
      return job.lead && name
        ? [
            {
              kind: 'nudge',
              jobId,
              title: job.title,
              district: job.district,
              handyman: { partyId: job.lead.partyId, name },
              waitingSince: since,
            },
          ]
        : [];
    }),
  ];

  const judgement: HomeJudgement[] = judged.map((item) => ({
    exceptionId: item.id,
    kind: item.kind,
    reason: reasonOf(item),
    jobId: item.job?.jobId ?? null,
    title: exceptionTitle(item) ?? 'No job yet',
    district: districtOfJob(item.job?.jobId),
    since: item.since,
    assignee: item.assignee,
  }));

  const quietQuotes = await quietQuotesOf(scope, now, liveById);
  const rings: HomeRing[] = [];
  for (const item of await ringList(scope, now)) {
    const context = await ringContext(scope, item, now);
    rings.push({
      versionId: item.versionId,
      jobId: item.jobId,
      conversationId: item.conversationId,
      title: item.title,
      totalPence: item.totalPence,
      reach: item.reach,
      quotedAt: item.quotedAt.toISOString(),
      dueAt: item.state.dueAt.toISOString(),
      spoke: item.spoke,
      ...context,
    });
  }
  const callbacks: HomeCallback[] = (await callbackList(scope, now)).map((item) => ({
    conversationId: item.conversationId,
    jobId: item.jobId,
    who: item.who,
    owedAt: item.owedAt.toISOString(),
    call: item.call,
    chat: item.chat,
  }));
  const quiet = new Set(quietQuotes.map((quote) => quote.jobId));

  // Each live job's flag: its most urgent queue item in red, else a watch in amber.
  const flagOf = (jobId: string): HomeFlag | null => {
    const red = decided.find((item) => item.job?.jobId === jobId);
    if (red) return { tone: 'red', kind: red.kind, exceptionId: red.id };
    const watched = watches.find((item) => item.job?.jobId === jobId);
    if (watched)
      return {
        tone: 'amber',
        watch: watched.kind === 'unassigned' ? 'awaiting_handyman_days' : 'late_start',
      };
    if (waiting.has(jobId)) return { tone: 'amber', watch: 'customer_waiting' };
    if (quiet.has(jobId)) return { tone: 'amber', watch: 'quote_quiet' };
    return null;
  };
  const rowOf = (job: LiveJob): HomeCustomer => ({
    jobId: job.jobId,
    title: job.title,
    district: job.district,
    stage: job.stage,
    progress: job.progress,
    bookedDay: job.bookedDay,
    flag: flagOf(job.jobId),
  });

  const team: HomeHandyman[] = handymen.map((handyman) => {
    const week = byHandyman.get(handyman.partyId)!;
    return {
      partyId: handyman.partyId,
      name: handyman.name,
      week: week.days,
      bookedPercent: percentOf(week.bookedHalves, week.workingHalves),
      bookedPence: week.bookedPence,
      customers: live
        .filter((job) => job.lead?.partyId === handyman.partyId)
        .map(rowOf)
        .sort(byFlagThenDay),
    };
  });
  const count = (card: HomeHandyman, tone: 'red' | 'amber') =>
    card.customers.filter((row) => row.flag?.tone === tone).length;
  team.sort(
    (a, b) =>
      count(b, 'red') - count(a, 'red') ||
      count(b, 'amber') - count(a, 'amber') ||
      (b.bookedPercent ?? -1) - (a.bookedPercent ?? -1) ||
      a.name.localeCompare(b.name) ||
      a.partyId.localeCompare(b.partyId),
  );
  const held = new Set(handymen.map((handyman) => handyman.partyId));
  const unheld = live
    .filter((job) => !job.lead || !held.has(job.lead.partyId))
    .map(rowOf)
    .sort(byFlagThenDay);

  // The flow bar: each live job on its stage, stuck when it is on Ben's list.
  const stuckJobs = new Set([
    ...proposals.map((proposal) => proposal.jobId),
    ...judgement.flatMap((item) => (item.assignee === 'desk' && item.jobId ? [item.jobId] : [])),
  ]);
  const quotesOf = await quoteStates(
    scope,
    live.map((job) => job.jobId),
  );
  const openOffers = live.length
    ? new Set(
        (
          await scope.tx
            .select({ jobId: offers.jobId })
            .from(offers)
            .where(
              and(
                eq(offers.businessId, scope.businessId),
                inArray(
                  offers.jobId,
                  live.map((job) => job.jobId),
                ),
                isNull(offers.response),
              ),
            )
        ).map((row) => row.jobId),
      )
    : new Set<string>();
  const clocks = await jobClocks(scope, live, now);
  const flow: HomeFlowSegment[] = FLOW_STAGES.map((stage) => ({ stage, count: 0, stuck: 0, jobs: [] }));
  for (const job of live) {
    const talk = clocks.talk.get(job.jobId);
    const stage = stageOf(job, quotesOf.get(job.jobId), !!talk?.heard, week);
    if (!stage) continue;
    const stuck = stuckJobs.has(job.jobId);
    const holder = job.lead ? (names.get(job.lead.partyId) ?? null) : null;
    const asked = !!talk?.lastOut && !talk.unanswered;
    const turn = turnOf(stage, stuck, holder !== null, openOffers.has(job.jobId), asked);
    const since =
      stage === 'booked'
        ? null
        : turn === 'customer'
          ? (talk?.lastOut ?? job.createdAt)
          : stage === 'quote'
            ? (job.lead?.assignedAt ?? job.createdAt)
            : (talk?.unanswered ?? job.lead?.assignedAt ?? job.createdAt);
    const lastAt = clocks.lastAt.get(job.jobId);
    const row: HomeFlowJob = {
      jobId: job.jobId,
      title: job.title,
      district: job.district,
      holder,
      turn,
      stuck,
      ...(since ? { waitingSince: since.toISOString() } : {}),
      ...(lastAt ? { lastAt: lastAt.toISOString() } : {}),
      paid: clocks.paid.has(job.jobId),
    };
    const segment = flow[FLOW_STAGES.indexOf(stage)]!;
    segment.count += 1;
    segment.stuck += Number(stuck);
    segment.jobs.push(row);
  }
  for (const segment of flow)
    segment.jobs.sort(
      (a, b) =>
        Number(b.stuck) - Number(a.stuck) || a.title.localeCompare(b.title) || a.jobId.localeCompare(b.jobId),
    );

  const enquiriesToday = (
    await scope.tx
      .select({ jobId: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), gte(jobs.createdAt, dayStart)))
  ).length;

  const totals = [...byHandyman.values()].reduce(
    (sum, week) => ({ booked: sum.booked + week.bookedHalves, working: sum.working + week.workingHalves }),
    { booked: 0, working: 0 },
  );
  const weekBookedPercent = percentOf(totals.booked, totals.working);
  const needsYou = proposals.length + judgement.filter((item) => item.assignee === 'desk').length;

  return {
    at: now.toISOString(),
    day,
    week,
    flow,
    pipeline: await pipelineOf(scope, now, {
      live,
      quotes: quotesOf,
      cards: decided,
      names,
      weekEnd: week.at(-1)!,
    }),
    numbers: {
      needsYou,
      enquiriesToday,
      weekBookedPercent,
      bookedThisWeekPence: bookedPence,
    },
    proposals,
    judgement,
    quietQuotes,
    rings,
    callbacks,
    ...(await latestOf(scope, now, names)),
    team,
    unheld,
  };
}
