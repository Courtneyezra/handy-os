/**
 * The founder's week and month, counted from the rows and the event record.
 *
 * A week is the last Monday-to-Sunday that has closed, in London. A job counts as having reached a
 * stage only when an event had said so before that week ended, so the week does not change once it
 * has closed. A figure this record cannot count is marked unavailable rather than guessed. Reviews
 * and rework are not on record. The refunds are the open ones with the founder: past £250 on the
 * job, or moved there by Ben. The no-media cohort uses each job's first successful quote delivery,
 * rather than approval, so failed sends and later versions do not inflate it.
 */
import {
  CHANNELS,
  JOB_STAGES,
  ROLES,
  roleGrants,
  type Channel,
  type FounderMonth,
  type FounderView,
  type FounderWeek,
  type JobStage,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { readRefundLimit } from '@handy-os/desk';
import { and, eq, gte, inArray, isNotNull, isNull, lt, sql, aliasedTable } from 'drizzle-orm';
import { loadJobs, type JobRecord } from './jobs';
import { customerMediaTimes } from './media';
import { lastClosedMonth, lastClosedWeek, previousMonth, previousWeek, type DateWindow } from './london';

const { events, exceptions, jobs, offers, parties, quoteVersions, quotes, roleAssignments } = schema;

const STAGE_RANK: Record<JobStage, number> = {
  enquiry: 0,
  scoping: 1,
  chat_scoping: 1,
  quoted: 2,
  accepted: 3,
  scheduled: 4,
  in_progress: 5,
  verifying: 6,
  done: 7,
  closed: 8,
  cancelled: -1,
  not_serviceable: -1,
};

const FUNNEL: ReadonlyArray<{ label: string; atLeast: number }> = [
  { label: 'Enquiries', atLeast: 0 },
  { label: 'Scoped', atLeast: 1 },
  { label: 'Quoted', atLeast: 2 },
  { label: 'Accepted', atLeast: 3 },
  { label: 'Booked', atLeast: 4 },
];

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

/** The furthest stage each job had reached before the week ended. Missing events stay at -1. */
async function ranksAt(
  scope: BusinessScope,
  jobIds: readonly string[],
  end: Date,
): Promise<Map<string, number>> {
  const ranks = new Map<string, number>(jobIds.map((jobId) => [jobId, -1]));
  if (!jobIds.length) return ranks;
  const rows = await scope.tx
    .select({
      subjectId: events.subjectId,
      type: events.type,
      payload: events.payload,
      occurredAt: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'jobs'),
        inArray(events.subjectId, [...jobIds]),
        inArray(events.type, ['job.created', 'job.stage_changed']),
        lt(events.occurredAt, end),
      ),
    )
    .orderBy(events.occurredAt);
  for (const row of rows) {
    const stage = row.type === 'job.created' ? stageFrom(row.payload, 'stage') : stageFrom(row.payload, 'to');
    if (!stage || stage === 'cancelled') continue;
    const next = STAGE_RANK[stage];
    ranks.set(row.subjectId, Math.max(ranks.get(row.subjectId) ?? -1, next));
  }
  return ranks;
}

async function weekStats(scope: BusinessScope, window: DateWindow): Promise<FounderWeek> {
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
  const ranks = await ranksAt(scope, cohortIds, window.end);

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

  const records = await loadJobs(scope, [
    ...cohortIds,
    ...offerRows.map((row) => row.jobId),
    ...approved.map((row) => row.jobId),
    ...raisedJobIds,
  ]);

  const reached = (atLeast: number) =>
    cohortIds.filter((jobId) => atLeast === 0 || (ranks.get(jobId) ?? -1) >= atLeast);
  const funnel = FUNNEL.map((step) => {
    const ids = reached(step.atLeast);
    return { label: step.label, count: ids.length, jobs: refs(ids, records) };
  });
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

  const byChannel = new Map<Channel, { enquiries: string[]; booked: string[] }>();
  for (const jobId of cohortIds) {
    const inbound = firstInbound.get(jobId);
    if (!inbound) continue;
    const bucket = byChannel.get(inbound.channel) ?? { enquiries: [], booked: [] };
    bucket.enquiries.push(jobId);
    if ((ranks.get(jobId) ?? -1) >= STAGE_RANK.scheduled) bucket.booked.push(jobId);
    byChannel.set(inbound.channel, bucket);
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
        sql`${events.idempotencyKey} in (
        'turn.recorded:send:quote.link:' || ${quoteVersions.id}::text,
        'turn.recorded:send:quote.link:' || ${quoteVersions.id}::text || ':template',
        'turn.recorded:send:quote.link:' || ${quoteVersions.id}::text || ':email'
      )`,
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
        lt(delivery.occurredAt, window.end),
        inArray(schema.turns.status, ['sent', 'delivered']),
      ),
    );
  const firstSent = new Map<string, Date>();
  for (const row of deliveries) {
    const have = firstSent.get(row.jobId);
    if (!have || row.at < have) firstSent.set(row.jobId, row.at);
  }
  for (const [jobId, at] of firstSent) {
    if (at < window.start) firstSent.delete(jobId);
  }
  const media = await customerMediaTimes(scope, [...firstSent.keys()]);
  const withoutMedia = [...firstSent].flatMap(([jobId, sentAt]) =>
    (media.get(jobId) ?? []).some((at) => at <= sentAt) ? [] : [jobId],
  );
  const quotedIds = reached(STAGE_RANK.quoted);
  const bookedIds = reached(STAGE_RANK.scheduled);

  return {
    from: window.from,
    to: window.to,
    enquiries: { count: cohortIds.length, jobs: refs(cohortIds, records) },
    quoteToBooking: {
      rate: rateOf(bookedIds.length, quotedIds.length),
      numerator: bookedIds.length,
      denominator: quotedIds.length,
      jobs: refs(bookedIds, records),
    },
    firstReply: { seconds: medianSeconds(replySamples), jobs: refs(replyJobs, records) },
    enquiryToQuote: { seconds: medianSeconds(quoteSamples), jobs: refs(quoteJobs, records) },
    funnel,
    largestDrop,
    channels: CHANNELS.flatMap((channel) => {
      const bucket = byChannel.get(channel);
      if (!bucket?.enquiries.length) return [];
      return [
        {
          channel,
          enquiries: bucket.enquiries.length,
          booked: bucket.booked.length,
          jobs: refs(bucket.enquiries, records),
        },
      ];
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
        rate: rateOf(withoutMedia.length, firstSent.size),
        numerator: withoutMedia.length,
        denominator: firstSent.size,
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

/** The last closed week and month, each against the one before, and the open refunds with the founder. */
export async function founderView(scope: BusinessScope, now: Date): Promise<FounderView> {
  const week = lastClosedWeek(now);
  const month = lastClosedMonth(now);
  const [weekStatsThis, previousWeekStats, monthThis, monthBefore, openRefunds] = await Promise.all([
    weekStats(scope, week),
    weekStats(scope, previousWeek(week)),
    monthStats(scope, month),
    monthStats(scope, previousMonth(month)),
    scope.tx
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
      ),
  ]);
  // A refund card is always raised on a job.
  const records = await loadJobs(
    scope,
    openRefunds.flatMap((row) => (row.jobId ? [row.jobId] : [])),
  );
  return {
    refundLimitPence: await readRefundLimit(scope),
    week: weekStatsThis,
    previousWeek: previousWeekStats,
    month: monthThis,
    previousMonth: monthBefore,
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
