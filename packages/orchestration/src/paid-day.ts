/**
 * A paid job with no date: while Ben's `paid_without_date` card is open the customer may pick a day
 * herself, at the price she already paid and with no fee. Booking it clears the card.
 *
 * The days are her job's lead handyman's, through the one resolver. A job nobody leads was sold under
 * customer picks, so it offers every eligible handyman's days and books through its claim, as a
 * payment would have (`./picks`).
 */
import { randomUUID } from 'node:crypto';
import { exceptionKey, isUuid, type Actor, type DiarySlot } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { openException, resolveException, transitionJobStage } from '@handy-os/desk';
import {
  confirmBooking,
  holdSlot,
  jobNeeds,
  keptToTenantDays,
  loadJobBooking,
  quoteDiary,
  SlotUnavailableError,
  type ExtraTask,
} from '@handy-os/scheduling';
import { loadPriceLock, loadQuoteVersion } from '@handy-os/quoting';
import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  bookForHolder,
  bookForLead,
  holdClaimDay,
  leadOf,
  liveClaimOf,
  lockJob,
  paidHoldEnds,
  picksDiary,
  setClaim,
  bookedAbout,
  pageOffersDay,
} from './picks';

const { bookings, jobClaims, jobs } = schema;

export class PaidDayUnavailableError extends Error {
  constructor(readonly jobId: string) {
    super(`job ${jobId} is not waiting for its paid customer to pick a day`);
    this.name = 'PaidDayUnavailableError';
  }
}

/** The claim and the place the payment was taken for, whichever the job had, newest first. */
async function soldTerms(scope: BusinessScope, jobId: string) {
  const [claim] = await scope.tx
    .select()
    .from(jobClaims)
    .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.jobId, jobId)))
    .orderBy(desc(jobClaims.createdAt))
    .limit(1);
  const [place] = await scope.tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.jobId, jobId),
        eq(bookings.offerHold, false),
        isNull(bookings.changeOfBookingId),
      ),
    )
    .orderBy(desc(bookings.heldAt))
    .limit(1);
  const minutes = claim?.minutes ?? place?.minutes ?? Math.max((await jobNeeds(scope, jobId)).minutes, 1);
  return {
    claim: claim ?? null,
    minutes,
    earlyStartRequest: claim?.earlyStartRequest ?? place?.earlyStartRequest ?? null,
  };
}

/**
 * The claim the day she picked is booked through. A sale made with no day lets its day move while it
 * waits for a handyman; a day she picked is hers, so it goes on a claim without those terms. The
 * sale's own claim keeps them, and is still counted as it was sold.
 */
async function claimForPickedDay(
  scope: BusinessScope,
  sold: typeof jobClaims.$inferSelect,
  { day, slot }: { day: string; slot: DiarySlot },
  by: Actor,
  now: Date,
) {
  if (!sold.flexThrough && !sold.priorityThrough)
    return setClaim(scope, sold, { day, slot, closedAt: null }, by, now);
  const id = randomUUID();
  const [claim] = await scope.tx
    .insert(jobClaims)
    .values({
      id,
      businessId: scope.businessId,
      jobId: sold.jobId,
      status: 'cancelled',
      day,
      slot,
      minutes: sold.minutes,
      checkoutId: sold.checkoutId,
      earlyStartRequest: sold.earlyStartRequest,
      createdAt: now,
    })
    .returning();
  await appendEvent(scope, {
    type: 'job_claim.opened',
    actor: by,
    subjectId: id,
    payload: { jobId: sold.jobId, urgent: false, status: 'cancelled' },
    idempotencyKey: `job_claim.opened:${id}`,
    occurredAt: now,
    jobId: sold.jobId,
  });
  return claim!;
}

async function waiting(scope: BusinessScope, jobId: string, now: Date) {
  if (!isUuid(jobId)) return null;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.closedAt || job.stage !== 'accepted') return null;
  if (!(await openException(scope, exceptionKey.paidWithoutDate(jobId)))) return null;
  if (await liveClaimOf(scope, jobId)) return null;
  if ((await loadJobBooking(scope, jobId))?.status === 'confirmed') return null;
  const terms = await soldTerms(scope, jobId);
  const lead = await leadOf(scope, jobId);
  if (!lead && !terms.claim) return null;
  const diary = lead
    ? await keptToTenantDays(scope, jobId, await quoteDiary(scope, lead, terms.minutes, now))
    : await picksDiary(scope, jobId, terms.minutes, now);
  return { ...terms, lead, dates: diary.dates as Array<{ day: string; slots: DiarySlot[] }> };
}

/** The stages before a quote is accepted. */
const UNBOOKED: readonly string[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];

