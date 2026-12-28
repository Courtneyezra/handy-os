/**
 * The founder's week and month, counted from the rows and the event record.
 *
 * A week is the last Monday-to-Sunday that has closed, in London. A job counts at a funnel step only
 * from a record made before that week ended, so the week does not change once it has closed. Each
 * step is counted from its own record, never inferred from a later one: a quote link delivered, the
 * customer's page opened and Book tapped, a checkout paid, a booking confirmed. Only Scoped also
 * reads the job's stages, which sending a quote does not move. A figure this record cannot count is
 * marked unavailable rather than guessed. Reviews and rework are not on record. The refunds are the
 * open ones with the founder: past £250 on the job, or moved there by Ben. Quote sent and the
 * no-media cohort use each job's first successful quote delivery, rather than approval, so failed
 * sends and later versions do not inflate them. The jobs waiting for a handyman are read as they
 * stand now, and the honoured prices over the last seven days: neither is part of a closed week.
 */
import {
  CHANNELS,
  FOUNDER_FUNNEL_STEPS,
  JOB_STAGES,
  ROLES,
  roleGrants,
  type Channel,
  type ExceptionKind,
  type FounderMonth,
  type FounderView,
  type FounderWeek,
  type JobStage,
} from '@handy-os/contracts';
import { ENDED_JOB_STAGES } from '@handy-os/comms';
import { countWaitingGrowthDrafts, readUnsentQuotes } from '@handy-os/orchestration';
import { quoteLinkKeyIn } from './quote-link-sql';
import { schema, type BusinessScope } from '@handy-os/db';
import { readRefundLimit } from '@handy-os/desk';
import { ringWeek } from '@handy-os/quoting';
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  sql,
  aliasedTable,
} from 'drizzle-orm';
import { loadJobs, type JobRecord } from './jobs';
import { customerMediaTimes } from './media';
import { lastClosedMonth, lastClosedWeek, previousMonth, previousWeek, type DateWindow } from './london';

const { events, exceptions, jobClaims, jobs, offers, parties, quoteVersions, quotes, roleAssignments } =
  schema;

/** A job whose record shows only these stages was never taken up for scoping. */
const NOT_SCOPED: ReadonlySet<JobStage> = new Set(['enquiry', 'cancelled', 'not_serviceable']);

type FunnelStep = (typeof FOUNDER_FUNNEL_STEPS)[number];

const isStage = (value: unknown): value is JobStage =>
  typeof value === 'string' && (JOB_STAGES as readonly string[]).includes(value);

const isChannel = (value: unknown): value is Channel =>
  typeof value === 'string' && (CHANNELS as readonly string[]).includes(value);

interface JobRef {
  jobId: string;
  title: string;
}

const unavailable = { available: false as const, count: null, jobs: [], people: [] };

function refs(ids: readonly string[], records: ReadonlyMap<string, JobRecord>): JobRef[] {
  const seen = new Set<string>();
  const out: JobRef[] = [];
  for (const jobId of ids) {
    if (seen.has(jobId)) continue;
    seen.add(jobId);
    const title = records.get(jobId)?.card.title;
    if (title) out.push({ jobId, title });
  }
  return out;
}

function rateOf(numerator: number, denominator: number) {
  return denominator === 0 ? null : numerator / denominator;
}

function medianSeconds(samples: number[]): number | null {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.max(0, Math.round(value));
}

function stageFrom(payload: unknown, key: string): JobStage | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = (payload as Record<string, unknown>)[key];
  return isStage(value) ? value : null;
}

/** The jobs whose stage record shows them taken into scoping, or further, before `end`. */
async function scopedByStage(scope: BusinessScope, jobIds: readonly string[], end: Date): Promise<string[]> {
  if (!jobIds.length) return [];
  const rows = await scope.tx
    .select({ subjectId: events.subjectId, type: events.type, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'jobs'),
        inArray(events.subjectId, [...jobIds]),
        inArray(events.type, ['job.created', 'job.stage_changed']),
        lt(events.occurredAt, end),
      ),
    );
  return rows.flatMap((row) => {
    const stage = stageFrom(row.payload, row.type === 'job.created' ? 'stage' : 'to');
    return stage && !NOT_SCOPED.has(stage) ? [row.subjectId] : [];
  });
}

