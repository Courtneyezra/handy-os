/**
 * One handyman's last thirty days, read for Ben's card on him: the offers sent to him and what became
 * of them, how fast he answers, the quotes he approved and how long one waited on him, and the
 * business's rating of his work. Read-only: counts and times off rows other packages wrote.
 */
import type { HandymanStatsView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, gte, inArray } from 'drizzle-orm';

const { assignments, contractorProfiles, jobs, objectives, offers, quotes, quoteVersions } = schema;

/** The customer has taken the quote once the job has moved past quoted. */
const TAKEN: ReadonlySet<string> = new Set([
  'accepted',
  'scheduled',
  'in_progress',
  'verifying',
  'done',
  'closed',
]);

export const HANDYMAN_STATS_DAYS = 30;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return Math.round(value);
}

const minutesBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 60_000;

export async function handymanStats(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<HandymanStatsView> {
  const since = new Date(now.getTime() - HANDYMAN_STATS_DAYS * 86_400_000);

  // An offer held for his working days was never sent, so it is not one he could answer.
  const sent = await scope.tx
    .select({
      offerId: offers.id,
      jobId: offers.jobId,
      offeredAt: offers.offeredAt,
      response: offers.response,
      respondedAt: offers.respondedAt,
    })
    .from(offers)
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        eq(offers.contractorPartyId, partyId),
        eq(offers.awaitingDays, false),
        gte(offers.offeredAt, since),
      ),
    );
  const answered = sent.filter(
    (offer) => (offer.response === 'accepted' || offer.response === 'declined') && offer.respondedAt,
  );

  const approved = await scope.tx
    .select({
      quoteId: quoteVersions.quoteId,
      jobId: quotes.jobId,
      approvedAt: quoteVersions.approvedAt,
      totalPence: quoteVersions.totalPence,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.approvedBy, `party:${partyId}`),
        gte(quoteVersions.approvedAt, since),
      ),
    );
  // A quote he approved twice (an edit after the first) is one quote, timed to his first approval.
  const first = new Map<string, { jobId: string; approvedAt: Date; totalPence: number }>();
  const latest = new Map<string, { approvedAt: Date; totalPence: number }>();
  for (const row of approved) {
    if (!row.approvedAt) continue;
    const held = first.get(row.quoteId);
    if (!held || row.approvedAt < held.approvedAt)
      first.set(row.quoteId, { jobId: row.jobId, approvedAt: row.approvedAt, totalPence: row.totalPence });
    // The price shown is the one he approved last.
    const newest = latest.get(row.quoteId);
    if (!newest || row.approvedAt > newest.approvedAt)
      latest.set(row.quoteId, { approvedAt: row.approvedAt, totalPence: row.totalPence });
  }
  const his = await scope.tx
    .select({ jobId: assignments.jobId, assignedAt: assignments.assignedAt })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
      ),
    );
  const waits: number[] = [];
  for (const quote of first.values()) {
    // The assignment the approval followed: his latest on that job before he approved.
    const from = his
      .filter((row) => row.jobId === quote.jobId && row.assignedAt <= quote.approvedAt)
      .sort((a, b) => b.assignedAt.getTime() - a.assignedAt.getTime())[0];
    if (from) waits.push(minutesBetween(from.assignedAt, quote.approvedAt));
  }

  const [profile] = await scope.tx
    .select({ rating: contractorProfiles.rating })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));

  const jobIds = [
    ...new Set([...sent.map((offer) => offer.jobId), ...[...first.values()].map((q) => q.jobId)]),
  ];
  const named = jobIds.length
    ? await scope.tx
        .select({ jobId: jobs.id, title: objectives.title, stage: jobs.stage })
        .from(jobs)
        .innerJoin(
          objectives,
          and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
        )
        .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, jobIds)))
    : [];
  const job = new Map(named.map((row) => [row.jobId, row]));
  const LIST = 25;

  return {
    offerList: [...sent]
      .sort((a, b) => b.offeredAt.getTime() - a.offeredAt.getTime())
      .slice(0, LIST)
      .map((offer) => ({
        offerId: offer.offerId,
        jobId: offer.jobId,
        title: job.get(offer.jobId)?.title ?? 'Job',
        offeredAt: offer.offeredAt.toISOString(),
        response: offer.response,
      })),
    quoteList: [...first.entries()]
      .sort(([, a], [, b]) => b.approvedAt.getTime() - a.approvedAt.getTime())
      .slice(0, LIST)
      .map(([quoteId, quote]) => ({
        jobId: quote.jobId,
        title: job.get(quote.jobId)?.title ?? 'Job',
        approvedAt: quote.approvedAt.toISOString(),
        totalPence: latest.get(quoteId)?.totalPence ?? quote.totalPence,
        accepted: TAKEN.has(job.get(quote.jobId)?.stage ?? ''),
      })),
    days: HANDYMAN_STATS_DAYS,
    offers: {
      sent: sent.length,
      accepted: sent.filter((offer) => offer.response === 'accepted').length,
      declined: sent.filter((offer) => offer.response === 'declined').length,
      missed: sent.filter((offer) => offer.response === 'timed_out').length,
    },
    answerMinutes: median(answered.map((offer) => minutesBetween(offer.offeredAt, offer.respondedAt!))),
    quotes: { sent: first.size, medianMinutes: median(waits) },
    rating: profile?.rating ?? null,
  };
}
