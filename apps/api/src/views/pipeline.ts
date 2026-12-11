/**
 * The Pipeline tab's cards, part of Ben's home (`./home.ts`): every live job from first contact to
 * booked, and a call that has no job yet, each in one place (`PIPELINE_PLACES`). A fixed rule over
 * the rows: it reads the jobs' messages in one grouped read and the incoming calls in another, and
 * decides and sends nothing. What leaves here about a customer is a job's title and its postcode
 * district.
 */
import { callUnderWay } from '@handy-os/comms';
import {
  PIPELINE_CALL_ENDED_MINUTES,
  PIPELINE_PLACES,
  PIPELINE_UNSTOPPING_REASONS,
  completionCheckFaceOf,
  type BridgeStatus,
  type Channel,
  type DiarySlot,
  type ExceptionItem,
  type JobStage,
  type PipelineCard,
  type PipelinePlace,
  type PipelineStanding,
  type ProgressStep,
} from '@handy-os/contracts';
import { jobContactPartyId, schema, type BusinessScope } from '@handy-os/db';
import { can, loadPrincipal } from '@handy-os/identity';
import { and, eq, gte, inArray, isNull, max, min, or, sql } from 'drizzle-orm';

const { bridgeCalls, conversations, jobs, turns } = schema;

/** The stages a job is out on its booked visit in, or waiting for it. */
export const BOOKED_STAGES: ReadonlySet<JobStage> = new Set(['scheduled', 'in_progress', 'verifying']);

export const reasonOf = (item: ExceptionItem): string | null =>
  'reason' in item && typeof item.reason === 'string' ? item.reason : null;

/** The cards that are about a call itself: one keeps a call with no job under Calls in. */
const CALL_CARD_REASONS: ReadonlySet<string> = new Set([
  'call_back_now',
  'call_task',
  'callback_booked',
  'withheld_call',
  'call_fit_uncertain',
  'call_not_fit',
]);
const OPEN_BRIDGES: BridgeStatus[] = ['ringing_assignee', 'ringing_business', 'connecting', 'connected'];
const MISSED: ReadonlySet<BridgeStatus> = new Set(['missed', 'assignee_missed', 'refused', 'failed']);

export interface PipelineJob {
  jobId: string;
  title: string;
  district: string | null;
  stage: JobStage;
  progress: ProgressStep | null;
  createdAt: Date;
  lead: { partyId: string } | null;
  bookedDay: string | null;
  bookedSlot: DiarySlot | null;
  bookedDays: string[];
}

interface Thread {
  conversationIds: string[];
  firstChannel: Channel;
  firstAt: Date;
  lastAt: Date;
  lastDirection: 'inbound' | 'outbound' | null;
  /** Something other than the call bridge's own text has gone to the customer. */
  answered: boolean;
  /** The customer has written, and not only rung. */
  written: boolean;
  /** The customer has written or rung. */
  heard: boolean;
  personHolds: boolean;
}

/** How far a job's quote has got. `old_app`: its price moved over, and the old app sent it. */
export type QuoteProgress = 'drafted' | 'sent' | 'old_app';

/** Each job's messages and calls with its own contact (`jobContactPartyId`), summed up in one read. */
async function threadsOf(scope: BusinessScope, jobIds: string[]): Promise<Map<string, Thread>> {
  if (!jobIds.length) return new Map();
  const went = sql`${turns.status} not in ('pending', 'failed')`;
  const rows = await scope.tx
    .select({
      jobId: turns.jobId,
      conversationIds: sql<string[]>`array_agg(distinct ${turns.conversationId})`,
      firstChannel: sql<Channel>`(array_agg(${turns.channel} order by ${turns.occurredAt}, ${turns.id}))[1]`,
      firstAt: min(turns.occurredAt),
      lastAt: max(turns.occurredAt),
      lastDirection: sql<
        'inbound' | 'outbound' | null
      >`(array_agg(${turns.direction} order by ${turns.occurredAt} desc, ${turns.id} desc) filter (where ${went}))[1]`,
      answered: sql<boolean>`bool_or(${turns.direction} = 'outbound' and ${went} and ${turns.approver} is distinct from 'system:call_bridge')`,
      written: sql<boolean>`bool_or(${turns.direction} = 'inbound' and ${turns.channel} <> 'call')`,
      heard: sql<boolean>`bool_or(${turns.direction} = 'inbound')`,
      personHolds: sql<boolean>`bool_or(${conversations.humanHoldsThread})`,
    })
    .from(turns)
    .innerJoin(jobs, and(eq(jobs.businessId, turns.businessId), eq(jobs.id, turns.jobId)))
    .innerJoin(
      conversations,
      and(
        eq(conversations.businessId, turns.businessId),
        eq(conversations.id, turns.conversationId),
        eq(conversations.partyId, jobContactPartyId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.jobId, jobIds)))
    .groupBy(turns.jobId);
  return new Map(rows.map((row) => [row.jobId!, { ...row, firstAt: row.firstAt!, lastAt: row.lastAt! }]));
}