/** When each job's quote link first went to the customer, for every job where one had before `end`. */
export async function firstQuoteSends(scope: BusinessScope, end: Date): Promise<Map<string, Date>> {
  const delivery = aliasedTable(events, 'quote_delivery');
  const deliveries = await scope.tx
    .select({ jobId: quotes.jobId, at: delivery.occurredAt })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(
      events,
      and(
        eq(events.businessId, quoteVersions.businessId),
        eq(events.type, 'turn.recorded'),
        quoteLinkKeyIn(events.idempotencyKey, sql`${quoteVersions.id}::text`),
      ),
    )
    .innerJoin(
      schema.turns,
      and(eq(schema.turns.businessId, events.businessId), eq(schema.turns.id, events.subjectId)),
    )
    .innerJoin(
      delivery,
      and(
        eq(delivery.businessId, events.businessId),
        eq(delivery.subjectId, events.subjectId),
        inArray(delivery.type, ['turn.sent', 'turn.delivered']),
      ),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        lt(delivery.occurredAt, end),
        inArray(schema.turns.status, ['sent', 'delivered']),
      ),
    );
  const first = new Map<string, Date>();
  for (const row of deliveries) {
    const have = first.get(row.jobId);
    if (!have || row.at < have) first.set(row.jobId, row.at);
  }
  return first;
}

/** The jobs whose customer had opened a version of the quote, and tapped Book on one, before `end`. */
async function quotePageSteps(scope: BusinessScope, jobIds: readonly string[], end: Date) {
  const opened = new Set<string>();
  const tapped = new Set<string>();
  if (!jobIds.length) return { opened, tapped };
  const name = sql<string>`${events.payload} ->> 'name'`;
  const rows = await scope.tx
    .select({ jobId: quotes.jobId, name })
    .from(events)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote_page.interaction'),
        inArray(quotes.jobId, [...jobIds]),
        inArray(name, ['quote_opened', 'book_tapped']),
        lt(events.occurredAt, end),
      ),
    );
  for (const row of rows) (row.name === 'quote_opened' ? opened : tapped).add(row.jobId);
  return { opened, tapped };
}

/** The jobs with a paid checkout, and with a confirmed booking, before `end`. */
async function checkoutSteps(scope: BusinessScope, jobIds: readonly string[], end: Date) {
  const paid = new Set<string>();
  const booked = new Set<string>();
  if (!jobIds.length) return { paid, booked };
  const rows = await scope.tx
    .select({ jobId: events.jobId, type: events.type })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.jobId, [...jobIds]),
        inArray(events.type, ['checkout.paid', 'booking.confirmed']),
        lt(events.occurredAt, end),
      ),
    );
  for (const row of rows) {
    if (row.jobId) (row.type === 'checkout.paid' ? paid : booked).add(row.jobId);
  }
  return { paid, booked };
}

/**
 * The jobs fully paid for in the window, and what touched each before that payment. A job is fully
 * paid when the last thing its invoice did before the window's end was to be paid: added work that
 * reopened a paid invoice leaves it unpaid until the balance is paid, and the cutoff is that final
 * payment, so what happens after it never changes a closed week.
 *
 * A touch is a card raised, a person taking the conversation, or a person's own reply, each read from
 * the event record as it was made. One naming a job belongs to it. One naming only a conversation
 * belongs to the job that conversation was linked to at the time (`conversation.job_linked`), or, before
 * its first link, the job its turns were attributed to, so long as that was done before the job's final
 * payment. A customer's one chat then never lends an earlier job's take-over
 * to a later job, whichever paid first. A job with no touch was nobody's but the system's.
 */
