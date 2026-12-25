/**
 * A free time of a handyman's that starts soon, as a flexible booking's customer can be offered it:
 * which times can be offered, the ask on a job as it stands, and how one is closed. `./gaps` asks,
 * answers and sends; `./picks` reads this and voids an ask its claim has moved past.
 */
import {
  GAP_ANSWER_HOURS,
  GAP_ASK_FROM_HOUR,
  GAP_ASK_UNTIL_HOUR,
  GAP_NOTICE_HOURS,
  type Actor,
  type FeedPicksView,
  type GapOfferStatus,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { bookedStart, loadJobBooking, releaseHold, ukDay, ukParts } from '@handy-os/scheduling';
import { and, eq, gt, ne } from 'drizzle-orm';
import { flexibleDays, type FlexibleDay } from './flexible';

const { gapOffers, jobClaims, jobs } = schema;

const HOUR = 3_600_000;

export type GapOfferRow = typeof gapOffers.$inferSelect;
type ClaimRow = typeof jobClaims.$inferSelect;

/** Whether a customer may be asked at this moment, by the UK clock. */
export function asksAreOpen(now: Date): boolean {
  const { hour } = ukParts(now);
  return hour >= GAP_ASK_FROM_HOUR && hour < GAP_ASK_UNTIL_HOUR;
}

/** The ask on a job nobody has answered or closed, whether or not its time has run out. */
export async function pendingGapOf(scope: BusinessScope, jobId: string): Promise<GapOfferRow | null> {
  const [row] = await scope.tx
    .select()
    .from(gapOffers)
    .where(
      and(
        eq(gapOffers.businessId, scope.businessId),
        eq(gapOffers.jobId, jobId),
        eq(gapOffers.status, 'pending'),
      ),
    );
  return row ?? null;
}

/** Whether the job's customer has been asked today. An ask that never reached them does not count. */
export async function askedToday(scope: BusinessScope, jobId: string, now: Date): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: gapOffers.id })
    .from(gapOffers)
    .where(
      and(
        eq(gapOffers.businessId, scope.businessId),
        eq(gapOffers.jobId, jobId),
        eq(gapOffers.askedDay, ukDay(now)),
        ne(gapOffers.status, 'unsent'),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * The free times this handyman could do a flexible job in that start within the next two days, and
 * not before an ask of it would have run out; the ones nearest their other work first. Only days they
 * already have open. For a job they are booked on, only a day before the booked one; for one nobody
 * has taken, the caller has found that this handyman may take it.
 */
export async function gapTimes(
  scope: BusinessScope,
  claim: ClaimRow,
  partyId: string,
  now: Date,
): Promise<FlexibleDay[]> {
  if (!claim.flexThrough) return [];
  const own = await loadJobBooking(scope, claim.jobId);
  let minutes = claim.minutes;
  let before: string | null = null;
  if (claim.status === 'claimed') {
    if (claim.contractorPartyId !== partyId || own?.status !== 'confirmed') return [];
    if (own.contractorPartyId !== partyId || own.moveKind || own.days.length > 1) return [];
    const [job] = await scope.tx
      .select({ stage: jobs.stage, closedAt: jobs.closedAt })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, claim.jobId)));
    if (job?.stage !== 'scheduled' || job.closedAt) return [];
    minutes = own.minutes;
    before = own.firstDay;
  } else if (claim.status !== 'open') return [];
  // An evening is sold on Pick a day and Priority, never on a flexible job, so no earlier time is for it.
  if (own?.slot === 'evening') return [];
  const latest = new Date(now.getTime() + GAP_NOTICE_HOURS * HOUR);
  const through = ukDay(latest) < claim.flexThrough ? ukDay(latest) : claim.flexThrough;
  const found = await flexibleDays(
    scope,
    {
      jobId: claim.jobId,
      partyIds: [partyId],
      minutes,
      from: ukDay(now),
      through,
      excluded: claim.excludedDays ?? [],
      ...(own ? { ignoreBookingId: own.id } : {}),
      notBefore: new Date(now.getTime() + GAP_ANSWER_HOURS * HOUR),
    },
    now,
  );
  return found.filter((time) => bookedStart(time.day, time.slot) <= latest && (!before || time.day < before));
}

/**
 * What a handyman sees of a flexible job's gaps: the times they may offer now, or the one they have
 * asked about. Null when there is neither: outside asking hours, with the customer asked today, or
 * with another handyman's ask running.
 */
export async function gapViewFor(
  scope: BusinessScope,
  claim: ClaimRow,
  partyId: string,
  now: Date,
): Promise<NonNullable<FeedPicksView['gap']> | null> {
  if (!claim.flexThrough) return null;
  const pending = await pendingGapOf(scope, claim.jobId);
  if (pending && pending.expiresAt > now)
    return pending.contractorPartyId === partyId
      ? {
          times: [],
          asked: { day: pending.day, slot: pending.slot, answerBy: pending.expiresAt.toISOString() },
        }
      : null;
  if (!asksAreOpen(now) || (await askedToday(scope, claim.jobId, now))) return null;
  const times = await gapTimes(scope, claim, partyId, now);
  return times.length
    ? { times: times.map(({ day, slot, near }) => ({ day, slot, near })), asked: null }
    : null;
}

/** The jobs booked to this handyman that have a gap to offer or an ask running, so their Feed leads with them. */
export async function jobsWithGap(scope: BusinessScope, partyId: string, now: Date): Promise<string[]> {
  const claims = await scope.tx
    .select()
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.contractorPartyId, partyId),
        eq(jobClaims.status, 'claimed'),
        gt(jobClaims.flexThrough, ukDay(now)),
      ),
    );
  const found: string[] = [];
  for (const claim of claims) if (await gapViewFor(scope, claim, partyId, now)) found.push(claim.jobId);
  return found;
}

/** Closes an ask. Unless the time was taken, which books it, its hold on the diary is freed. */
export async function closeGapOffer(
  scope: BusinessScope,
  offer: GapOfferRow,
  status: Exclude<GapOfferStatus, 'pending'>,
  by: Actor,
  now: Date,
): Promise<void> {
  await scope.tx
    .update(gapOffers)
    .set({ status, closedAt: now })
    .where(and(eq(gapOffers.businessId, scope.businessId), eq(gapOffers.id, offer.id)));
  await appendEvent(scope, {
    type: 'gap_offer.closed',
    actor: by,
    subjectId: offer.id,
    payload: { jobId: offer.jobId, status },
    idempotencyKey: `gap_offer.closed:${offer.id}`,
    occurredAt: now,
    jobId: offer.jobId,
    partyId: offer.contractorPartyId,
  });
  if (status !== 'accepted')
    await releaseHold(scope, { bookingId: offer.holdBookingId, reason: 'gap_not_taken', by }, now);
}

/** An ask whose job has moved on without an answer asks nothing any more. */
export async function voidGapOffer(scope: BusinessScope, jobId: string, by: Actor, now: Date): Promise<void> {
  const pending = await pendingGapOf(scope, jobId);
  if (pending) await closeGapOffer(scope, pending, 'void', by, now);
}