type Call = Pick<
  typeof bridgeCalls.$inferSelect,
  'id' | 'jobId' | 'conversationId' | 'customerPartyId' | 'status' | 'occurredAt' | 'updatedAt' | 'endedAt'
>;

/**
 * The incoming calls the pipeline can speak of, newest first, in one read: every one about a live job,
 * and of those with no job the ones ringing, just ended, or still on a card.
 */
async function incomingCalls(
  scope: BusinessScope,
  jobIds: string[],
  carded: string[],
  endedSince: Date,
): Promise<Call[]> {
  const rows = await scope.tx
    .select({
      id: bridgeCalls.id,
      jobId: bridgeCalls.jobId,
      conversationId: bridgeCalls.conversationId,
      customerPartyId: bridgeCalls.customerPartyId,
      status: bridgeCalls.status,
      occurredAt: bridgeCalls.occurredAt,
      updatedAt: bridgeCalls.updatedAt,
      endedAt: bridgeCalls.endedAt,
    })
    .from(bridgeCalls)
    .where(
      and(
        eq(bridgeCalls.businessId, scope.businessId),
        eq(bridgeCalls.direction, 'inbound'),
        or(
          jobIds.length ? inArray(bridgeCalls.jobId, jobIds) : undefined,
          and(
            isNull(bridgeCalls.jobId),
            or(
              inArray(bridgeCalls.status, OPEN_BRIDGES),
              gte(bridgeCalls.updatedAt, endedSince),
              carded.length ? inArray(bridgeCalls.conversationId, carded) : undefined,
            ),
          ),
        ),
      ),
    );
  return rows.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.id.localeCompare(b.id));
}

const liveStanding = (call: Call): PipelineStanding => (call.status === 'connected' ? 'on_call' : 'ringing');
const endedStanding = (call: Call | undefined): PipelineStanding =>
  call && MISSED.has(call.status) ? 'missed_call' : 'call_ended';

interface Position {
  place: PipelinePlace;
  standing: PipelineStanding;
  since: Date | null;
}

/** Where a job stands, holds aside. Null for a job booked only for a later week. */
function positionOf(
  job: PipelineJob,
  quote: QuoteProgress | undefined,
  thread: Thread | undefined,
  lastCall: Call | undefined,
  weekEnd: string,
): Position | null {
  if (BOOKED_STAGES.has(job.stage) || job.bookedDays.length) {
    if (job.bookedDays.length && !job.bookedDays.some((day) => day <= weekEnd)) return null;
    const standing =
      job.stage === 'verifying' || job.progress === 'complete'
        ? 'checking'
        : job.progress === 'arrived'
          ? 'on_site'
          : job.progress === 'on_my_way'
            ? 'on_the_way'
            : 'booked';
    return { place: 'booked', standing, since: null };
  }
  if (job.stage === 'accepted')
    return { place: 'paid', standing: job.lead ? 'needs_day' : 'needs_handyman', since: null };
  // A quote moved over from the old app is not live work here until the customer is heard from.
  if (quote === 'old_app' && !thread?.heard && !lastCall) return null;
  if (quote === 'sent') return { place: 'sent', standing: 'quote_sent', since: null };
  if (quote === 'drafted') return { place: 'pricing', standing: 'quote_drafted', since: null };
  const unanswered = thread ? !thread.answered && !thread.personHolds : job.stage === 'enquiry';
  if (unanswered && thread?.firstChannel === 'call' && !thread.written)
    return {
      place: 'calls',
      standing: endedStanding(lastCall),
      since: lastCall?.occurredAt ?? thread.firstAt,
    };
  // A job that came in by call and has been written on since has moved on.
  if (unanswered && thread?.firstChannel !== 'call')
    return { place: 'messages', standing: 'first_message', since: thread?.firstAt ?? job.createdAt };
  const standing = !thread
    ? 'working_out'
    : thread.personHolds
      ? 'person_has_chat'
      : thread.lastDirection === 'outbound'
        ? 'customer_turn'
        : 'desk_replying';
  return { place: 'chatting', standing, since: thread?.lastAt ?? null };
}