async function paidTouches(scope: BusinessScope, window: DateWindow) {
  const candidates = await scope.tx
    .selectDistinct({ jobId: events.jobId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'invoice.paid'),
        isNotNull(events.jobId),
        gte(events.occurredAt, window.start),
        lt(events.occurredAt, window.end),
      ),
    );
  const candidateIds = candidates.flatMap((row) => (row.jobId ? [row.jobId] : []));
  const touches = new Map<string, FounderWeek['touched'][number]['touches']>();
  if (!candidateIds.length) return { paid: [] as string[], untouched: [] as string[], touches };
  const invoiceEvents = await scope.tx
    .select({
      type: events.type,
      jobId: events.jobId,
      at: events.occurredAt,
      balance: sql<string | null>`${events.payload}->>'balancePence'`,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, ['invoice.paid', 'invoice.extended']),
        inArray(events.jobId, candidateIds),
        lt(events.occurredAt, window.end),
      ),
    )
    .orderBy(asc(events.occurredAt), asc(events.seq));
  const settledAt = new Map<string, Date | null>();
  for (const row of invoiceEvents) {
    if (!row.jobId) continue;
    if (row.type === 'invoice.paid') settledAt.set(row.jobId, row.at);
    else if (Number(row.balance) > 0) settledAt.set(row.jobId, null);
  }
  const cutoff = new Map(
    [...settledAt].flatMap(([jobId, at]) =>
      at && at.getTime() >= window.start.getTime() ? [[jobId, at] as const] : [],
    ),
  );
  const paid = [...cutoff.keys()];
  if (!paid.length) return { paid, untouched: [] as string[], touches };

  // The chats of the paid jobs, from events that are never rewritten: a turn's attribution to a job
  // (`turn.recorded` or `turn.job_attributed` naming it) and the chat's links. A turn moved to another
  // job afterwards is one more attribution, so it never takes a closed week's touch away.
  const attributionTypes = ['turn.recorded', 'turn.job_attributed'];
  const turnLinkTypes = [...attributionTypes, 'turn.job_unattributed'];
  const paidTurns = await scope.tx
    .selectDistinct({ turnId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.type, attributionTypes),
        inArray(events.jobId, paid),
      ),
    );
  const turnChats = paidTurns.length
    ? await scope.tx
        .selectDistinct({ conversationId: schema.turns.conversationId })
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.businessId, scope.businessId),
            inArray(
              schema.turns.id,
              paidTurns.map((row) => row.turnId),
            ),
          ),
        )
    : [];
  const fileLinks = await scope.tx
    .select({ conversationId: schema.caseFiles.conversationId, jobId: schema.caseFiles.jobId })
    .from(schema.caseFiles)
    .where(and(eq(schema.caseFiles.businessId, scope.businessId), inArray(schema.caseFiles.jobId, paid)));
  const ownLinks = await scope.tx
    .selectDistinct({ conversationId: events.subjectId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'conversation.job_linked'),
        inArray(events.jobId, paid),
      ),
    );
  const conversationIds = [
    ...new Set([...turnChats, ...fileLinks, ...ownLinks].map((row) => row.conversationId)),
  ];
  // Every job each of those chats' turns was attributed to, whether or not it was paid, in order.
  const chatTurns = conversationIds.length
    ? await scope.tx
        .select({ id: schema.turns.id, conversationId: schema.turns.conversationId })
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.businessId, scope.businessId),
            inArray(schema.turns.conversationId, conversationIds),
          ),
        )
    : [];
  const chatOfTurn = new Map(chatTurns.map((row) => [row.id, row.conversationId]));
  const attributed = chatTurns.length
    ? await scope.tx
        .select({ turnId: events.subjectId, type: events.type, jobId: events.jobId, at: events.occurredAt })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            inArray(events.type, turnLinkTypes),
            lt(events.occurredAt, window.end),
            inArray(
              events.subjectId,
              chatTurns.map((row) => row.id),
            ),
          ),
        )
        .orderBy(asc(events.occurredAt), asc(events.seq))
    : [];
  // Each turn's links as they were made, a removal as a link to no job. Only what was recorded before
  // the week's end counts, so a link made once it is closed cannot reach back into it.
  const attributions = new Map<string, { turnId: string; jobId: string | null; at: Date }[]>();
  for (const row of attributed) {
    const chat = chatOfTurn.get(row.turnId);
    if (!chat) continue;
    // A turn arrives recorded with no job, which says nothing; only an explicit removal unlinks it.
    if (row.type === 'turn.recorded' && !row.jobId) continue;
    const jobId = row.type === 'turn.job_unattributed' ? null : row.jobId;
    attributions.set(chat, [...(attributions.get(chat) ?? []), { turnId: row.turnId, jobId, at: row.at }]);
  }
  // A conversation is on one job at a time and `conversation.job_linked` records each move, so the
  // job a touch belongs to is the one the chat was on when it happened, however it is linked today.
  const linked = conversationIds.length
    ? await scope.tx
        .select({
          conversationId: events.subjectId,
          jobId: sql<string>`${events.payload}->>'jobId'`,
          at: events.occurredAt,
        })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'conversation.job_linked'),
            lt(events.occurredAt, window.end),
            inArray(events.subjectId, conversationIds),
          ),
        )
        .orderBy(asc(events.occurredAt), asc(events.seq))
    : [];
  const historyOf = new Map<string, { jobId: string; at: Date }[]>();
  for (const row of linked)
    historyOf.set(row.conversationId, [...(historyOf.get(row.conversationId) ?? []), row]);
  const jobAtTime = (conversationId: string, at: Date): string | null => {
    const history = historyOf.get(conversationId);
    const known = history?.filter((row) => row.at.getTime() <= at.getTime()).at(-1);
    if (known) return known.jobId;
    // Before the chat's first recorded link (or with none) it was on the job its turns were attributed
    // to, as of the touch, else the earliest they were: a later job's link or a turn moved afterwards
    // takes nothing from the touch's own job.
    const turned = attributions.get(conversationId) ?? [];
    const latestPerTurn = new Map<string, { jobId: string | null; at: Date }>();
    for (const row of turned) if (row.at.getTime() <= at.getTime()) latestPerTurn.set(row.turnId, row);
    const standing = [...latestPerTurn.values()]
      .filter((row) => row.jobId)
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .at(-1);
    // A turn whose link was removed before the touch leaves it with no job; only a touch that came
    // before every recorded link falls back to the earliest one.
    if (latestPerTurn.size) return standing?.jobId ?? null;
    // The job the chat's earliest evidence points to, whether or not it was paid this week; that job
    // keeps the touch only if the evidence predates its own final payment. A chat first tied to a job once
    // it was paid takes no earlier card with it, and no other job is searched for instead.
    const turnedFirst = turned.find((row) => row.jobId);
    const linkedFirst = history?.[0];
    const first =
      turnedFirst && linkedFirst
        ? linkedFirst.at.getTime() < turnedFirst.at.getTime()
          ? linkedFirst
          : turnedFirst
        : (turnedFirst ?? linkedFirst);
    const settled = first ? cutoff.get(first.jobId!) : undefined;
    return first && settled && first.at.getTime() < settled.getTime() ? first.jobId : null;
  };

  const record = await scope.tx
    .select({
      type: events.type,
      at: events.occurredAt,
      jobId: events.jobId,
      subjectId: events.subjectId,
      payload: events.payload,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        lt(events.occurredAt, window.end),
        or(
          and(
            eq(events.type, 'exception.raised'),
            or(
              inArray(events.jobId, paid),
              inArray(sql`${events.payload}->>'jobId'`, paid),
              conversationIds.length
                ? inArray(sql`${events.payload}->>'conversationId'`, conversationIds)
                : sql`false`,
            ),
          ),
          and(
            eq(events.type, 'human.took_thread'),
            or(
              inArray(events.jobId, paid),
              conversationIds.length ? inArray(events.subjectId, conversationIds) : sql`false`,
            ),
          ),
          and(
            eq(events.type, 'turn.recorded'),
            sql`${events.payload}->>'sender' = 'desk.human_reply'`,
            or(
              inArray(events.jobId, paid),
              conversationIds.length
                ? inArray(sql`${events.payload}->>'conversationId'`, conversationIds)
                : sql`false`,
            ),
          ),
        ),
      ),
    );
  for (const row of record) {
    const field = (key: string) => {
      const value = (row.payload as Record<string, unknown>)[key];
      return typeof value === 'string' ? value : null;
    };
    const conversationId = row.type === 'human.took_thread' ? row.subjectId : field('conversationId');
    const jobId = row.jobId ?? field('jobId') ?? (conversationId ? jobAtTime(conversationId, row.at) : null);
    const settled = jobId ? cutoff.get(jobId) : undefined;
    if (!jobId || !settled || row.at.getTime() >= settled.getTime()) continue;
    const entry: FounderWeek['touched'][number]['touches'][number] =
      row.type === 'exception.raised'
        ? {
            by: 'card',
            why: field('kind') as ExceptionKind,
            ...(field('reason') ? { reason: field('reason')! } : {}),
          }
        : { by: 'person', why: row.type === 'human.took_thread' ? 'took_thread' : 'replied' };
    const have = touches.get(jobId) ?? [];
    if (!have.some((one) => one.by === entry.by && one.why === entry.why && one.reason === entry.reason))
      have.push(entry);
    touches.set(jobId, have);
  }
  return { paid, untouched: paid.filter((jobId) => !touches.has(jobId)), touches };
}

