/**
 * A paid job with no date: while Ben's `paid_without_date` card is open the customer may pick a day
 * herself, with no fee, at the price she already paid; an evening she did not pay for adds its fee once
 * she has agreed to it; one that ends a paid two-hour window needs her agreeing to the window's credit,
 * a separate figure. Booking it clears the card.
 *
 * Once the booking skill's ask to pick a day for the one she lost may have reached her, or still may
 * (`paidDayAsked`, B15), her picker is open with or without the card, and stays free: the ask told her a
 * day costs nothing more, so no evening that would add its fee or end a paid window, whatever its
 * credit, is offered or booked. An ask that surely never went leaves the ordinary picker above.
 *
 * The days are her job's lead handyman's, through the one resolver. A job nobody leads was sold under
 * customer picks, so it offers every eligible handyman's days and books through its claim, as a
 * payment would have (`./picks`).
 */
import { randomUUID } from 'node:crypto';
import { exceptionKey, isUuid, type Actor, type DiarySlot } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { jobOffersEvenings, openException, resolveException, transitionJobStage } from '@handy-os/desk';
import { eveningMoveOf, loadQuoteForJob } from '@handy-os/quoting';
import {
  applyEveningMove,
  confirmBooking,
  DateChangeFeeChangedError,
  eveningDifference,
  windowSettlement,
  offerableWithWindow,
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
  recordClaimHold,
  leadOf,
  liveClaimOf,
  lockJob,
  paidHoldEnds,
  picksDiary,
  setClaim,
  bookedAbout,
  pageOffersDay,
} from './picks';
import { paidDayAsked } from './booking-paid-day';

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
  const free = await paidDayAsked(scope, jobId);
  if (!free && !(await openException(scope, exceptionKey.paidWithoutDate(jobId)))) return null;
  if (await liveClaimOf(scope, jobId)) return null;
  if ((await loadJobBooking(scope, jobId))?.status === 'confirmed') return null;
  const terms = await soldTerms(scope, jobId);
  const lead = await leadOf(scope, jobId);
  if (!lead && !terms.claim) return null;
  // Evenings are offered wherever the job's quote offers them; one she has not paid for is agreed first.
  const evenings = await jobOffersEvenings(scope, jobId);
  const diary = lead
    ? await keptToTenantDays(
        scope,
        jobId,
        await quoteDiary(scope, lead, terms.minutes, now, undefined, evenings),
      )
    : await picksDiary(scope, jobId, terms.minutes, now, false, evenings);
  // A paid window whose credit cannot be settled is not ended by an evening, so none is offered over it:
  // the picker, the day-on-offer watcher and the booking all read the same days.
  const window = await windowSettlement(scope, jobId, 'am', 'evening');
  const offerable = offerableWithWindow(diary.dates as Array<{ day: string; slots: DiarySlot[] }>, window);
  // Under the skill's ask an evening may neither add its fee nor end a paid window, even one worth £0:
  // applyEveningMove ends any window the checkout holds, whatever its credit.
  const costly =
    free &&
    evenings &&
    (window.checkoutId !== null || (await eveningDifference(scope, jobId, 'am', 'evening')).chargePence > 0);
  const dates = costly
    ? offerable
        .map((date) => ({ ...date, slots: date.slots.filter((slot) => slot !== 'evening') }))
        .filter((date) => date.slots.length > 0)
    : offerable;
  return { ...terms, lead, dates, free };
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

/**
 * The days a paid customer with none may pick from, and what an evening among them does to what she
 * paid: the fee it adds where she paid for daytime, or the fee a daytime day gives back where she paid
 * for an evening. Null when the job is not waiting for her to pick.
 */
export async function paidDayPicker(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<{
  dates: Array<{ day: string; slots: DiarySlot[] }>;
  eveningChargePence: number;
  eveningRefundPence: number;
  /** What a paid two-hour window comes to, which an evening day would end. */
  windowPence: number;
} | null> {
  const open = await waiting(scope, jobId, now);
  if (!open) return null;
  const pricing = (await loadQuoteForJob(scope, jobId))?.current?.pricing;
  const window = await windowSettlement(scope, jobId, 'am', 'evening');
  return {
    dates: open.dates,
    // Under the skill's ask, an evening still offered costs her nothing more.
    eveningChargePence: open.free ? 0 : eveningMoveOf(pricing, { toEvening: true }).chargePence,
    eveningRefundPence: eveningMoveOf(pricing, { toEvening: false }).refundPence,
    windowPence: open.free ? 0 : window.windowPence,
  };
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
    /** The evening fee charged (above 0) or given back (below 0) that she was shown. */
    acceptedEveningPence?: number;
    /** What she agreed to give up of a paid two-hour window the evening ends. */
    acceptedWindowPence?: number;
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
  const evening = await eveningDifference(scope, jobId, slot === 'evening' ? 'am' : 'evening', slot);
  const eveningPence = evening.chargePence - evening.refundPence;
  // A paid two-hour window is daytime-only: an evening ends it, with her agreement to the amount.
  const settlement = await windowSettlement(scope, jobId, 'am', slot, day);
  if (
    (input.acceptedEveningPence ?? 0) !== eveningPence ||
    (input.acceptedWindowPence ?? 0) !== settlement.windowPence
  )
    throw new DateChangeFeeChangedError(jobId, 0, eveningPence, settlement.windowPence);

  const { claim, lead, minutes, earlyStartRequest } = open;
  if (claim) {
    const picked = await claimForPickedDay(scope, claim, { day, slot }, by, now);
    if (lead) {
      const bookingId = await bookForLead(scope, picked, lead, now);
      if (!bookingId) throw new SlotUnavailableError(day, slot);
      await tellHandyman(scope, jobId, lead, bookingId, now);
    } else {
      const held = await holdClaimDay(scope, picked, by, paidHoldEnds(picked), now, true);
      if (!held || !(await bookForHolder(scope, await recordClaimHold(scope, picked, by, now), now)))
        throw new SlotUnavailableError(day, slot);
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
  // A daytime day gives back the evening she paid for; the same part of the day changes nothing.
  const booked = (await loadJobBooking(scope, jobId))!;
  await applyEveningMove(
    scope,
    {
      jobId,
      changeId: booked.id,
      toEvening: slot === 'evening',
      difference: evening,
      settlement,
      by,
    },
    now,
  );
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