/**
 * Whether a customer waiting on a sent quote's page for a day has one now: a paid job still without
 * its date, or a quote still to book. Null when they wait for none: booked, replaced, expired or closed.
 */
export async function dayOnOffer(
  scope: BusinessScope,
  jobId: string,
  versionId: string,
  now: Date,
): Promise<boolean | null> {
  const version = await loadQuoteVersion(scope, versionId);
  if (!version || version.jobId !== jobId || version.status !== 'approved') return null;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.closedAt) return null;
  if (job.stage === 'accepted') {
    const open = await waiting(scope, jobId, now);
    return open && open.dates.length > 0;
  }
  if (!UNBOOKED.includes(job.stage) || (await loadJobBooking(scope, jobId))?.status === 'confirmed')
    return null;
  if ((await loadPriceLock(scope, version.id, now)).state === 'lapsed') return null;
  return pageOffersDay(scope, jobId, version, now);
}

/** The days a paid customer with none may pick from. Null when the job is not waiting for her to. */
export async function paidDayPicker(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<{ dates: Array<{ day: string; slots: DiarySlot[] }> } | null> {
  const open = await waiting(scope, jobId, now);
  return open && { dates: open.dates };
}

/**
 * Book the day she picked. `SlotUnavailableError` when it is no longer on offer,
 * `PaidDayUnavailableError` when the job is not waiting for a day; the caller lets either undo the
 * transaction. The same day pressed again once booked is answered `already` and books nothing.
 */
export async function pickPaidDay(
  scope: BusinessScope,
  input: {
    jobId: string;
    day: string;
    slot: DiarySlot;
    by: Actor;
    /** For a job with no claim: what she declined and was given at checkout, as its payment books. */
    declinedLineKeys?: readonly string[];
    extraTasks?: readonly ExtraTask[];
  },
  now: Date,
): Promise<{ outcome: 'booked' | 'already'; bookingId: string }> {
  const { jobId, day, slot, by } = input;
  // Only the booking holds the job's row: a page read must not queue behind bookings.
  await lockJob(scope, jobId);
  const open = await waiting(scope, jobId, now);
  if (!open) {
    const standing = await loadJobBooking(scope, jobId);
    if (standing?.status === 'confirmed' && standing.firstDay === day && standing.slot === slot)
      return { outcome: 'already', bookingId: standing.id };
    throw new PaidDayUnavailableError(jobId);
  }
  if (!open.dates.some((date) => date.day === day && date.slots.includes(slot)))
    throw new SlotUnavailableError(day, slot);

  const { claim, lead, minutes, earlyStartRequest } = open;
  if (claim) {
    const picked = await claimForPickedDay(scope, claim, { day, slot }, by, now);
    if (lead) {
      const bookingId = await bookForLead(scope, picked, lead, now);
      if (!bookingId) throw new SlotUnavailableError(day, slot);
      await tellHandyman(scope, jobId, lead, bookingId, now);
    } else {
      const held = await holdClaimDay(scope, picked, by, paidHoldEnds(picked), now, true);
      if (!held || !(await bookForHolder(scope, picked, now))) throw new SlotUnavailableError(day, slot);
    }
  } else {
    const held = await holdSlot(
      scope,
      {
        jobId,
        contractorPartyId: lead!,
        day,
        slot,
        minutes,
        by,
        ...(earlyStartRequest ? { earlyStartRequest } : {}),
      },
      now,
    );
    const confirmed = await confirmBooking(
      scope,
      {
        bookingId: held.bookingId,
        by,
        declinedLineKeys: input.declinedLineKeys ?? [],
        extraTasks: input.extraTasks ?? [],
      },
      now,
    );
    if (!confirmed.booked) throw new SlotUnavailableError(day, slot);
    await transitionJobStage(scope, {
      jobId,
      to: 'scheduled',
      by,
      evidence: `booking:${held.bookingId}`,
      at: now,
    });
    await tellHandyman(scope, jobId, lead!, held.bookingId, now);
  }
  await resolveException(scope, {
    key: exceptionKey.paidWithoutDate(jobId),
    resolution: 'cleared',
    by,
    at: now,
  });
  return { outcome: 'booked', bookingId: (await loadJobBooking(scope, jobId))!.id };
}

async function tellHandyman(
  scope: BusinessScope,
  jobId: string,
  contractorPartyId: string,
  bookingId: string,
  now: Date,
) {
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId,
        contractorPartyId,
        kind: 'booked',
        subjectId: bookingId,
        ...(await bookedAbout(scope, jobId)),
      },
      dedupeKey: `handyman.booked:${bookingId}`,
    },
    now,
  );
}