/** The week's flexible bookings: the jobs paid for as one, and those a handyman picked the day of. */
async function flexibleBookings(scope: BusinessScope, window: DateWindow) {
  const inWeek = async (column: typeof jobClaims.openedAt | typeof jobClaims.pickedAt) => {
    const rows = await scope.tx
      .selectDistinct({ jobId: jobClaims.jobId })
      .from(jobClaims)
      .where(
        and(
          eq(jobClaims.businessId, scope.businessId),
          isNotNull(jobClaims.flexThrough),
          gte(column, window.start),
          lt(column, window.end),
        ),
      );
    return rows.map((row) => row.jobId);
  };
  return { booked: await inWeek(jobClaims.openedAt), picked: await inWeek(jobClaims.pickedAt) };
}

export async function weekStats(scope: BusinessScope, window: DateWindow): Promise<FounderWeek> {
  const cohort = await scope.tx
    .select({ id: jobs.id, createdAt: jobs.createdAt })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        gte(jobs.createdAt, window.start),
        lt(jobs.createdAt, window.end),
      ),
    );
  const cohortIds = cohort.map((row) => row.id);
  const createdAt = new Map(cohort.map((row) => [row.id, row.createdAt]));
  const scoped = await scopedByStage(scope, cohortIds, window.end);
  const sends = await firstQuoteSends(scope, window.end);
  const page = await quotePageSteps(scope, cohortIds, window.end);
  const checkout = await checkoutSteps(scope, cohortIds, window.end);

  const turnRows = cohortIds.length
    ? await scope.tx
        .select({
          jobId: schema.turns.jobId,
          direction: schema.turns.direction,
          channel: schema.turns.channel,
          occurredAt: schema.turns.occurredAt,
        })
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.businessId, scope.businessId),
            inArray(schema.turns.jobId, cohortIds),
            lt(schema.turns.occurredAt, window.end),
          ),
        )
        .orderBy(schema.turns.occurredAt)
    : [];

  const offerRows = await scope.tx
    .select({
      jobId: offers.jobId,
      rank: offers.rank,
      offeredAt: offers.offeredAt,
      respondedAt: offers.respondedAt,
      response: offers.response,
    })
    .from(offers)
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        // Offers held for a handyman's days and never sent are not offers anybody could answer.
        eq(offers.awaitingDays, false),
        gte(offers.offeredAt, window.start),
        lt(offers.offeredAt, window.end),
      ),
    );

  const approved = await scope.tx
    .select({
      jobId: quotes.jobId,
      approvedAt: quoteVersions.approvedAt,
      supersedesVersionId: quoteVersions.supersedesVersionId,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        isNotNull(quoteVersions.approvedAt),
        gte(quoteVersions.approvedAt, window.start),
        lt(quoteVersions.approvedAt, window.end),
      ),
    );

  const raised = await scope.tx
    .select({ jobId: exceptions.jobId })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        gte(exceptions.raisedAt, window.start),
        lt(exceptions.raisedAt, window.end),
      ),
    );
  // A card raised before there is a job still needed Ben; it has no job to point at.
  const raisedJobIds = raised.flatMap((row) => (row.jobId ? [row.jobId] : []));

  const flexible = await flexibleBookings(scope, window);
  const share = await paidTouches(scope, window);

  const records = await loadJobs(scope, [
    ...share.paid,
    ...flexible.booked,
    ...flexible.picked,
    ...cohortIds,
    ...offerRows.map((row) => row.jobId),
    ...approved.map((row) => row.jobId),
    ...raisedJobIds,
  ]);

  const reached: Record<FunnelStep, ReadonlySet<string>> = {
    Enquiries: new Set(cohortIds),
    // A quote that went out was scoped, whether or not anything moved the job's stage.
    Scoped: new Set([...scoped, ...sends.keys()]),
    'Quote sent': new Set(sends.keys()),
    Opened: page.opened,
    'Book tapped': page.tapped,
    Accepted: checkout.paid,
    Booked: checkout.booked,
  };
  const funnelOf = (jobIds: readonly string[]) =>
    FOUNDER_FUNNEL_STEPS.map((label) => {
      const ids = jobIds.filter((jobId) => reached[label].has(jobId));
      return { label, count: ids.length, jobs: refs(ids, records) };
    });
  const funnel = funnelOf(cohortIds);
  let largestDrop: FounderWeek['largestDrop'] = null;
  for (let index = 1; index < funnel.length; index += 1) {
    const earlier = new Set(funnel[index - 1]!.jobs.map((job) => job.jobId));
    const later = new Set(funnel[index]!.jobs.map((job) => job.jobId));
    const lost = [...earlier].filter((jobId) => !later.has(jobId));
    if (lost.length > (largestDrop?.count ?? 0)) {
      largestDrop = {
        from: funnel[index - 1]!.label,
        to: funnel[index]!.label,
        count: lost.length,
        jobs: refs(lost, records),
      };
    }
  }

  const firstInbound = new Map<string, { at: Date; channel: Channel }>();
  const firstOutbound = new Map<string, Date>();
  for (const turn of turnRows) {
    if (!turn.jobId) continue;
    if (turn.direction === 'inbound' && !firstInbound.has(turn.jobId) && isChannel(turn.channel)) {
      firstInbound.set(turn.jobId, { at: turn.occurredAt, channel: turn.channel });
    }
  }
  for (const turn of turnRows) {
    if (!turn.jobId || turn.direction !== 'outbound' || firstOutbound.has(turn.jobId)) continue;
    const inbound = firstInbound.get(turn.jobId);
    if (inbound && turn.occurredAt.getTime() >= inbound.at.getTime())
      firstOutbound.set(turn.jobId, turn.occurredAt);
  }
  const replySamples: number[] = [];
  const replyJobs: string[] = [];
  for (const [jobId, outbound] of firstOutbound) {
    const inbound = firstInbound.get(jobId);
    if (!inbound) continue;
    replySamples.push((outbound.getTime() - inbound.at.getTime()) / 1000);
    replyJobs.push(jobId);
  }

  const quoteSamples: number[] = [];
  const quoteJobs: string[] = [];
  const earliest = new Map<string, Date>();
  for (const row of approved) {
    if (!row.approvedAt || !createdAt.has(row.jobId)) continue;
    const have = earliest.get(row.jobId);
    if (!have || row.approvedAt < have) earliest.set(row.jobId, row.approvedAt);
  }
  for (const [jobId, approvedAt] of earliest) {
    const began = createdAt.get(jobId);
    if (!began || approvedAt < began) continue;
    quoteSamples.push((approvedAt.getTime() - began.getTime()) / 1000);
    quoteJobs.push(jobId);
  }

  const byChannel = new Map<Channel, string[]>();
  for (const jobId of cohortIds) {
    const inbound = firstInbound.get(jobId);
    if (!inbound) continue;
    byChannel.set(inbound.channel, [...(byChannel.get(inbound.channel) ?? []), jobId]);
  }

  const firstOffers = new Map<string, (typeof offerRows)[number]>();
  for (const offer of offerRows) {
    if (offer.rank !== 1 || firstOffers.has(offer.jobId)) continue;
    firstOffers.set(offer.jobId, offer);
  }
  const answered = [...firstOffers.values()].filter(
    (offer) => offer.response && offer.respondedAt && offer.respondedAt < window.end,
  );
  const taken = answered.filter((offer) => offer.response === 'accepted');
  const answerSamples: number[] = [];
  const answerJobs: string[] = [];
  for (const offer of offerRows) {
    if (!offer.respondedAt || offer.respondedAt >= window.end || offer.respondedAt < offer.offeredAt)
      continue;
    answerSamples.push((offer.respondedAt.getTime() - offer.offeredAt.getTime()) / 1000);
    answerJobs.push(offer.jobId);
  }
  const drafted = approved.filter((row) => row.supersedesVersionId === null);

  const sentThisWeek = new Map([...sends].filter(([, at]) => at >= window.start));
  const media = await customerMediaTimes(scope, [...sentThisWeek.keys()]);
  const withoutMedia = [...sentThisWeek].flatMap(([jobId, sentAt]) =>
    (media.get(jobId) ?? []).some((at) => at <= sentAt) ? [] : [jobId],
  );
  const sentIds = cohortIds.filter((jobId) => reached['Quote sent'].has(jobId));
  const sentAndBooked = sentIds.filter((jobId) => reached.Booked.has(jobId));

  return {
    from: window.from,
    to: window.to,
    flexible: {
      booked: { count: flexible.booked.length, jobs: refs(flexible.booked, records) },
      picked: { count: flexible.picked.length, jobs: refs(flexible.picked, records) },
    },
    untouched: {
      rate: rateOf(share.untouched.length, share.paid.length),
      numerator: share.untouched.length,
      denominator: share.paid.length,
      jobs: refs(share.untouched, records),
    },
    touched: [...share.touches].flatMap(([jobId, touches]) => {
      const title = records.get(jobId)?.card.title;
      return title ? [{ jobId, title, touches }] : [];
    }),
    enquiries: { count: cohortIds.length, jobs: refs(cohortIds, records) },
    quoteToBooking: {
      rate: rateOf(sentAndBooked.length, sentIds.length),
      numerator: sentAndBooked.length,
      denominator: sentIds.length,
      jobs: refs(sentAndBooked, records),
    },
    firstReply: { seconds: medianSeconds(replySamples), jobs: refs(replyJobs, records) },
    enquiryToQuote: { seconds: medianSeconds(quoteSamples), jobs: refs(quoteJobs, records) },
    funnel,
    largestDrop,
    ring: await ringWeek(scope, window),
    channels: CHANNELS.flatMap((channel) => {
      const ids = byChannel.get(channel);
      return ids ? [{ channel, funnel: funnelOf(ids) }] : [];
    }),
    handymen: {
      firstTook: {
        rate: rateOf(taken.length, answered.length),
        numerator: taken.length,
        denominator: answered.length,
        jobs: refs(
          taken.map((offer) => offer.jobId),
          records,
        ),
      },
      typicalAnswer: { seconds: medianSeconds(answerSamples), jobs: refs(answerJobs, records) },
      draftedAsIs: {
        rate: rateOf(drafted.length, approved.length),
        numerator: drafted.length,
        denominator: approved.length,
        jobs: refs(
          drafted.map((row) => row.jobId),
          records,
        ),
      },
      sentWithoutMedia: {
        rate: rateOf(withoutMedia.length, sentThisWeek.size),
        numerator: withoutMedia.length,
        denominator: sentThisWeek.size,
        jobs: refs(withoutMedia, records),
      },
      neededBen: {
        count: raised.length,
        jobs: refs(raisedJobIds, records),
      },
    },
  };
}