/** Whether Ben's card stops the job it is about until he acts. */
const stops = (item: ExceptionItem): boolean => !PIPELINE_UNSTOPPING_REASONS.includes(reasonOf(item) ?? '');

const holdOf = (item: ExceptionItem): NonNullable<PipelineCard['hold']> => ({
  kind: item.kind,
  reason: reasonOf(item),
  ...(item.kind === 'held' && item.reason === 'completion_validation_failed'
    ? { check: completionCheckFaceOf(item) }
    : {}),
});

export async function pipelineOf(
  scope: BusinessScope,
  now: Date,
  input: {
    live: readonly PipelineJob[];
    quotes: ReadonlyMap<string, QuoteProgress>;
    /** The queue's cards that ask something of somebody, watches left out, most urgent first. */
    cards: readonly ExceptionItem[];
    names: ReadonlyMap<string, string>;
    weekEnd: string;
  },
): Promise<PipelineCard[]> {
  const cards = input.cards.filter((item) => item.assignee === 'desk');
  const jobIds = input.live.map((job) => job.jobId);
  const threads = await threadsOf(scope, jobIds);
  const calls = await incomingCalls(
    scope,
    jobIds,
    cards.flatMap((item) =>
      !item.job && item.conversationId && CALL_CARD_REASONS.has(reasonOf(item) ?? '')
        ? [item.conversationId]
        : [],
    ),
    new Date(now.getTime() - PIPELINE_CALL_ENDED_MINUTES * 60_000),
  );

  const onJobs = input.live.flatMap((job): PipelineCard[] => {
    const thread = threads.get(job.jobId);
    const mine = calls.filter((call) => call.jobId === job.jobId);
    const position = positionOf(job, input.quotes.get(job.jobId), thread, mine[0], input.weekEnd);
    // A card raised on the conversation before its job was named is still about the job.
    const about = cards.filter((item) =>
      item.job
        ? item.job.jobId === job.jobId
        : !!item.conversationId && !!thread?.conversationIds.includes(item.conversationId),
    );
    const held = about.find(stops);
    if (!held && !position) return [];
    const ringing = mine.find((call) => callUnderWay(call, now));
    const standing = ringing ? liveStanding(ringing) : (position?.standing ?? 'booked');
    const since = held ? new Date(held.since) : (ringing?.occurredAt ?? position?.since ?? null);
    return [
      {
        key: job.jobId,
        place: held ? 'on_hold' : position!.place,
        jobId: job.jobId,
        callerPartyId: null,
        exceptionId: (held ?? about[0])?.id ?? null,
        title: job.title,
        district: job.district,
        holder: job.lead ? (input.names.get(job.lead.partyId) ?? null) : null,
        standing,
        since: since?.toISOString() ?? null,
        bookedDay: job.bookedDay,
        slot: job.bookedSlot,
        hold: held ? holdOf(held) : null,
      },
    ];
  });

  // A call with no job yet, one card for each caller: their newest.
  const callers = new Set<string>();
  const alone: PipelineCard[] = [];
  for (const call of calls) {
    const caller = call.customerPartyId;
    if (call.jobId || !caller || callers.has(caller) || input.names.has(caller)) continue;
    const card = cards.find(
      (item) =>
        !item.job &&
        item.conversationId === call.conversationId &&
        CALL_CARD_REASONS.has(reasonOf(item) ?? ''),
    );
    const underWay = callUnderWay(call, now);
    const ended = call.endedAt ?? call.updatedAt;
    if (!underWay && !card && now.getTime() - ended.getTime() >= PIPELINE_CALL_ENDED_MINUTES * 60_000)
      continue;
    callers.add(caller);
    const principal = await loadPrincipal(scope, caller);
    if (principal && (can(principal, 'desk.view_all') || can(principal, 'offers.respond'))) continue;
    alone.push({
      key: `call:${call.id}`,
      place: 'calls',
      jobId: null,
      callerPartyId: caller,
      exceptionId: card?.id ?? null,
      title: 'New caller',
      district: null,
      holder: null,
      standing: underWay ? liveStanding(call) : endedStanding(call),
      since: call.occurredAt.toISOString(),
      bookedDay: null,
      slot: null,
      hold: null,
    });
  }

  return [...alone, ...onJobs].sort(
    (a, b) =>
      PIPELINE_PLACES.indexOf(a.place) - PIPELINE_PLACES.indexOf(b.place) ||
      (a.since ?? a.bookedDay ?? '9999').localeCompare(b.since ?? b.bookedDay ?? '9999') ||
      a.title.localeCompare(b.title) ||
      a.key.localeCompare(b.key),
  );
}