async function monthStats(scope: BusinessScope, window: DateWindow): Promise<FounderMonth> {
  const inMonth = await scope.tx
    .select({ id: jobs.id, customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        gte(jobs.createdAt, window.start),
        lt(jobs.createdAt, window.end),
      ),
    );
  const customers = [...new Set(inMonth.map((row) => row.customerPartyId))];
  const prior = customers.length
    ? await scope.tx
        .selectDistinct({ customerPartyId: jobs.customerPartyId })
        .from(jobs)
        .where(
          and(
            eq(jobs.businessId, scope.businessId),
            lt(jobs.createdAt, window.start),
            inArray(jobs.customerPartyId, customers),
          ),
        )
    : [];
  const repeatCustomers = new Set(prior.map((row) => row.customerPartyId));
  const repeatJobs = inMonth.filter((row) => repeatCustomers.has(row.customerPartyId)).map((row) => row.id);
  const records = await loadJobs(scope, repeatJobs);

  const roles = await scope.tx
    .select({
      partyId: roleAssignments.partyId,
      name: parties.displayName,
      grantedAt: roleAssignments.grantedAt,
      revokedAt: roleAssignments.revokedAt,
    })
    .from(roleAssignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, roleAssignments.businessId), eq(parties.id, roleAssignments.partyId)),
    )
    .where(
      and(
        eq(roleAssignments.businessId, scope.businessId),
        inArray(
          roleAssignments.role,
          ROLES.filter((role) => roleGrants(role, 'offers.respond')),
        ),
        isNull(parties.mergedIntoPartyId),
      ),
    );
  const peopleOf = (rows: typeof roles) =>
    [...new Map(rows.map((row) => [row.partyId, { partyId: row.partyId, name: row.name }])).values()].sort(
      (a, b) => a.name.localeCompare(b.name),
    );
  const roster = peopleOf(
    roles.filter(
      (row) => row.grantedAt < window.end && (row.revokedAt === null || row.revokedAt >= window.end),
    ),
  );
  const rosterNew = peopleOf(
    roles.filter((row) => row.grantedAt >= window.start && row.grantedAt < window.end),
  );

  return {
    from: window.from,
    to: window.to,
    reviews: unavailable,
    rework: unavailable,
    repeatCustomers: {
      available: true,
      count: repeatCustomers.size,
      jobs: refs(repeatJobs, records),
      people: [],
    },
    roster: { available: true, count: roster.length, jobs: [], people: roster },
    rosterNew: { available: true, count: rosterNew.length, jobs: [], people: rosterNew },
  };
}

function amountPence(context: unknown): number | null {
  if (!context || typeof context !== 'object') return null;
  const value = (context as Record<string, unknown>).amountPence;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

const openJob = and(isNull(jobs.closedAt), notInArray(jobs.stage, [...ENDED_JOB_STAGES]));

/**
 * Open jobs waiting on the handymen: a standing draft nobody fits, and a sent quote whose page last
 * found no day to offer. Oldest first.
 */
async function waitingForHandyman(scope: BusinessScope, now: Date) {
  const versionsOnOpenJobs = (status: 'draft' | 'approved') =>
    scope.tx
      .select({ versionId: quoteVersions.id, jobId: quotes.jobId, createdAt: quoteVersions.createdAt })
      .from(quoteVersions)
      .innerJoin(
        quotes,
        and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
      )
      .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
      .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.status, status), openJob));
  const drafts = await versionsOnOpenJobs('draft');
  const standing = await readUnsentQuotes(
    scope,
    drafts.map((row) => row.versionId),
    now,
  );
  const nobody = drafts
    .filter((row) => standing.get(row.versionId)?.state === 'nobody_fits')
    .map((row) => ({ jobId: row.jobId, since: row.createdAt, why: 'nobody_fits' as const }));
  const approved = new Map((await versionsOnOpenJobs('approved')).map((row) => [row.versionId, row.jobId]));
  const days = approved.size
    ? await scope.tx
        .select({ type: events.type, versionId: events.subjectId, at: events.occurredAt })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            inArray(events.type, ['quote.no_dates_found', 'quote.dates_found']),
            inArray(events.subjectId, [...approved.keys()]),
          ),
        )
        .orderBy(events.seq)
    : [];
  const latest = new Map(days.map((row) => [row.versionId, row]));
  const noDays = [...latest.values()]
    .filter((row) => row.type === 'quote.no_dates_found')
    .map((row) => ({ jobId: approved.get(row.versionId)!, since: row.at, why: 'no_days' as const }));
  return [...nobody, ...noDays].sort((a, b) => a.since.getTime() - b.since.getTime());
}

const HONOURED_LISTED_MS = 7 * 24 * 60 * 60_000;

async function honouredBelowFloor(scope: BusinessScope, now: Date) {
  const rows = await scope.tx
    .select({ jobId: events.jobId, since: events.occurredAt })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote.below_floor_honoured'),
        gte(events.occurredAt, new Date(now.getTime() - HONOURED_LISTED_MS)),
      ),
    )
    .orderBy(events.seq);
  return rows.flatMap((row) => (row.jobId ? [{ jobId: row.jobId, since: row.since }] : []));
}

/** The last closed week and month, each against the one before, and the open refunds with the founder. */
export async function founderView(scope: BusinessScope, now: Date): Promise<FounderView> {
  const week = lastClosedWeek(now);
  const month = lastClosedMonth(now);
  const weekStatsThis = await weekStats(scope, week);
  const previousWeekStats = await weekStats(scope, previousWeek(week));
  const monthThis = await monthStats(scope, month);
  const monthBefore = await monthStats(scope, previousMonth(month));
  const openRefunds = await scope.tx
    .select({
      publicKey: exceptions.publicKey,
      jobId: exceptions.jobId,
      context: exceptions.context,
      raisedAt: exceptions.raisedAt,
    })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.kind, 'refund'),
        eq(exceptions.assignee, 'founder'),
        isNull(exceptions.resolvedAt),
      ),
    );
  const waiting = await waitingForHandyman(scope, now);
  const honoured = await honouredBelowFloor(scope, now);
  // A refund card is always raised on a job.
  const records = await loadJobs(scope, [
    ...openRefunds.flatMap((row) => (row.jobId ? [row.jobId] : [])),
    ...waiting.map((row) => row.jobId),
    ...honoured.map((row) => row.jobId),
  ]);
  const listed = <T extends { jobId: string; since: Date }>(rows: readonly T[]) =>
    rows.flatMap(({ jobId, since, ...rest }) => {
      const title = records.get(jobId)?.card.title;
      return title ? [{ ...rest, job: { jobId, title }, since: since.toISOString() }] : [];
    });
  return {
    refundLimitPence: await readRefundLimit(scope),
    growthDraftsWaiting: await countWaitingGrowthDrafts(scope, now),
    week: weekStatsThis,
    previousWeek: previousWeekStats,
    month: monthThis,
    previousMonth: monthBefore,
    waitingForHandyman: listed(waiting),
    honouredBelowFloor: listed(honoured),
    founderRefunds: openRefunds.flatMap((row) => {
      const amount = amountPence(row.context);
      const title = row.jobId ? records.get(row.jobId)?.card.title : undefined;
      if (amount === null || !row.jobId || !title) return [];
      return [
        {
          id: row.publicKey,
          amountPence: amount,
          since: row.raisedAt.toISOString(),
          job: { jobId: row.jobId, title },
        },
      ];
    }),
  };
}
