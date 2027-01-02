/**
 * Customer picks (the founder's decision of 21 Nov 2026), with Handy's price the only price (December
 * 2026): the customer books it, and paying books the job to the handyman holding the day.
 *
 *   ELIGIBLE      approved by Ben, insured on the day, still working with the business, covering
 *                 every skill the job needs, and with the job inside the radius he works from his
 *                 base. Nobody else may claim, and nobody else is shown a control to.
 *   INSTANT       a booking at Handy's price names no handyman, but its day is held in one eligible
 *                 handyman's diary while she pays. Paying books it to that holder, with nothing
 *                 asked of him, and he has `picks.hand_back_minutes` to hand it back. Where the only
 *                 diary with room is a barred handyman's, or a handyman hands it back, it goes up on
 *                 the Feed to claim on that day, and the first eligible handyman whose diary takes
 *                 it gets it. At 30 minutes unclaimed, the first paid post can go round once more
 *                 before Ben is alerted; other posts go straight to Ben (`picks.unclaimed`, B16).
 *                 A checkout that closes unpaid cancels its claim and frees the day
 *                 (`closeInstantCheckout`). A paid day no diary can hold is Ben's, as a job
 *                 paid with no date (`paid_without_date`), and nothing goes up to claim; while that
 *                 card is open she may pick another day herself (`./paid-day`). Tree work has
 *                 no such card: it is Ben's placement card (`raiseNoDay`).
 *   TODAY         Handy's price also sells the parts of today an eligible handyman can still reach
 *                 and finish the work in (`picksToday`): only as Priority, at its price, with the
 *                 part of the day picked. Paying books it as any picked day is booked.
 *   FLEXIBLE      ("Let us pick") a booking at a lower price with no day picked, done by a date she
 *                 is told. One eligible diary holds a place `FLEXIBLE_HELD_FROM_DAYS` or more days
 *                 out, the least driving first (`./flexible`). Paying puts the job up for grabs at
 *                 once: an eligible handyman takes it by picking his day, `FLEXIBLE_DAY_NOTICE_HOURS`
 *                 or more away, one he had closed opening with it, and the held place is released.
 *                 If nobody has `FLEXIBLE_BOOK_HOLDER_DAYS` before the held day (`picks.flex_due`),
 *                 the holder is booked for it with his time to hand it back. From the day it has,
 *                 it is an ordinary booked job: a drop reposts it on that day.
 *   GAPS          a handyman with a free time that starts within `GAP_NOTICE_HOURS` may ask a flexible
 *                 booking's customer whether they want it (`./gaps`); only their yes moves it.
 *                 Anything else that changes the claim's holder or status voids the ask (`setClaim`).
 *   DROPS         a job handed back in his time (`picks.hand_back_minutes`, fixed on the claim when
 *                 the booking is made, for a paid booking or a sick-day cover) goes back up with no
 *                 penalty. Otherwise a job given back inside 48 hours of its start goes back up as
 *                 urgent and Ben is alerted, and `allocation.late_handback` sets his penalty: last in
 *                 line for 7 days with the packer on (still bookable), or barred for a week.
 *   NO PRICE      a price page that goes out with nothing to book (guide range only) is Ben's at once.
 *   ON RECORD     handymen no longer name their own price. The offers already made stay in
 *                 `job_offers`; one still standing lapses at its 24 hours and frees his day
 *                 (`picks.offer_lapse`).
 *
 * Ben's alerts are his existing `unassigned` cards, with the reasons `unclaimed`, `ben_owns`
 * and `dropped_claim`. Every change is a row and its event in the caller's
 * `withBusiness` transaction, with the clocks and notices that follow it queued in the same
 * transaction. Each step takes the job's row lock first, so two steps on one job run one after the
 * other.
 *
 *   ALERTS        WhatsApp to eligible handymen (`picks.alert`): a paid job up to claim alerts every
 *                 one of them. This module chooses who and records it (`picks_alerts`);
 *                 @handy-os/comms sends.
 *
 * NOT HERE: the alerts' words and their delivery (@handy-os/comms `picks-alert.ts`); the customer's
 * words (the comms adapter of `picks.tell_customer`); the price itself (@handy-os/quoting).
 */
import { randomUUID } from 'node:crypto';
import {
  CLAIM_DROP_BAR_DAYS,
  CLAIM_DROP_BAR_WITHIN_HOURS,
  FLEXIBLE_BOOK_HOLDER_DAYS,
  FLEXIBLE_DAY_NOTICE_HOURS,
  FLEXIBLE_HELD_FROM_DAYS,
  greetingFirstName,
  isUuid,
  JOB_UNCLAIMED_ALERT_MINUTES,
  partyActor,
  systemActor,
  type Actor,
  type DiarySlot,
  type EarlyStartHow,
  type FeedPicksView,
  type JobStage,
  type PicksAlertKind,
  type PicksHandymanRefusal,
  type QuotePicksView,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, lockBusinessCapacity, schema, type BusinessScope } from '@handy-os/db';
import { raisePaidWithoutDate, raiseUnassigned, transitionJobStage } from '@handy-os/desk';
import { landlordOwnJobOf } from '@handy-os/identity';
import { liveAgreedPayOf, reviseAgreedPay } from '@handy-os/money';
import {
  flexibleSaleAllowed,
  flexOptionsOf,
  guideRangeOf,
  instantFastTrackPrice,
  loadQuoteVersion,
  instantPriceOf,
  jobAwaitsReview,
  onSiteMinutes,
  PICKS_APPROVER,
  priorityPlaces,
  priorityReachEnds,
  routeBanded,
  tierDays,
  type InstantPageStart,
  type QuoteVersionView,
  withdrawOwnPrice,
} from '@handy-os/quoting';
import {
  addDays,
  betweenJobsMinutes,
  bookedStart,
  capacityOverDays,
  daysFor,
  eligibleForJob,
  jobNeeds,
  daysNeeded,
  keptToTenantDays,
  leadDayEmpty,
  quoteDiary,
  holdSlot,
  loadJobBooking,
  lockDiary,
  MULTI_DAY_SLACK_DAYS,
  requestBookingMove,
  releaseBooking,
  sameDayHalves,
  setTypedDay,
  SLOT_HOLD_MINUTES,
  SlotUnavailableError,
  transferBooking,
  bookingFits,
  ukDay,
  ukInstant,
  diaryMinutes,
  priorityWithheldOn,
  placeTeamPart,
} from '@handy-os/scheduling';
import { customerWindow, publicRouteBand } from '@handy-os/domain';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { assignLead, bookPaidDay, isTreeJob, releaseLead, stillToSchedule } from './assignments';
import { daysFrom, flexibleDays, flexibleThrough, isWeekend, pickableDays } from './flexible';
import { gapViewFor, pendingGapOf, voidGapOffer } from './gap-offers';
import { handBackBarEnds, packedOrder, packerSettings, pricedForOf } from './allocation';
import { packedPlaceOrder, packerFits, resolverAccepts, toldWindowOf } from './day';
import { eligibleHandymen, placeAccepts, placesFor, type PicksHandyman } from './places';
import {
  leadSlotFor,
  twoVisitPlacement,
  twoVisitsSold,
  teamDiaryDates,
  teamPlansFor,
  twoVisitDiaryDates,
  twoVisitPlansFor,
  windowFor,
  type TeamSplitPlan,
} from './team-days';
import { clearProgress } from './job-progress';
import { readHandBackMinutes, readTeamDays } from './settings';
import { supplierPartsFor } from './supplier-orders';
import {
  BOOKING_AGENT_ACTOR,
  bookingStanding,
  hasBookingDecision,
  recordBookingDecision,
} from './booking-skill';
import { shownPost } from './feed-kept';

const {
  assignments,
  bookings,
  checkouts,
  contractorProfiles,
  events,
  feedPosts,
  jobClaims,
  jobOffers,
  jobs,
  parties,
  picksAlerts,
} = schema;

const PICKS = systemActor('picks');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const OPEN_STAGES = ['enquiry', 'scoping', 'chat_scoping', 'quoted'] as const;

/** A handyman's request refused with a word he is told. */
export class PicksRefusal extends Error {
  constructor(readonly refusal: PicksHandymanRefusal) {
    super(`picks refused: ${refusal}`);
    this.name = 'PicksRefusal';
  }
}

/** A customer's booking refused with a word the page says. */
export class PicksBookRefusal extends Error {
  constructor(readonly refusal: 'slot_unavailable' | 'no_day_left' | 'not_instant' | 'already_accepted') {
    super(`picks booking refused: ${refusal}`);
    this.name = 'PicksBookRefusal';
  }
}

// ---------------------------------------------------------------- who may

export { eligibleHandymen, type PicksHandyman };

/** Whether a job still looking for a handyman has none who may claim it. */
export async function nobodyEligible(scope: BusinessScope, jobId: string, now: Date): Promise<boolean> {
  // A plain read, not `lockJob`: nothing on the job is changed here, and a desk turn asks this holding
  // the customer's row, so waiting for a job lock could deadlock with a writer that holds the job and
  // waits for that row.
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.closedAt || !isOpenStage(job.stage)) return false;
  if ((await leadOf(scope, jobId)) || (await liveClaimOf(scope, jobId))) return false;
  return (await eligibleHandymen(scope, jobId, now)).length === 0;
}

/**
 * Whether he holds this job or may claim it now: who, of the handymen, the Feed sends its customer's
 * photos and videos to (docs/compliance/dpia.md, section 2).
 */
export async function holdsOrMayTake(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
  now: Date,
): Promise<boolean> {
  const lead = await leadOf(scope, jobId);
  if (lead) return lead === partyId;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.closedAt || (await jobAwaitsReview(scope, jobId))) return false;
  const claim = await liveClaimOf(scope, jobId);
  if (claim?.status !== 'open' || (await barredUntil(scope, partyId, now))) return false;
  // Nobody may take unplaced tree work: Ben places the team, so the customer's media stays unseen until then.
  if (await isTreeJob(scope, jobId)) return false;
  return (await eligibleHandymen(scope, jobId, now)).some((handyman) => handyman.partyId === partyId);
}

/**
 * When his claiming bar ends, or null when he is free to claim. While the packer is on and a late
 * hand-back puts him last in line instead (`allocation.late_handback`), he is not barred: he is
 * bookable, and `packedOrder` puts him last.
 */
export async function barredUntil(
  scope: BusinessScope,
  partyId: string,
  now: Date,
  /** The caller's own read of the packer's settings (null while it is off), so one decision reads them once. */
  known?: Awaited<ReturnType<typeof packerSettings>>,
): Promise<Date | null> {
  const packer = known === undefined ? await packerSettings(scope) : known;
  if (packer?.lateHandback === 'last_in_line') return null;
  return handBackBarEnds(scope, partyId, now);
}

// ---------------------------------------------------------------- reading a job's state

export async function lockJob(scope: BusinessScope, jobId: string) {
  if (!isUuid(jobId)) throw new PicksRefusal('closed');
  // FOR UPDATE would also refuse the share lock an event naming the job takes on it, and moving a job
  // to another handyman reaches here holding the customer's row: a send settling on the job, waiting
  // on that row, would close a deadlock.
  const [job] = await scope.tx
    .select({
      id: jobs.id,
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      customerPartyId: jobs.customerPartyId,
      progressStep: jobs.progressStep,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  return job ?? null;
}

export async function leadOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [lead] = await scope.tx
    .select({ partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return lead?.partyId ?? null;
}

export async function liveClaimOf(scope: BusinessScope, jobId: string) {
  const [claim] = await scope.tx
    .select()
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, jobId),
        inArray(jobClaims.status, ['awaiting_payment', 'open', 'claimed']),
      ),
    );
  return claim ?? null;
}

const SLOT_ORDER: Record<DiarySlot, number> = { am: 0, full_day: 0, pm: 1, evening: 2 };

const isOpenStage = (stage: string) => (OPEN_STAGES as readonly string[]).includes(stage);
/** A job its handyman has signed off: from here on it is his to put right, never to give back. */
const FINISHED_STAGES: readonly JobStage[] = ['verifying', 'done', 'closed'];

/** The job a live Feed post is of, or null: Handy's own posts and taken-down posts have none to pick. */
export async function jobOfPost(scope: BusinessScope, postId: string): Promise<string | null> {
  if (!isUuid(postId)) return null;
  const [post] = await scope.tx
    .select({ jobId: feedPosts.jobId, status: feedPosts.status })
    .from(feedPosts)
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.id, postId)));
  return post?.status === 'live' ? post.jobId : null;
}

// ---------------------------------------------------------------- once the price page is out

/**
 * The job's price page has gone out. One with nothing to book on it, sold by guide range only (Ben
 * kept it so, or its scope was never judged), is Ben's at once to price or place (`ben_owns`) once a
 * handyman is eligible. While none is, there is nothing he could do and no card goes up: the
 * founder's week lists the job. Run twice, it raises one card.
 */
export async function raiseIfNothingToBook(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<'ben' | 'skipped'> {
  const job = await lockJob(scope, jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage)) return 'skipped';
  // A price still waiting for its check is not out: its release asks again.
  if (await jobAwaitsReview(scope, jobId)) return 'skipped';
  if ((await leadOf(scope, jobId)) || (await liveClaimOf(scope, jobId))) return 'skipped';
  if ((await instantPriceOf(scope, jobId)).instant) return 'skipped';
  if (!(await eligibleForJob(scope, jobId, now)).length) return 'skipped';
  await raiseUnassigned(scope, { jobId, reason: 'ben_owns', by: PICKS, at: now });
  return 'ben';
}

/**
 * A price that stood unsent has just gone to the customer. A job never posted to the Feed is posted
 * now, which asks `raiseIfNothingToBook`; a posted one is asked here.
 */
export async function openSentJob(scope: BusinessScope, jobId: string, now: Date): Promise<void> {
  const job = await lockJob(scope, jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage) || (await leadOf(scope, jobId))) return;
  const [posted] = await scope.tx
    .select({ id: feedPosts.id })
    .from(feedPosts)
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.jobId, jobId)));
  if (posted) {
    await raiseIfNothingToBook(scope, jobId, now);
    return;
  }
  await enqueueJob(
    scope,
    { type: 'feed.post_job', payload: { jobId }, dedupeKey: `feed.post_job:unsent_quote:${jobId}` },
    now,
  );
}

/** Why an unclaimed paid job is Ben's: a Priority one is due sooner, and his card says so. */
const unclaimedReason = ({ priorityThrough }: Pick<ClaimRow, 'priorityThrough'>) =>
  priorityThrough ? ('unclaimed_priority' as const) : ('unclaimed' as const);

/** Only the payment’s original post gets a second round before Ben is alerted (B16). */
export async function alertUnclaimed(
  scope: BusinessScope,
  claimId: string,
  now: Date,
): Promise<'alerted' | 'offered' | 'skipped'> {
  if (!isUuid(claimId)) return 'skipped';
  const named = and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, claimId));
  const [found] = await scope.tx.select({ jobId: jobClaims.jobId }).from(jobClaims).where(named);
  if (!found) return 'skipped';
  // The job first, as the desk's cancel locks it: a cancel that lands first has closed the claim.
  const job = await lockJob(scope, found.jobId);
  const [claim] = await scope.tx.select().from(jobClaims).where(named);
  if (!claim || claim.status !== 'open') return 'skipped';
  if (job?.stage === 'accepted' && !job.closedAt && (await offerPaidRound(scope, claim, now)))
    return 'offered';
  await raiseUnassigned(scope, { jobId: claim.jobId, reason: unclaimedReason(claim), by: PICKS, at: now });
  return 'alerted';
}

// ---------------------------------------------------------------- offers on record

/** More than a half day is whole days; a half day or less keeps the part of the day he chose. */
function slotFor(slot: DiarySlot, minutes: number): DiarySlot {
  if (slot === 'evening') return slot;
  if (minutes > 240) return 'full_day';
  return slot === 'full_day' ? 'am' : slot;
}

/**
 * An offer made before handymen's prices were retired has stood its 24 hours: it lapses, his held
 * day is freed and his own price is withdrawn.
 */
export async function lapseOffer(
  scope: BusinessScope,
  offerId: string,
  now: Date,
): Promise<'lapsed' | 'skipped'> {
  if (!isUuid(offerId)) return 'skipped';
  const named = and(eq(jobOffers.businessId, scope.businessId), eq(jobOffers.id, offerId));
  const [found] = await scope.tx.select({ jobId: jobOffers.jobId }).from(jobOffers).where(named);
  if (!found) return 'skipped';
  await lockJob(scope, found.jobId);
  const [offer] = await scope.tx.select().from(jobOffers).where(named);
  if (!offer || offer.status !== 'standing' || offer.expiresAt > now) return 'skipped';
  await scope.tx.update(jobOffers).set({ status: 'lapsed', outcome: 'lapsed', closedAt: now }).where(named);
  await appendEvent(scope, {
    type: 'job_offer.closed',
    actor: PICKS,
    subjectId: offer.id,
    payload: { outcome: 'lapsed', wonByOfferId: null },
    idempotencyKey: `job_offer.closed:${offer.id}`,
    occurredAt: now,
    jobId: offer.jobId,
    partyId: offer.contractorPartyId,
  });
  const [hold] = await scope.tx
    .select()
    .from(bookings)
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, offer.bookingId)));
  if (hold?.status === 'held' && hold.offerHold)
    await releaseBooking(scope, hold, 'offer_lapsed', PICKS, now);
  await withdrawOwnPrice(scope, { versionId: offer.quoteVersionId, by: PICKS }, now);
  return 'lapsed';
}

// ---------------------------------------------------------------- instant booking and claims

/**
 * The diary of a job nobody holds yet: every eligible handyman's open days for work of these minutes,
 * merged, soonest first, in the shape one handyman's diary has (`quoteDiary`, through the one
 * resolver). The price page's dates and date tiers, and an instant booking, read this. The day the
 * job itself holds is read past, so a customer's own day stays on offer to her; a day that starts
 * while a handyman is barred from claiming is not his to offer. `evenings` adds the evening to the
 * days of a quote that promises it; any other read is daytime only.
 */
export async function picksDiary(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
  /** An emergency on a landlord's plan: every day a diary has, whatever days the tenant gave. */
  anyDay = false,
  evenings = false,
  /** The customer's own booking (the page, its checkout): team days, where switched on, add their dates. */
  team = false,
): Promise<{ dates: Array<{ day: string; slots: DiarySlot[] }>; nextWorkingDay: string | null }> {
  const byDay = new Map<string, Set<DiarySlot>>();
  let nextWorkingDay: string | null = null;
  const own = await loadJobBooking(scope, jobId);
  const ignored = own?.status === 'held' ? own.id : undefined;
  for (const handyman of await eligibleHandymen(scope, jobId, now)) {
    const diary = await quoteDiary(scope, handyman.partyId, Math.max(minutes, 1), now, ignored, evenings);
    if (diary.nextWorkingDay && (!nextWorkingDay || diary.nextWorkingDay < nextWorkingDay))
      nextWorkingDay = diary.nextWorkingDay;
    const bar = await barredUntil(scope, handyman.partyId, now);
    for (const { day, slots } of diary.dates) {
      const open = (slots as DiarySlot[]).filter((slot) => !bar || bar <= bookedStart(day, slot));
      if (!open.length) continue;
      const held = byDay.get(day) ?? new Set<DiarySlot>();
      for (const slot of open) held.add(slot);
      byDay.set(day, held);
    }
  }
  if (team)
    for (const { day, slots } of await sharedDiaryDates(scope, jobId, minutes, now, evenings, !anyDay)) {
      const held = byDay.get(day) ?? new Set<DiarySlot>();
      for (const slot of slots) held.add(slot);
      byDay.set(day, held);
    }
  const diary = {
    dates: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, slots]) => ({ day, slots: [...slots].sort((a, b) => SLOT_ORDER[a] - SLOT_ORDER[b]) })),
    nextWorkingDay,
  };
  return anyDay ? diary : keptToTenantDays(scope, jobId, diary);
}

/**
 * The dates two handymen can share a job no single one can do: a team day's, then, where no team day is
 * open to the customer anywhere in her window, two visits'. Empty while both are off (`allocation.team_days`,
 * `allocation.two_visits`).
 */
export async function sharedDiaryDates(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
  evenings = false,
  /** Two visits too: not for an emergency's any-day booking. */
  twoVisits = true,
): Promise<Array<{ day: string; slots: DiarySlot[] }>> {
  const byDay = new Map<string, Set<DiarySlot>>();
  const dates = [
    ...(await teamDiaryDates(scope, jobId, minutes, now, evenings)),
    ...(twoVisits ? await twoVisitDiaryDates(scope, jobId, minutes, now, evenings) : []),
  ];
  for (const { day, slots } of dates) {
    const held = byDay.get(day) ?? new Set<DiarySlot>();
    for (const slot of slots) held.add(slot);
    byDay.set(day, held);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, slots]) => ({ day, slots: [...slots].sort((a, b) => SLOT_ORDER[a] - SLOT_ORDER[b]) }));
}

/**
 * The parts of today an eligible handyman can still reach and finish the job in, booked now
 * (`sameDayHalves`, his lead time the room kept between jobs): what Handy's price may sell for today,
 * always as Priority. The job's own held place is read past and a barred handyman's parts are not
 * his to offer, as in `picksDiary`. Null when no part of today is left.
 */
export async function picksToday(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
): Promise<{ day: string; slots: DiarySlot[] } | null> {
  const day = ukDay(now);
  const own = await loadJobBooking(scope, jobId);
  const ignored = own?.status === 'held' ? own.id : undefined;
  const lead = await betweenJobsMinutes(scope);
  const open = new Set<DiarySlot>();
  for (const handyman of await eligibleHandymen(scope, jobId, now)) {
    const [capacity] = await capacityOverDays(
      scope,
      {
        contractorPartyId: handyman.partyId,
        from: day,
        days: 1,
        ...(ignored ? { ignoreBookingId: ignored } : {}),
      },
      now,
    );
    const bar = await barredUntil(scope, handyman.partyId, now);
    for (const slot of capacity ? sameDayHalves(capacity, Math.max(minutes, 1), now, lead) : [])
      if (!bar || bar <= bookedStart(day, slot)) open.add(slot);
  }
  const slots = [...open].sort((a, b) => SLOT_ORDER[a] - SLOT_ORDER[b]);
  const kept = await keptToTenantDays(scope, jobId, {
    dates: slots.length ? [{ day, slots }] : [],
    nextWorkingDay: null,
  });
  return kept.dates[0] ?? null;
}

/** The days an eligible handyman's diary could start the job, soonest first: Handy's price's days. */
export async function instantDays(
  scope: BusinessScope,
  jobId: string,
  now: Date,
  anyDay = false,
): Promise<Array<{ day: string; slots: DiarySlot[] }>> {
  const minutes = Math.max((await jobNeeds(scope, jobId)).minutes, 1);
  return (await picksDiary(scope, jobId, minutes, now, anyDay)).dates;
}

/**
 * What Handy's price's page works its days from: the eligible handymen's diary for the lines she
 * keeps, kept to her window, and the version's date tiers.
 */
async function instantPageDiary(scope: BusinessScope, jobId: string, version: QuoteVersionView, now: Date) {
  const kept = version.lines.filter((line) => line.status !== 'declined');
  const minutes = await diaryMinutes(scope, onSiteMinutes(kept), kept);
  // A job a handyman holds offers their diary, as the page does.
  const lead = await leadOf(scope, jobId);
  const diary = lead
    ? await quoteDiary(scope, lead, minutes, now)
    : await picksDiary(scope, jobId, minutes, now, false, false, true);
  const [job] = await scope.tx
    .select({ timeframe: jobs.customerTimeframe, tenantPartyId: jobs.tenantPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  // On a tenant's repair the days they gave are the window.
  const window = customerWindow(job?.tenantPartyId ? null : (job?.timeframe ?? null), ukDay(now));
  const inside = (day: string | null) => day !== null && (window.whole || day <= window.through);
  const dates = diary.dates.filter((date) => inside(date.day));
  const laterDates = diary.dates.length > dates.length;
  // Each tier as the page reads it (apps/api's `recordedQuoteChoices.tiersOf`): Pick a Day's bands
  // count only once the version has priced one. A landlord's page, for a tenant's repair or their
  // own job, sells none.
  const landlords = Boolean(job?.tenantPartyId) || (await landlordOwnJobOf(scope, jobId)) !== null;
  const tiers = (landlords ? [] : (flexOptionsOf(version.flexOptions)?.tiers ?? [])).map(
    ({ routeBands, days, ...option }) => {
      const banded = routeBanded({ routeBands, pricedBands: option.pricedBands });
      return {
        ...option,
        ...(banded ? { routeBands } : {}),
        days: days.map(({ date, routeReason, band }) => ({
          date,
          routeReason,
          ...(banded && band ? { band: publicRouteBand(band) } : {}),
        })),
      };
    },
  );
  return {
    dates,
    laterDates,
    tiers,
    firstDay: addDays(ukDay(now), 1),
    nextWorkingDay: inside(diary.nextWorkingDay) ? diary.nextWorkingDay : null,
    windowEnds: window.whole ? null : window.through,
  };
}

/**
 * Whether a sent quote's page has a day to offer now: a tier's, the diary's where there are no
 * tiers, or one past the customer's window, which the page lets them widen to.
 */
export async function pageOffersDay(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  now: Date,
): Promise<boolean> {
  const { dates, laterDates, tiers, firstDay, nextWorkingDay } = await instantPageDiary(
    scope,
    jobId,
    version,
    now,
  );
  if (laterDates) return true;
  if (!tiers.length) return dates.length > 0;
  const priorityEnds = priorityReachEnds(tiers, firstDay, nextWorkingDay);
  const kept = version.lines.filter((line) => line.status !== 'declined');
  const withheld = await priorityWithheldOn(scope, kept);
  return tiers.some(
    (tier) => !(tier.premium && withheld) && tierDays(tier, dates, firstDay, priorityEnds).length > 0,
  );
}

/** Whether Handy's price's page offers Priority now (apps/api's view): what the desk may say of it. */
export async function instantPagePriority(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  now: Date,
): Promise<boolean> {
  const { tiers, dates, firstDay, nextWorkingDay, windowEnds } = await instantPageDiary(
    scope,
    jobId,
    version,
    now,
  );
  const kept = version.lines.filter((line) => line.status !== 'declined');
  if (await priorityWithheldOn(scope, kept)) return false;
  return priorityPlaces(tiers, dates, firstDay, nextWorkingDay, windowEnds) !== null;
}

/**
 * The parts of today Handy's price's page offers at Priority's price now (apps/api's view): what the
 * desk may say of it. Null where the version sells no Priority or nobody can do it today.
 */
export async function instantPageToday(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  now: Date,
): Promise<{ day: string; slots: DiarySlot[] } | null> {
  const { tiers } = await instantPageDiary(scope, jobId, version, now);
  if (!tiers.some((tier) => tier.premium)) return null;
  const kept = version.lines.filter((line) => line.status !== 'declined');
  if (await priorityWithheldOn(scope, kept)) return null;
  return picksToday(scope, jobId, await diaryMinutes(scope, onSiteMinutes(kept), kept), now);
}

/**
 * What Handy's price's page may offer as a flexible booking now: its last day, and the days she may
 * cross out. Null when the quote does not sell it on these lines (`flexibleSaleAllowed`) or no
 * eligible handyman has a place to hold.
 */
export async function instantPageFlexible(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  /** The keys of the lines she keeps; every line not declined when not given. */
  accepted: readonly string[] | null,
  now: Date,
): Promise<{ through: string; days: string[] } | null> {
  const keys = accepted ?? version.lines.filter((l) => l.status !== 'declined').map((l) => l.lineKey);
  if (!(await flexibleSaleAllowed(scope, version, keys))) return null;
  const kept = version.lines.filter((line) => keys.includes(line.lineKey));
  const minutes = Math.max(await diaryMinutes(scope, onSiteMinutes(kept), kept), 1);
  const through = await flexibleThrough(scope, jobId, now);
  const { tiers, firstDay, nextWorkingDay } = await instantPageDiary(scope, jobId, version, now);
  const priorityEnds = priorityReachEnds(tiers, firstDay, nextWorkingDay);
  const places = await flexiblePlaces(
    scope,
    { jobId, minutes, flexThrough: through, excludedDays: null },
    await eligibleHandymen(scope, jobId, now),
    now,
  );
  if (!places.length) return null;
  // The days she may cross out begin after Priority's reach: no cheaper choice covers a day Priority charges for.
  const noticeEnds = addDays(ukDay(now), FLEXIBLE_DAY_NOTICE_HOURS / 24);
  const from = priorityEnds && addDays(priorityEnds, 1) > noticeEnds ? addDays(priorityEnds, 1) : noticeEnds;
  // Any weekday, none crossed out. Under three weekdays in the window (the customer's named date
  // included) it is not worth offering.
  const days = daysFrom(from, through).filter((day) => !isWeekend(day));
  return days.length < FLEXIBLE_MIN_WEEKDAYS ? null : { through, days };
}

/** The fewest weekdays a window may hold for Let us pick to be offered. */
const FLEXIBLE_MIN_WEEKDAYS = 3;

/**
 * When the instant price's page can start the job: the first day it offers to book; null when it
 * offers no day. The page's days are its calendar's: the eligible handymen's days for the lines she
 * keeps, kept to her window, and where the version carries date tiers, only the days Flex and Pick a
 * Day offer of them (`tierDays`; Priority's reach is no calendar day), worked out as apps/api's view
 * and apps/web's `calendarDays` do. What the desk says of the page's dates reads this.
 */
export async function instantPageStart(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  now: Date,
): Promise<{ day: string } | null> {
  const { dates, tiers, firstDay, nextWorkingDay } = await instantPageDiary(scope, jobId, version, now);
  const priorityEnds = priorityReachEnds(tiers, firstDay, nextWorkingDay);
  const offered = tiers.length
    ? tiers
        .filter((tier) => tier.tier === 'flex' || tier.tier === 'pick_a_day')
        .flatMap((tier) => tierDays(tier, dates, firstDay, priorityEnds).map((date) => date.day))
    : dates.map((date) => date.day);
  const [day] = offered.sort();
  return day ? { day } : null;
}

/**
 * When Handy's price's page can be booked, as the quote message that takes her the link says it: the
 * first day its calendar offers (`instantPageStart`); with none, Priority while the page sells it
 * (`instantPagePriority`), else a part of today at Priority's price (`instantPageToday`); null when it
 * books nothing, where the page says it has no dates (apps/web's express/choice.ts `noDayOnOffer`).
 * Exception 12e9e3d0, 9 Dec 2026: a page sold Priority on its only two days while its quote message
 * said there were no dates online.
 */
export async function instantPageWhen(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  now: Date,
): Promise<InstantPageStart> {
  const start = await instantPageStart(scope, jobId, version, now);
  if (start) return start;
  if (await instantPagePriority(scope, jobId, version, now)) return { day: null, sooner: 'priority' };
  if (await instantPageToday(scope, jobId, version, now)) return { day: null, sooner: 'today' };
  return null;
}

/** The day a claim is for, how long its work takes, and her request to start early with it. */
type ClaimDay = Pick<ClaimRow, 'jobId' | 'day' | 'slot' | 'minutes' | 'earlyStartRequest'> &
  Partial<Pick<ClaimRow, 'checkoutId' | 'soldTier' | 'holdBookingId'>> & {
    /** The quote version and way the customer was sold: whose route the day was priced on. */
    quoteVersionId?: string | null;
    tier?: string | null;
  };
/** A claim's day, and the last day Priority promised where it was sold so. */
type ClaimTerms = ClaimDay & Pick<ClaimRow, 'priorityThrough'>;

/** A paid day stays held past the last day its work could reach, so it never lapses before the visit. */
export const paidHoldEnds = ({ day, minutes }: ClaimDay): Date =>
  ukInstant(addDays(day, daysNeeded(minutes) + MULTI_DAY_SLACK_DAYS), '00:00');

/**
 * Hold a claim's day in the diary of one eligible handyman who can claim it, until `until`: those
 * free to claim now before any still barred, then the one already holding it, then the nearest.
 * Null, with nothing changed, when no such diary can take the day. `paid`: the days the job already
 * holds are sold, so its holder's lapsed week keeps them. `only`: his diary and no other.
 */
export async function holdClaimDay(
  scope: BusinessScope,
  claim: ClaimDay,
  by: Actor,
  until: Date,
  now: Date,
  paid = false,
  only?: string,
  /** The allocation settings the caller ranked its places with; read here only when not given. */
  snapshot?: Awaited<ReturnType<typeof packerSettings>>,
  /** The customer's own booking of the day she bought: where team days are on, two handymen may share it. */
  team = false,
  /** Pick a Day and a tenant's days only, never Let us pick: where two visits are on, the fallback to a team day. */
  twoVisits = false,
) {
  const { jobId, day, slot, minutes } = claim;
  if (day < ukDay(now)) return null;
  const own = await loadJobBooking(scope, jobId);
  if (own?.status === 'confirmed') return null;
  const first = (h: PicksHandyman) => Number(h.partyId === own?.contractorPartyId);
  // A hold a newer checkout of the job made, or one an open checkout waits on, is that payment's: it
  // neither stands in for an older payment nor makes its days sold, so this one is checked against the
  // diary as a new booking. An instant checkout has no booking of its own, only its claim.
  // Sold-day credit comes only from the hold the claim itself recorded (`holdBookingId`): a newer press
  // replaces the job's hold, and a claim written before the hold was recorded has none to claim, so a late
  // payment of either is checked against the diary as a new booking.
  const ownIsPaid = !!own && !!claim.holdBookingId && claim.holdBookingId === own.id;
  const eligible = (await eligibleHandymen(scope, jobId, now)).filter(
    (h) => only === undefined || h.partyId === only,
  );
  const packer = snapshot === undefined ? await packerSettings(scope) : snapshot;
  const bars = new Map<string, Date | null>();
  for (const { partyId } of eligible) bars.set(partyId, await barredUntil(scope, partyId, now, packer));
  const barred = (h: PicksHandyman) => Number(!!bars.get(h.partyId));
  // The packer (`allocation.strategy`), where it is on, chooses among them for this day: the holder,
  // or the handyman the day was priced for, first. Off, a payment books the holder straight in, so a
  // man barred now holds a day only when nobody else can.
  const soldTier = claim.tier ?? claim.soldTier;
  const sold = !!(claim.checkoutId || claim.quoteVersionId || soldTier);
  const soldFor =
    packer && sold
      ? await pricedForOf(scope, jobId, day, {
          checkoutId: claim.checkoutId,
          versionId: claim.quoteVersionId,
          tier: soldTier,
        })
      : null;
  const placeWindow = {
    onDay: day,
    minutes,
    slot: slot === 'am' || slot === 'pm' ? slot : undefined,
    accept: slot,
  } as const;
  const packed = (
    await placesFor(scope, jobId, {
      now,
      handymen: eligible,
      packer,
      // The handyman the sold version priced this day for comes before whoever holds the job: a
      // hold from another checkout is not this payment's choice.
      holder: packer ? (soldFor ?? own?.contractorPartyId ?? (await pricedForOf(scope, jobId, day))) : null,
      window: placeWindow,
    })
  )?.handymen;
  const candidates =
    packed ??
    eligible.sort(
      (a, b) =>
        barred(a) - barred(b) ||
        first(b) - first(a) ||
        (a.miles ?? Infinity) - (b.miles ?? Infinity) ||
        a.partyId.localeCompare(b.partyId),
    );
  // Team days, switched off or never set, never reach this: the locks below are then the single handyman's own.
  const shared = team && only === undefined;
  const teams = shared ? await teamPlansFor(scope, jobId, now) : null;
  const visits = shared && twoVisits ? await twoVisitPlansFor(scope, jobId, now, claim.minutes) : null;
  if (teams || visits) {
    // A team day or two visits are weighed before any lock so every diary this may write, a lead's and a
    // partner's too, is locked once in the one sorted order and two bookings cannot wait on each other.
    const diaries = new Set(candidates.map((h) => h.partyId));
    for (const plan of [...(teams ?? []), ...(visits ?? [])])
      diaries.add(plan.leadPartyId).add(plan.partnerPartyId);
    for (const partyId of [...diaries].sort()) await lockDiary(scope, partyId);
  } else {
    // Every diary this may write, locked in one order, so two bookings cannot wait on each other.
    for (const partyId of candidates.map((h) => h.partyId).sort()) await lockDiary(scope, partyId);
  }
  // Today is held only where he can still get there and finish in that part of the day.
  const lead = day === ukDay(now) ? await betweenJobsMinutes(scope) : null;
  for (const { partyId: contractorPartyId } of candidates) {
    const bar = bars.get(contractorPartyId);
    if (bar && bar > bookedStart(day, slot)) continue;
    const soldDays = paid && ownIsPaid && contractorPartyId === own?.contractorPartyId ? own.days : undefined;
    // The very place the paid claim already holds is not asked to leave room it was made without.
    const stands =
      soldDays &&
      own!.holdExpiresAt > now &&
      own!.firstDay === day &&
      own!.slot === slot &&
      own!.minutes === minutes;
    // Asked first: `holdSlot` gives up the job's old place before it looks, and keeps one it already
    // has without looking at a day since shut.
    const capacities = await capacityOverDays(
      scope,
      {
        contractorPartyId,
        from: day,
        days: daysNeeded(minutes) + MULTI_DAY_SLACK_DAYS,
        ...(own ? { ignoreBookingId: own.id } : {}),
        soldDays,
        ...(stands ? { keptDays: soldDays } : {}),
      },
      now,
    );
    if (!daysFor(capacities, slot, minutes)) continue;
    const reachable: readonly DiarySlot[] | null =
      lead === null || stands ? null : sameDayHalves(capacities[0]!, minutes, now, lead);
    if (reachable && !reachable.includes(slot)) continue;
    // The placer's exact fit binds a new hold: read again under the diary locks, so a place it
    // rejected is never written by the capacity check alone. A hold already sold is kept as it stands.
    if (
      packer &&
      !soldDays &&
      !(await placeAccepts(scope, jobId, contractorPartyId, placeWindow, now, packer))
    )
      continue;
    return holdSlot(
      scope,
      {
        jobId,
        contractorPartyId,
        day,
        slot,
        minutes,
        by,
        soldDays,
        holdMinutes: (until.getTime() - now.getTime()) / MINUTE,
        ...(claim.earlyStartRequest ? { earlyStartRequest: claim.earlyStartRequest } : {}),
      },
      now,
    );
  }
  const teamHeld = teams ? await holdTeamDay(scope, claim, teams, by, until, now, own?.id) : null;
  if (teamHeld || !visits) return teamHeld;
  return holdTeamDay(scope, claim, visits, by, until, now, own?.id, true);
}

/**
 * Where no single handyman could hold the day, and team days are on (`allocation.team_days`) with none of
 * them able to do the job in the customer's time frame: the lead's diary holds the job, for the lead's own
 * lines, on a day the lead has nothing else, and the partner's part is put in theirs on the same day, both
 * or neither. With `twoVisits` (`allocation.two_visits`, tried only when no team day held) the partner's
 * part is instead a half of their own on another day within a week, the drying wait kept (`twoVisitPlacement`). Every diary of the plans is already locked by the caller. Null, with nothing changed, when
 * no pair has the day.
 */
async function holdTeamDay(
  scope: BusinessScope,
  claim: ClaimDay,
  plans: TeamSplitPlan[],
  by: Actor,
  until: Date,
  now: Date,
  ownBookingId?: string,
  /** Two visits (`allocation.two_visits`): the partner's part is on a later day of their own, not the lead's. */
  twoVisits = false,
) {
  const { jobId, day } = claim;
  const window = twoVisits ? await windowFor(scope, jobId, now) : null;
  for (const plan of plans) {
    // Two visits are placed as the picker and the quote placed them: one rule (`twoVisitPlacement`).
    const placed = window
      ? await twoVisitPlacement(scope, jobId, plan, { day, sold: claim.slot }, now, window, ownBookingId)
      : null;
    if (twoVisits && !placed) continue;
    const slot = placed?.leadSlot ?? leadSlotFor(claim.slot, plan.leadDiaryMinutes);
    const visit = placed?.visit ?? null;
    const bar = await barredUntil(scope, plan.leadPartyId, now);
    if (bar && bar > bookedStart(day, slot)) continue;
    if (
      !(await leadDayEmpty(scope, { leadPartyId: plan.leadPartyId, day, ignoreBookingId: ownBookingId }, now))
    )
      continue;
    try {
      // A savepoint: a partner who cannot take their part leaves the lead's hold unwritten too.
      return await scope.tx.transaction(async (tx) => {
        const inner = { ...scope, tx };
        const held = await holdSlot(
          inner,
          {
            jobId,
            contractorPartyId: plan.leadPartyId,
            day,
            slot,
            minutes: plan.leadDiaryMinutes,
            by,
            holdMinutes: (until.getTime() - now.getTime()) / MINUTE,
            ...(claim.earlyStartRequest ? { earlyStartRequest: claim.earlyStartRequest } : {}),
          },
          now,
        );
        // Two visits are a lead's single day; a hold that ran over more would leave the drying wait unmet.
        if (twoVisits && held.days.length !== 1) throw new SlotUnavailableError(day, slot);
        await placeTeamPart(
          inner,
          {
            jobId,
            bookingId: held.bookingId,
            leadPartyId: plan.leadPartyId,
            partnerPartyId: plan.partnerPartyId,
            day,
            ...(visit ? { partnerDay: visit.day } : {}),
            leadSlot: visit ? visit.slot : slot,
            minutes: plan.partnerDiaryMinutes,
            lineIds: plan.partnerLineIds,
            by,
          },
          now,
        );
        return held;
      });
    } catch (error) {
      if (error instanceof SlotUnavailableError) continue;
      throw error;
    }
  }
  return null;
}

/** What a flexible claim's place is found from: the job, its work, and the days it may fall on. */
type FlexTerms = Pick<ClaimRow, 'jobId' | 'minutes' | 'excludedDays'> & { flexThrough: string };

/**
 * The places the eligible handymen could hold a flexible job on, best first: from
 * `FLEXIBLE_HELD_FROM_DAYS` after today up to its last day, past the days she crossed out.
 * `soonest`: a paid job whose place is gone takes any day still far enough off to tell her.
 */
async function flexiblePlaces(
  scope: BusinessScope,
  terms: FlexTerms,
  handymen: readonly PicksHandyman[],
  now: Date,
  soonest = false,
) {
  const own = await loadJobBooking(scope, terms.jobId);
  const search = {
    jobId: terms.jobId,
    partyIds: handymen.map((h) => h.partyId),
    minutes: terms.minutes,
    through: terms.flexThrough,
    excluded: terms.excludedDays ?? [],
    ...(own?.status === 'held' ? { ignoreBookingId: own.id } : {}),
  };
  const from = (days: number) => ({ ...search, from: addDays(ukDay(now), days) });
  const places = await flexibleDays(scope, from(FLEXIBLE_HELD_FROM_DAYS), now);
  if (places.length || !soonest) return places;
  return flexibleDays(scope, from(FLEXIBLE_DAY_NOTICE_HOURS / 24), now);
}

/**
 * Hold a place for a flexible job in the best eligible diary that can take it, those free to claim
 * before any still barred. The day and part of it, or null, with nothing changed, when none can.
 */
async function holdFlexiblePlace(
  scope: BusinessScope,
  terms: FlexTerms & Pick<ClaimRow, 'earlyStartRequest'>,
  by: Actor,
  until: (place: ClaimDay) => Date,
  now: Date,
  paid = false,
  /** The allocation settings the caller decided with; read here only when not given. */
  snapshot?: Awaited<ReturnType<typeof packerSettings>>,
): Promise<{ day: string; slot: DiarySlot } | null> {
  // Switched off or never set, a flexible booking is the single handyman's own path and nothing else.
  if ((await readTeamDays(scope)) === 'off')
    return holdSingleFlexiblePlace(scope, terms, by, until, now, paid, snapshot);
  // Every diary this may write, a team's too, is locked once here in the one sorted order, before any is read,
  // so the single and the team attempts below take no lock that a later one waits on.
  const diaries = new Set((await eligibleHandymen(scope, terms.jobId, now)).map((h) => h.partyId));
  for (const plan of (await teamPlansFor(scope, terms.jobId, now)) ?? [])
    diaries.add(plan.leadPartyId).add(plan.partnerPartyId);
  for (const partyId of [...diaries].sort()) await lockDiary(scope, partyId);
  const single = await holdSingleFlexiblePlace(scope, terms, by, until, now, paid, snapshot);
  if (single) return single;
  // No single handyman has a place: a team day, soonest first, on the days she left open.
  const excluded = new Set(terms.excludedDays ?? []);
  const from = addDays(ukDay(now), paid ? FLEXIBLE_DAY_NOTICE_HOURS / 24 : FLEXIBLE_HELD_FROM_DAYS);
  for (const { day, slots } of await teamDiaryDates(scope, terms.jobId, terms.minutes, now)) {
    if (day < from || day > terms.flexThrough || excluded.has(day)) continue;
    for (const slot of slots) {
      const place = {
        jobId: terms.jobId,
        day,
        slot,
        minutes: terms.minutes,
        earlyStartRequest: terms.earlyStartRequest,
      };
      if (await holdClaimDay(scope, place, by, until(place), now, paid, undefined, snapshot, true))
        return { day, slot };
    }
  }
  return null;
}

async function holdSingleFlexiblePlace(
  scope: BusinessScope,
  terms: FlexTerms & Pick<ClaimRow, 'earlyStartRequest'>,
  by: Actor,
  until: (place: ClaimDay) => Date,
  now: Date,
  paid: boolean,
  snapshot?: Awaited<ReturnType<typeof packerSettings>>,
): Promise<{ day: string; slot: DiarySlot } | null> {
  const handymen = await eligibleHandymen(scope, terms.jobId, now);
  // Locked in one order before any diary is read, so two bookings cannot wait on each other.
  for (const partyId of handymen.map((h) => h.partyId).sort()) await lockDiary(scope, partyId);
  const packer = snapshot === undefined ? await packerSettings(scope) : snapshot;
  const bars = new Map<string, Date | null>();
  for (const { partyId } of handymen) bars.set(partyId, await barredUntil(scope, partyId, now, packer));
  const places = await flexiblePlaces(scope, terms, handymen, now, paid);
  places.sort((a, b) => Number(!!bars.get(a.partyId)) - Number(!!bars.get(b.partyId)));
  if (packer) {
    // The packer picks the day, and then the handyman for it (`holdClaimDay`), from every diary.
    const seen = new Set<string>();
    const distinct = places.filter(
      ({ day, slot }) => !seen.has(`${day}/${slot}`) && !!seen.add(`${day}/${slot}`),
    );
    const ordered = await packedPlaceOrder(
      scope,
      terms.jobId,
      handymen.map((h) => h.partyId),
      distinct,
      now,
      packer.strategy,
    );
    for (const { day, slot } of ordered) {
      const place = {
        jobId: terms.jobId,
        day,
        slot,
        minutes: terms.minutes,
        earlyStartRequest: terms.earlyStartRequest,
      };
      if (await holdClaimDay(scope, place, by, until(place), now, paid, undefined, packer))
        return { day, slot };
    }
    return null;
  }
  for (const { partyId, day, slot } of places) {
    const place = {
      jobId: terms.jobId,
      day,
      slot,
      minutes: terms.minutes,
      earlyStartRequest: terms.earlyStartRequest,
    };
    if (await holdClaimDay(scope, place, by, until(place), now, paid, partyId, packer)) return { day, slot };
  }
  return null;
}

/** Whether a day is still far enough off to tell her of it in time. */
const inTimeToTell = ({ day, slot }: Pick<ClaimRow, 'day' | 'slot'>, now: Date) =>
  bookedStart(day, slot).getTime() - now.getTime() >= FLEXIBLE_DAY_NOTICE_HOURS * HOUR;

/**
 * Hold a paid claim's day until somebody has the job: its own day first, in whichever diary can take
 * it. She picked no day for Priority or a flexible booking, so where its own is gone the claim moves:
 * Priority to the soonest other open day up to the last one promised, a flexible one to the best other
 * place by its last day (`holdFlexiblePlace`). The claim as it now stands, or null, with nothing
 * changed, when no diary can keep her to it.
 */
async function holdPaidDay(
  scope: BusinessScope,
  claim: ClaimRow,
  by: Actor,
  now: Date,
): Promise<ClaimRow | null> {
  const { priorityThrough, flexThrough } = claim;
  // One reading of the settings for every ranking and hold of this recovery.
  const packer = await packerSettings(scope);
  // A flexible place too near to tell her of is no place at all.
  if (
    (!flexThrough || inTimeToTell(claim, now)) &&
    (await holdClaimDay(
      scope,
      claim,
      by,
      paidHoldEnds(claim),
      now,
      true,
      undefined,
      packer,
      true,
      claim.twoVisitsSold,
    ))
  )
    return recordClaimHold(scope, claim, by, now);
  if (flexThrough) {
    const place = await holdFlexiblePlace(
      scope,
      { ...claim, flexThrough },
      by,
      paidHoldEnds,
      now,
      true,
      packer,
    );
    if (!place) return null;
    const moved = await setClaim(
      scope,
      claim,
      { ...place, holdBookingId: await heldBookingOf(scope, claim.jobId) },
      by,
      now,
    );
    if (moved.status === 'open') await queueFlexDue(scope, moved, now);
    return moved;
  }
  if (!priorityThrough) return null;
  const { dates } = await picksDiary(scope, claim.jobId, claim.minutes, now);
  const reach = dates
    .filter((date) => date.day <= priorityThrough)
    .flatMap(({ day, slots }) => slots.map((slot) => ({ day, slot, minutes: claim.minutes })));
  // In reach, the packer's order for the places; as built, the soonest first.
  const inOrder = packer
    ? await packedPlaceOrder(
        scope,
        claim.jobId,
        (await eligibleHandymen(scope, claim.jobId, now)).map((h) => h.partyId),
        reach,
        now,
        packer.strategy,
      )
    : reach;
  for (const { day, slot } of inOrder) {
    const moved = { ...claim, day, slot };
    if (await holdClaimDay(scope, moved, by, paidHoldEnds(moved), now, true, undefined, packer))
      return setClaim(
        scope,
        claim,
        { day, slot, holdBookingId: await heldBookingOf(scope, claim.jobId) },
        by,
        now,
      );
  }
  return null;
}

/**
 * Free the day a job holds for a claim that will not use it. A confirmed booking is not touched, nor a
 * hold an open checkout is waiting to book: that one is another payment's.
 */
async function releaseClaimDay(
  scope: BusinessScope,
  jobId: string,
  reason: 'replaced' | 'payment_failed' | 'slot_taken',
  by: Actor,
  now: Date,
): Promise<void> {
  const held = await loadJobBooking(scope, jobId);
  if (held?.status !== 'held') return;
  const [awaited] = await scope.tx
    .select({ id: checkouts.id })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.bookingId, held.id),
        eq(checkouts.status, 'open'),
      ),
    );
  if (!awaited) await releaseBooking(scope, held, reason, by, now);
}

/**
 * A day shut in the diary holding a paid, unclaimed job's day: hold it in another diary that can take
 * it, or for Priority on another day it promised (`holdPaidDay`). Where none can, nothing is left to
 * claim: the claim is cancelled and the job is Ben's, as paid with no date. `not_claim` when no paid
 * claim waits to be claimed.
 */
export async function rehomeClaimHold(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<'not_claim' | 'moved' | 'undated'> {
  await lockJob(scope, jobId);
  const claim = await liveClaimOf(scope, jobId);
  if (claim?.status !== 'open') return 'not_claim';
  if (await holdPaidDay(scope, claim, PICKS, now)) return 'moved';
  await undate(scope, claim, now);
  return 'undated';
}

/** No diary can keep a paid, unclaimed job's day: nothing is left to claim, and the job is Ben's. */
async function undate(scope: BusinessScope, claim: ClaimRow, now: Date): Promise<void> {
  await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, PICKS, now);
  await releaseClaimDay(scope, claim.jobId, 'slot_taken', PICKS, now);
  await raiseNoDay(scope, claim.jobId, now);
}

/**
 * A paid job with no day is Ben's. For tree work his card is the placement card, which books the qualified
 * team on a day of theirs: the paid customer is never asked to pick a day nobody on the team may take.
 */
async function raiseNoDay(scope: BusinessScope, jobId: string, now: Date): Promise<void> {
  if (await isTreeJob(scope, jobId))
    await raiseUnassigned(scope, { jobId, reason: 'ben_owns', by: PICKS, at: now });
  else await raisePaidWithoutDate(scope, { jobId, by: PICKS, at: now });
}

/**
 * The customer pressed book on Handy's price: the claim waits for their payment, and its day is held
 * in an eligible handyman's diary for `holdMinutes`. Refused when the job is guide only, or no eligible
 * handyman could start it then. Each press is a claim of its own, so a checkout names the
 * day it was opened for even after another replaces it.
 */
export async function startInstantBooking(
  scope: BusinessScope,
  /**
   * `minutes`: the on-site time of the lines the customer kept; every line's when not given.
   * `earlyStartRequest`: Priority's express request to start inside the cancellation period, which
   * the claim keeps for whichever handyman's place it holds or books.
   * `priorityThrough`: Priority with no day picked: the last day it promises, which the claim keeps.
   * `flexible`: no day picked at all, `notDays` the ones she crossed out. A booking names this, or a
   * `day` and its `slot`.
   */
  input: {
    jobId: string;
    day?: string;
    slot?: DiarySlot;
    flexible?: { notDays: readonly string[] };
    by: Actor;
    minutes?: number;
    holdMinutes?: number;
    earlyStartRequest?: { version: number; wording: string; how?: EarlyStartHow };
    priorityThrough?: string | null;
    /** The quote version and way sold, so the day's priced handyman is the one that version recorded. */
    quoteVersionId?: string;
    tier?: string | null;
    /** As on `picksDiary`. */
    anyDay?: boolean;
    /** The quote offers evenings, so a booking may name one. */
    evenings?: boolean;
    /** The allocation settings the caller ordered its places with, so one choice is held under the rules it was ranked by. */
    packer?: Awaited<ReturnType<typeof packerSettings>>;
  },
  now: Date,
): Promise<{ claimId: string; minutes: number }> {
  const job = await lockJob(scope, input.jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage)) throw new PicksBookRefusal('already_accepted');
  if (await leadOf(scope, input.jobId)) throw new PicksBookRefusal('already_accepted');
  if (!(await instantPriceOf(scope, input.jobId)).instant) throw new PicksBookRefusal('not_instant');
  const minutes = Math.max(input.minutes ?? (await jobNeeds(scope, input.jobId)).minutes, 1);
  const live = await liveClaimOf(scope, input.jobId);
  const until = new Date(now.getTime() + (input.holdMinutes ?? SLOT_HOLD_MINUTES) * MINUTE);
  const earlyStartRequest = input.earlyStartRequest
    ? { ...input.earlyStartRequest, requestedAt: now.toISOString() }
    : null;
  const flex = input.flexible
    ? {
        flexThrough: await flexibleThrough(scope, input.jobId, now),
        excludedDays: [],
      }
    : null;
  // Decided once, at the first attempt, and kept on the claim for any paid recovery.
  const twoVisits =
    !flex &&
    twoVisitsSold({ tier: input.tier, priorityThrough: input.priorityThrough, anyDay: input.anyDay });
  let place: { day: string; slot: DiarySlot } | null = null;
  if (!flex) {
    // Today is not the calendar's: only the parts of it somebody can still reach are on offer.
    const days =
      input.day === ukDay(now)
        ? [await picksToday(scope, input.jobId, minutes, now)].filter((d) => d !== null)
        : (await picksDiary(scope, input.jobId, minutes, now, input.anyDay, input.evenings, true)).dates;
    const slot = slotFor(input.slot!, minutes);
    if (days.some((d) => d.day === input.day && d.slots.includes(slot))) place = { day: input.day!, slot };
    if (!place) throw new PicksBookRefusal('slot_unavailable');
  }
  if (live && live.status !== 'awaiting_payment') throw new PicksBookRefusal('already_accepted');
  if (flex)
    place = await holdFlexiblePlace(
      scope,
      { jobId: input.jobId, minutes, earlyStartRequest, ...flex },
      input.by,
      () => until,
      now,
      false,
      input.packer,
    );
  else if (
    !(await holdClaimDay(
      scope,
      {
        jobId: input.jobId,
        ...place!,
        minutes,
        earlyStartRequest,
        quoteVersionId: input.quoteVersionId,
        tier: input.tier,
      },
      input.by,
      until,
      now,
      false,
      undefined,
      input.packer,
      true,
      twoVisits,
    ))
  )
    place = null;
  if (!place) throw new PicksBookRefusal(flex ? 'no_day_left' : 'slot_unavailable');
  if (live) await setClaim(scope, live, { status: 'cancelled', closedAt: now }, input.by, now);
  const claimId = randomUUID();
  await scope.tx.insert(jobClaims).values({
    id: claimId,
    businessId: scope.businessId,
    jobId: input.jobId,
    status: 'awaiting_payment',
    ...place,
    minutes,
    earlyStartRequest,
    priorityThrough: input.priorityThrough ?? null,
    soldTier: input.tier ?? null,
    twoVisitsSold: twoVisits,
    holdBookingId: await heldBookingOf(scope, input.jobId),
    ...flex,
    createdAt: now,
  });
  await appendEvent(scope, {
    type: 'job_claim.opened',
    actor: input.by,
    subjectId: claimId,
    payload: { jobId: input.jobId, urgent: false, status: 'awaiting_payment' },
    idempotencyKey: `job_claim.opened:${claimId}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  return { claimId, minutes };
}

/** The diary hold the job has now: what a paid claim must record as the hold it owns. */
export async function heldBookingOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  return (await loadJobBooking(scope, jobId))?.id ?? null;
}

/**
 * A paid claim keeps the hold its payment is sold on, in the same transaction as the hold that made or
 * kept it, so a later recovery finds it still the claim's own and its sold days stand.
 */
export async function recordClaimHold(
  scope: BusinessScope,
  claim: ClaimRow,
  by: Actor,
  now: Date,
): Promise<ClaimRow> {
  const holdBookingId = await heldBookingOf(scope, claim.jobId);
  return holdBookingId && holdBookingId !== claim.holdBookingId
    ? setClaim(scope, claim, { holdBookingId }, by, now)
    : claim;
}

/** The checkout an instant booking's claim is paid by. */
export async function attachClaimCheckout(
  scope: BusinessScope,
  input: { claimId: string; checkoutId: string; by: Actor },
  now: Date,
): Promise<void> {
  const [claim] = await scope.tx
    .select()
    .from(jobClaims)
    .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, input.claimId)));
  if (!claim || claim.checkoutId === input.checkoutId) return;
  await setClaim(scope, claim, { checkoutId: input.checkoutId }, input.by, now);
}

type ClaimRow = typeof jobClaims.$inferSelect;

/** The one writer of a claim already made. */
export async function setClaim(
  scope: BusinessScope,
  claim: ClaimRow,
  change: Partial<typeof jobClaims.$inferInsert>,
  by: Actor,
  now: Date,
): Promise<ClaimRow> {
  const next = { ...claim, ...change } as ClaimRow;
  // An earlier time asked of this claim's customer no longer stands once the job changes hands or ends.
  if ('status' in change || 'contractorPartyId' in change) await voidGapOffer(scope, claim.jobId, by, now);
  await scope.tx
    .update(jobClaims)
    .set(change)
    .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, claim.id)));
  await appendEvent(scope, {
    type: 'job_claim.changed',
    actor: by,
    subjectId: claim.id,
    payload: {
      status: next.status,
      contractorPartyId: next.contractorPartyId ?? null,
      bookingId: next.bookingId ?? null,
      barsUntil: next.barsUntil ? next.barsUntil.toISOString() : null,
    },
    // A moved day is its own change, even at the instant of the claim's last one.
    idempotencyKey: `job_claim.changed:${claim.id}:${next.status}:${next.checkoutId ?? '-'}:${now.toISOString()}${change.day ? `:${next.day}:${next.slot}` : ''}${change.holdBookingId ? `:hold:${change.holdBookingId}` : ''}`,
    occurredAt: now,
    jobId: claim.jobId,
  });
  return next;
}

/**
 * Whether the claim waiting on this checkout is for one of these places, or for a flexible booking
 * with the same days crossed out: the same choice pressed again is the same payment.
 */
export async function instantCheckoutTakes(
  scope: BusinessScope,
  input: {
    checkoutId: string;
    places: ReadonlyArray<{ day: string; slot: DiarySlot }>;
    flexible?: { notDays: readonly string[] };
    minutes: number;
  },
): Promise<boolean> {
  const [claim] = await scope.tx
    .select({
      day: jobClaims.day,
      slot: jobClaims.slot,
      flexThrough: jobClaims.flexThrough,
      excludedDays: jobClaims.excludedDays,
    })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.checkoutId, input.checkoutId),
        eq(jobClaims.status, 'awaiting_payment'),
      ),
    );
  if (!claim) return false;
  if (input.flexible)
    return (
      claim.flexThrough !== null &&
      (claim.excludedDays ?? []).join() === [...new Set(input.flexible.notDays)].sort().join()
    );
  return (
    claim.flexThrough === null &&
    input.places.some((place) => place.day === claim.day && slotFor(place.slot, input.minutes) === claim.slot)
  );
}

/**
 * A checkout for Handy's price closed with nothing paid (cancelled, expired, refused or replaced): the
 * claim waiting on it is cancelled and the day it held is freed, so offers, alerts and booking work
 * again. Called wherever a checkout closes, and does nothing for one still open or paid, one that
 * waits for no claim, or a second time.
 */
export async function closeInstantCheckout(
  scope: BusinessScope,
  input: { checkoutId: string; by: Actor },
  now: Date,
): Promise<boolean> {
  const [checkout] = await scope.tx
    .select({ jobId: checkouts.jobId, status: checkouts.status })
    .from(checkouts)
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, input.checkoutId)));
  if (!checkout || checkout.status === 'open' || checkout.status === 'paid') return false;
  await lockJob(scope, checkout.jobId);
  const claim = await liveClaimOf(scope, checkout.jobId);
  if (claim?.status !== 'awaiting_payment' || claim.checkoutId !== input.checkoutId) return false;
  await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, input.by, now);
  const refused = checkout.status === 'failed' || checkout.status === 'expired';
  await releaseClaimDay(scope, checkout.jobId, refused ? 'payment_failed' : 'replaced', input.by, now);
  return true;
}

/**
 * The instant booking is paid. Its day is booked to the handyman whose diary holds it, and the dated
 * confirmation names him. Where only a barred man's diary can take it, it goes up on the Feed to
 * claim instead, the customer is told they are booked (no name yet), and Ben's clock starts. A payment
 * that lands after its checkout closed is treated the same way. Where Ben has placed the job while
 * she paid, the day is booked for his handyman and its dated confirmation is her one message. A
 * flexible booking goes up for grabs with its place held, and she is told the day it will be done by.
 * When no diary can take the day, nothing goes up: the job is Ben's as paid with no date (`dated`
 * false). Null when no claim waits for this payment.
 */
export async function instantBookingPaid(
  scope: BusinessScope,
  input: { jobId: string; checkoutId: string },
  now: Date,
): Promise<{ claimId: string; dated: boolean } | null> {
  await lockJob(scope, input.jobId);
  const [claim] = await scope.tx
    .select()
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, input.jobId),
        eq(jobClaims.checkoutId, input.checkoutId),
      ),
    )
    .orderBy(desc(jobClaims.createdAt))
    .limit(1);
  if (!claim) return null;
  if (claim.status !== 'awaiting_payment' && claim.status !== 'cancelled')
    return { claimId: claim.id, dated: true };
  // She pressed again after this checkout, then paid this one: its day is the one paid for.
  const other = await liveClaimOf(scope, input.jobId);
  if (other && other.id !== claim.id) {
    if (other.status !== 'awaiting_payment') return { claimId: other.id, dated: true };
    await setClaim(scope, other, { status: 'cancelled', closedAt: now }, PICKS, now);
  }
  const lead = await leadOf(scope, input.jobId);
  let dated = false;
  if (!lead) {
    const held = await holdPaidDay(scope, claim, PICKS, now);
    if (held)
      dated = held.flexThrough ? await openFlexible(scope, held, now) : await bookForHolder(scope, held, now);
  } else if (claim.status === 'awaiting_payment') {
    // Booking the day sends her its dated confirmation, so no booked message goes besides.
    dated = (await bookForLead(scope, claim, lead, now)) !== null;
  }
  // The lead Ben placed while she paid holds a row worked out before her gift was paid for.
  if (lead)
    await reviseAgreedPay(scope, { jobId: input.jobId, checkoutId: input.checkoutId, by: PICKS, at: now });
  if (!dated) {
    if (claim.status === 'awaiting_payment')
      await setClaim(
        scope,
        claim,
        // A paid flexible booking stays counted as one.
        { status: 'cancelled', closedAt: now, ...(claim.flexThrough ? { openedAt: now } : {}) },
        PICKS,
        now,
      );
    if (!lead) await releaseClaimDay(scope, input.jobId, 'slot_taken', PICKS, now);
    await raiseNoDay(scope, input.jobId, now);
  }
  return { claimId: claim.id, dated };
}

/**
 * What a booked handyman's notice is about beyond the day: a job sold on a scope the quote agent was
 * unsure of is theirs to check, against the customer's photos where there are any. Nobody else
 * checks it first.
 */
export async function bookedAbout(scope: BusinessScope, jobId: string) {
  return (await instantPriceOf(scope, jobId)).checkFirst ? { about: 'check_photos' as const } : {};
}

/** A paid claim goes up for grabs, and she is told she is booked, with no name yet. */
async function openPaid(
  scope: BusinessScope,
  claim: ClaimRow,
  kind: 'booked_instant' | 'booked_flexible',
  now: Date,
): Promise<void> {
  const open = await setClaim(scope, claim, { status: 'open', openedAt: now, closedAt: null }, PICKS, now);
  await afterOpened(scope, open, now);
  if (await isTreeJob(scope, claim.jobId))
    await raiseUnassigned(scope, { jobId: claim.jobId, reason: 'ben_owns', by: PICKS, at: now });
  await enqueueJob(
    scope,
    {
      type: 'picks.tell_customer',
      payload: { jobId: claim.jobId, kind, subjectId: claim.id },
      dedupeKey: `picks.tell_customer:${kind}:${claim.id}`,
    },
    now,
  );
}

async function openFlexible(scope: BusinessScope, claim: ClaimRow, now: Date): Promise<true> {
  await openPaid(scope, claim, 'booked_flexible', now);
  return true;
}

/**
 * The paid day, just held, goes to the handyman whose diary holds it: booked, he the job's lead, with
 * a time to hand it back. Only where that diary is a barred man's, no other having room, does the job
 * go up to claim instead. False when the day cannot be booked after all.
 */
export async function bookForHolder(scope: BusinessScope, claim: ClaimRow, now: Date): Promise<boolean> {
  const { jobId } = claim;
  const contractorPartyId = (await loadJobBooking(scope, jobId))!.contractorPartyId;
  // Tree work is placed by Ben (HAO-1716): the paid job goes up for the vetted tree team and onto his
  // queue, never to whoever's diary held the day.
  if (await isTreeJob(scope, jobId)) {
    await openPaid(scope, claim, 'booked_instant', now);
    return true;
  }
  if (await barredUntil(scope, contractorPartyId, now)) {
    await openPaid(scope, claim, 'booked_instant', now);
    return true;
  }
  const handBackUntil = new Date(now.getTime() + (await readHandBackMinutes(scope)) * MINUTE);
  const bookingId = await bookForLead(scope, claim, contractorPartyId, now, handBackUntil);
  if (!bookingId) return false;
  // The booking's dated confirmation names him to her (ruling 276), and his notice says he is booked.
  await assignLead(scope, { jobId, contractorPartyId, by: PICKS }, now, {
    tellCustomer: false,
    tellHandyman: false,
    ...(claim.checkoutId ? { paidCheckoutId: claim.checkoutId } : {}),
  });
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
  return true;
}

/**
 * The paid day booked for a handyman, and the claim closed as his. The booking's id, or null when his
 * diary cannot take the day.
 */
export async function bookForLead(
  scope: BusinessScope,
  claim: ClaimRow,
  contractorPartyId: string,
  now: Date,
  handBackUntil: Date | null = null,
): Promise<string | null> {
  let bookingId: string;
  try {
    // A savepoint: a refused day leaves the held one as it was, and the payment still settles.
    bookingId = await scope.tx.transaction((tx) =>
      bookPaidDay({ ...scope, tx }, { claim, contractorPartyId, by: PICKS }, now),
    );
  } catch (error) {
    if (error instanceof SlotUnavailableError) return null;
    throw error;
  }
  await setClaim(
    scope,
    claim,
    // A claim already up for grabs keeps when it was paid for.
    {
      status: 'claimed',
      openedAt: claim.openedAt ?? now,
      contractorPartyId,
      claimedAt: now,
      bookingId,
      handBackUntil,
    },
    PICKS,
    now,
  );
  await transitionJobStage(scope, {
    jobId: claim.jobId,
    to: 'scheduled',
    by: PICKS,
    evidence: `booking:${bookingId}`,
    at: now,
  });
  return bookingId;
}

/** When a flexible job nobody has picked is booked to the handyman holding its place. */
const flexDueAt = (day: string): Date => ukInstant(addDays(day, -FLEXIBLE_BOOK_HOLDER_DAYS), '09:00');

async function queueFlexDue(scope: BusinessScope, claim: Pick<ClaimRow, 'id' | 'day' | 'jobId'>, now: Date) {
  // A tree job's held day is moved by a diary closure too, but no clock books it for the holder.
  if (await isTreeJob(scope, claim.jobId)) return;
  await enqueueJob(
    scope,
    {
      type: 'picks.flex_due',
      payload: { claimId: claim.id },
      // A place that moves is due afresh; the run for the place it left finds itself early.
      dedupeKey: `picks.flex_due:${claim.id}:${claim.day}:${now.toISOString()}`,
      runAt: flexDueAt(claim.day),
    },
    now,
  );
}

async function afterOpened(scope: BusinessScope, claim: ClaimRow, now: Date, bookingRound = false) {
  // Tree work is Ben's to place: nothing tells the team to take it, and no clock books it for a diary.
  if (!bookingRound && (await isTreeJob(scope, claim.jobId))) return;
  // The second round has a finite window of its own: no head start can hold anyone’s alert back.
  await enqueueAlert(
    scope,
    {
      jobId: claim.jobId,
      kind: 'claimable',
      subjectId: claim.id,
      ...(bookingRound ? { rest: true } : {}),
    },
    now,
  );
  // A flexible job has days to be picked in; Ben hears of it only if its place cannot be booked.
  if (claim.flexThrough) return queueFlexDue(scope, claim, now);
  await enqueueJob(
    scope,
    {
      type: 'picks.unclaimed',
      payload: { claimId: claim.id },
      dedupeKey: `picks.unclaimed:${claim.id}`,
      runAt: new Date(now.getTime() + JOB_UNCLAIMED_ALERT_MINUTES * MINUTE),
    },
    now,
  );
}

/**
 * Nobody has picked a flexible job's day and its held day is near: it is booked for the handyman
 * holding it, who has his time to hand it back. A place no longer holdable moves to another first.
 * `ben` when only a barred man's diary has room, or its booking is refused: it stays up for grabs and
 * Ben is alerted. `undated` when no diary can do it in time: it is Ben's as paid with no date.
 */
export async function bookUnpickedFlexible(
  scope: BusinessScope,
  claimId: string,
  now: Date,
): Promise<'booked' | 'ben' | 'undated' | 'skipped'> {
  if (!isUuid(claimId)) return 'skipped';
  const named = and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, claimId));
  const [found] = await scope.tx.select({ jobId: jobClaims.jobId }).from(jobClaims).where(named);
  if (!found) return 'skipped';
  const job = await lockJob(scope, found.jobId);
  const [claim] = await scope.tx.select().from(jobClaims).where(named);
  if (!job || job.closedAt || !claim?.flexThrough || claim.status !== 'open') return 'skipped';
  // A clock queued before the job was tree work, or by a move, must not book a diary holder.
  if (await isTreeJob(scope, claim.jobId)) return 'skipped';
  if (now < flexDueAt(claim.day) || (await leadOf(scope, claim.jobId))) return 'skipped';
  const held = await holdPaidDay(scope, claim, PICKS, now);
  if (!held) {
    await undate(scope, claim, now);
    return 'undated';
  }
  // A place moved far enough out is not due yet: its own run books it.
  if (held.day !== claim.day && now < flexDueAt(held.day)) return 'skipped';
  const holder = (await loadJobBooking(scope, held.jobId))!.contractorPartyId;
  if (!(await barredUntil(scope, holder, now)) && (await bookForHolder(scope, held, now))) return 'booked';
  await raiseUnassigned(scope, { jobId: held.jobId, reason: 'unclaimed', by: PICKS, at: now });
  return 'ben';
}

/**
 * He claims a paid job: the first eligible handyman whose diary takes its day gets it. He is its
 * lead, booked on that day with its work as his tasks; the customer is told his name. A flexible job
 * is claimed with the `day` he picks, one of those the Feed offers him: a day he had closed is opened,
 * and the place held for the job is released.
 */
export async function claimJob(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; day?: string },
  now: Date,
): Promise<{ claimId: string; bookingId: string }> {
  const job = await lockJob(scope, input.jobId);
  if (!job || job.closedAt) throw new PicksRefusal('closed');
  const claim = await liveClaimOf(scope, input.jobId);
  if (!claim) throw new PicksRefusal('closed');
  if (claim.status === 'claimed') throw new PicksRefusal('taken');
  if (claim.status !== 'open') throw new PicksRefusal('closed');
  // Ben placed it by hand meanwhile: someone holds it.
  if (await leadOf(scope, input.jobId)) throw new PicksRefusal('taken');
  if (await barredUntil(scope, input.contractorPartyId, now)) throw new PicksRefusal('barred');
  // Tree work is placed by Ben, never claimed from the Feed or by an accepted earlier time.
  if (await isTreeJob(scope, input.jobId)) throw new PicksRefusal('not_eligible');
  const eligible = await eligibleHandymen(scope, input.jobId, now);
  if (!eligible.some((h) => h.partyId === input.contractorPartyId)) throw new PicksRefusal('not_eligible');
  const by = partyActor(input.contractorPartyId);
  let picked: { day: string; slot: DiarySlot } | null = null;
  if (claim.flexThrough) {
    // His diary first: what it offers him must still stand when his day is booked.
    await lockDiary(scope, input.contractorPartyId);
    const choice = (
      await pickableDays(
        scope,
        { ...claim, flexThrough: claim.flexThrough },
        input.contractorPartyId,
        now,
        true,
      )
    ).find((offered) => offered.day === input.day);
    if (!choice) throw new PicksRefusal('day_unavailable');
    picked = { day: choice.day, slot: choice.slot };
    if (choice.closed)
      await setTypedDay(
        scope,
        { partyId: input.contractorPartyId, day: choice.day, isAvailable: true, by },
        now,
      );
  } else if (input.day !== undefined && input.day !== claim.day) {
    throw new PicksRefusal('day_unavailable');
  }
  try {
    const bookingId = await takeClaim(
      scope,
      job,
      claim,
      { contractorPartyId: input.contractorPartyId, picked, by },
      now,
    );
    return { claimId: claim.id, bookingId };
  } catch (error) {
    if (error instanceof SlotUnavailableError) throw new PicksRefusal('day_unavailable');
    throw error;
  }
}

/**
 * Books an open claim to a handyman the caller has found may take it, on its day or the `picked` one:
 * they lead the job, the claim is theirs and the job is scheduled. `SlotUnavailableError` when their
 * diary cannot take it.
 */
export async function takeClaim(
  scope: BusinessScope,
  job: { stage: JobStage },
  claim: ClaimRow,
  input: { contractorPartyId: string; picked: { day: string; slot: DiarySlot } | null; by: Actor },
  now: Date,
): Promise<string> {
  const { contractorPartyId, picked, by } = input;
  const { jobId } = claim;
  // A paid job dropped by the handyman before keeps its place: it passes to him as it stands.
  const standing = await loadJobBooking(scope, jobId);
  const bookingId = await bookPaidDay(scope, { claim: { ...claim, ...picked }, contractorPartyId, by }, now);
  // The customer hears his name once: from the booking's confirmation when this claim books her day,
  // otherwise from the notice for any handyman taking her job (ruling 276).
  await assignLead(scope, { jobId, contractorPartyId, by }, now, {
    tellCustomer: standing?.status === 'confirmed',
    // Booked by someone else's yes, they are told by the notice that says so.
    tellHandyman: by === partyActor(contractorPartyId),
    ...(claim.checkoutId ? { paidCheckoutId: claim.checkoutId } : {}),
  });
  await setClaim(
    scope,
    claim,
    {
      status: 'claimed',
      contractorPartyId,
      claimedAt: now,
      bookingId,
      ...(picked ? { ...picked, pickedAt: now } : {}),
    },
    by,
    now,
  );
  if (stillToSchedule(job.stage))
    await transitionJobStage(scope, {
      jobId,
      to: 'scheduled',
      by,
      evidence: `booking:${bookingId}`,
      at: now,
    });
  return bookingId;
}

/**
 * Whether a job a payment booked him is still his to hand back with no penalty. The last instant of
 * his time counts as inside it.
 */
const mayHandBack = ({ handBackUntil }: Pick<ClaimRow, 'handBackUntil'>, now: Date) =>
  handBackUntil !== null && now <= handBackUntil;

/** The jobs a payment booked him that are still his to hand back with no penalty. */
export async function jobsToHandBack(scope: BusinessScope, partyId: string, now: Date): Promise<string[]> {
  const rows = await scope.tx
    .select({ jobId: jobClaims.jobId })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.contractorPartyId, partyId),
        eq(jobClaims.status, 'claimed'),
        // Inclusive, as `mayHandBack` is.
        gte(jobClaims.handBackUntil, now),
      ),
    );
  return rows.map((row) => row.jobId);
}

/** Until when a job booked to him is his to hand back with no cost, or null when it no longer is. */
export async function handBackUntilOf(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  now: Date,
): Promise<Date | null> {
  const [claim] = await scope.tx
    .select({ handBackUntil: jobClaims.handBackUntil })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, jobId),
        eq(jobClaims.contractorPartyId, partyId),
        eq(jobClaims.status, 'claimed'),
        gte(jobClaims.handBackUntil, now),
      ),
    );
  return claim?.handBackUntil ?? null;
}

/** Whether another handyman could take the claim's day: eligible, not barred, accepted by the booking check. */
async function nextOwnerReachable(
  scope: BusinessScope,
  claim: ClaimRow,
  leaving: string,
  now: Date,
): Promise<boolean> {
  const gaveBack = new Set(
    (
      await scope.tx
        .select({ partyId: jobClaims.contractorPartyId })
        .from(jobClaims)
        .where(
          and(
            eq(jobClaims.businessId, scope.businessId),
            eq(jobClaims.jobId, claim.jobId),
            eq(jobClaims.status, 'dropped'),
          ),
        )
    ).map((row) => row.partyId),
  );
  const packer = await packerSettings(scope);
  for (const { partyId } of await eligibleHandymen(scope, claim.jobId, now)) {
    if (partyId === leaving || gaveBack.has(partyId)) continue;
    if (await barredUntil(scope, partyId, now, packer)) continue;
    if (await resolverAccepts(scope, partyId, claim.jobId, claim.day, claim.minutes, claim.slot, now))
      return true;
  }
  return false;
}

/**
 * He gives back a job he holds from a claim. Handed back within the time a payment's booking gave him,
 * it goes back up on the same day with no bar, and Ben is alerted only if it stays unclaimed; a
 * sick-day replacement gets the same time. After that, or for a job he claimed: inside 48 hours of its
 * start the job goes back up urgent and Ben is alerted at once, and he is barred from claiming for a
 * week, or with the day packer on and `allocation.late_handback` = last_in_line he stays bookable but
 * is last in its order for 7 days (`barredUntil` reads it). Given back after he set off or arrived, it
 * stays in progress without his tap, for whoever takes it next. One he has marked complete is refused:
 * the guarantee sends the handyman who did the work back to put it right.
 */
export async function dropClaim(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string },
  now: Date,
): Promise<{ barredUntil: Date | null; claimId: string }> {
  const job = await lockJob(scope, input.jobId);
  if (!job) throw new PicksRefusal('not_yours');
  const claim = await liveClaimOf(scope, input.jobId);
  if (!claim || claim.status !== 'claimed' || claim.contractorPartyId !== input.contractorPartyId)
    throw new PicksRefusal('not_yours');
  if (job.progressStep === 'complete' || FINISHED_STAGES.includes(job.stage))
    throw new PicksRefusal('finished');
  const by = partyActor(input.contractorPartyId);
  const [booking] = claim.bookingId
    ? await scope.tx
        .select()
        .from(bookings)
        .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, claim.bookingId)))
    : [];
  const startsAt = booking?.startsAt ?? new Date(`${claim.day}T08:00:00Z`);
  const handedBack = mayHandBack(claim, now);
  // A free hand-back to nobody would only drop the customer's day on Ben: the job stays his.
  if (
    handedBack &&
    (await packerSettings(scope)) &&
    !(await nextOwnerReachable(scope, claim, input.contractorPartyId, now))
  )
    throw new PicksRefusal('no_next_owner');
  const bars =
    !handedBack && startsAt.getTime() - now.getTime() <= CLAIM_DROP_BAR_WITHIN_HOURS * HOUR
      ? new Date(now.getTime() + CLAIM_DROP_BAR_DAYS * DAY)
      : null;
  // The customer's paid day stands: the booking waits, with a move to another handyman open on it,
  // until the next claim takes it as it is (`transferBooking`).
  if (booking?.status === 'confirmed' && !booking.moveKind)
    await requestBookingMove(scope, { booking, kind: 'handyman', reason: 'handyman_notice', by }, now);
  await releaseLead(scope, input.jobId, by, now, 'claim_dropped');
  await clearProgress(scope, { jobId: input.jobId, step: job.progressStep, key: claim.id, by }, now);
  await setClaim(
    scope,
    claim,
    { status: 'dropped', droppedAt: now, barsUntil: bars, closedAt: now },
    by,
    now,
  );
  // The day it has is now hers: a flexible job goes back up on it, with no day left to pick.
  const booked = { ...claim, flexThrough: null, excludedDays: null };
  const repostId = await repost(scope, booked, by, now, handedBack ? 'handed_back' : 'dropped_claim');
  return { barredUntil: bars, claimId: repostId };
}

/**
 * A hand-back in time is not urgent. The booking round is urgent but leaves Ben's card to its own
 * clock; manual and dropped reposts flag him at once.
 */
async function repost(
  scope: BusinessScope,
  input: ClaimTerms & Pick<ClaimRow, 'checkoutId'> & Partial<Pick<ClaimRow, 'flexThrough' | 'excludedDays'>>,
  by: Actor,
  now: Date,
  reason: 'handed_back' | 'dropped_claim' | 'unclaimed' | 'booking_round',
): Promise<string> {
  const urgent = reason !== 'handed_back';
  const repostId = randomUUID();
  const [reposted] = await scope.tx
    .insert(jobClaims)
    .values({
      id: repostId,
      businessId: scope.businessId,
      jobId: input.jobId,
      status: 'open',
      day: input.day,
      slot: input.slot,
      minutes: input.minutes,
      checkoutId: input.checkoutId,
      earlyStartRequest: input.earlyStartRequest,
      priorityThrough: input.priorityThrough,
      flexThrough: input.flexThrough ?? null,
      excludedDays: input.excludedDays ?? null,
      urgent,
      openedAt: now,
      createdAt: now,
    })
    .returning();
  await appendEvent(scope, {
    type: 'job_claim.opened',
    actor: by,
    subjectId: repostId,
    payload: { jobId: input.jobId, urgent, status: 'open' },
    idempotencyKey: `job_claim.opened:${repostId}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  await afterOpened(scope, reposted!, now, reason === 'booking_round');
  if (reason === 'handed_back' || reason === 'booking_round') return repostId;
  await raiseUnassigned(scope, {
    jobId: input.jobId,
    reason: reason === 'unclaimed' ? unclaimedReason(input) : reason,
    by: PICKS,
    at: now,
  });
  return repostId;
}

async function offerPaidRound(scope: BusinessScope, claim: ClaimRow, now: Date): Promise<boolean> {
  const { jobId, checkoutId } = claim;
  if (!checkoutId || claim.flexThrough) return false;
  // Settling a checkout opens its existing payment hold. A desk move, hand-back or repost creates
  // a new claim already open, and an abandoned checkout says nothing about another claim's origin.
  const [origin] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.idempotencyKey, `job_claim.opened:${claim.id}`),
        eq(events.type, 'job_claim.opened'),
        eq(events.subjectId, claim.id),
        sql`${events.payload}->>'status' = 'awaiting_payment'`,
      ),
    );
  if (!origin || (await leadOf(scope, jobId)) || (await isTreeJob(scope, jobId))) return false;
  const standing = await bookingStanding(scope, jobId);
  if (!standing || (await hasBookingDecision(scope, jobId, checkoutId))) return false;
  const held = await holdPaidDay(scope, claim, BOOKING_AGENT_ACTOR, now);
  if (!held) return false;
  await setClaim(scope, held, { status: 'cancelled', closedAt: now }, BOOKING_AGENT_ACTOR, now);
  const claimId = await repost(scope, held, BOOKING_AGENT_ACTOR, now, 'booking_round');
  await recordBookingDecision(scope, { jobId, checkoutId, claimId, standing, at: now });
  return true;
}

/**
 * Put a paid job nobody holds back up on the Feed, urgent, on its day. The desk's "move to another
 * handyman" (after releasing him) and Ben's "offer it round" both come here. A job paid and never
 * claimed is posted afresh, so its handymen are alerted again, with its day held; a booked job with a
 * claim open already is left as it is. Null when there is nothing to post: no booking or claim, or no
 * diary that can take an unclaimed job's day.
 */
export async function putBackOnFeed(
  scope: BusinessScope,
  input: { jobId: string; by: Actor },
  now: Date,
): Promise<{ claimId: string } | null> {
  const job = await lockJob(scope, input.jobId);
  if (!job || job.closedAt || (job.stage !== 'scheduled' && job.stage !== 'accepted')) return null;
  if (await leadOf(scope, input.jobId)) return null;
  const live = await liveClaimOf(scope, input.jobId);
  if (job.stage === 'accepted') {
    if (live?.status !== 'open') return null;
    const held = await holdPaidDay(scope, live, input.by, now);
    if (!held) return null;
    await setClaim(scope, held, { status: 'cancelled', closedAt: now }, input.by, now);
    return { claimId: await repost(scope, held, input.by, now, 'unclaimed') };
  }
  if (live?.status === 'open') return { claimId: live.id };
  const booking = await loadJobBooking(scope, input.jobId);
  if (!booking || booking.status !== 'confirmed') return null;
  if (live) await setClaim(scope, live, { status: 'cancelled', closedAt: now }, input.by, now);
  const minutes = Math.max((await jobNeeds(scope, input.jobId)).minutes, 1);
  const claimId = await repost(
    scope,
    {
      jobId: input.jobId,
      day: booking.firstDay,
      slot: booking.slot as DiarySlot,
      minutes,
      checkoutId: live?.checkoutId ?? null,
      earlyStartRequest: booking.earlyStartRequest,
      // A day moved past Priority's promise since is an ordinary booked day.
      priorityThrough:
        live?.priorityThrough && booking.firstDay <= live.priorityThrough ? live.priorityThrough : null,
    },
    input.by,
    now,
    'dropped_claim',
  );
  return { claimId };
}

// ---------------------------------------------------------------- what the Feed shows him

/** The parts listed for the job by merchant, when there are any: never a cost. */
async function partsOf(scope: BusinessScope, jobId: string, partyId: string) {
  const parts = (await supplierPartsFor(scope, [jobId], partyId)).get(jobId);
  return parts ? { parts } : {};
}

/**
 * The picks block on a job's post, as this handyman sees it. Null when the job has nothing to claim
 * or offer for and nothing of his on it (a finished job, a job nobody can pick any more).
 */
export async function feedPicksOf(
  scope: BusinessScope,
  post: { jobId: string | null },
  reader: { partyId: string; plays: boolean },
  now: Date,
): Promise<FeedPicksView | null> {
  if (!post.jobId) return null;
  const jobId = post.jobId;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || (await jobAwaitsReview(scope, jobId))) return null;
  const claim = await liveClaimOf(scope, jobId);
  const open = !job.closedAt && isOpenStage(job.stage) && !claim && !(await leadOf(scope, jobId));
  const claimable = claim?.status === 'open';
  // A tree job's open claim is Ben's to place: the team sees it, with nothing to take or offer.
  const treeJob = claimable && (await isTreeJob(scope, jobId));
  if (!open && !claimable && claim?.status !== 'claimed') return null;

  const guide = await guideRangeOf(scope, jobId);
  if (!guide) return null;
  const bar = reader.plays ? await barredUntil(scope, reader.partyId, now) : null;
  const eligible =
    reader.plays && (await eligibleHandymen(scope, jobId, now)).some((h) => h.partyId === reader.partyId);

  const mine = claim?.status === 'claimed' && claim.contractorPartyId === reader.partyId;
  // The visit's own start, as the drop command reads it, so the warning and the penalty agree.
  const [booked] =
    mine && claim.bookingId
      ? await scope.tx
          .select({ startsAt: bookings.startsAt })
          .from(bookings)
          .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, claim.bookingId)))
      : [];
  const packer = mine ? await packerSettings(scope) : null;
  const yourClaim = mine
    ? {
        day: claim.day,
        slot: claim.slot,
        dropBars:
          (booked?.startsAt ?? new Date(`${claim.day}T08:00:00Z`)).getTime() - now.getTime() <=
          CLAIM_DROP_BAR_WITHIN_HOURS * HOUR,
        // Where the packer is on, a late hand-back puts him last in line instead of barring him.
        ...(packer ? { lateHandback: packer.lateHandback } : {}),
        // Sent once passed too: it is what says the job was booked into his diary, not claimed.
        handBackUntil: claim.handBackUntil?.toISOString() ?? null,
        ...(await partsOf(scope, jobId, reader.partyId)),
      }
    : null;

  let state: FeedPicksView['state'];
  let action: FeedPicksView['action'] = 'none';
  let why: FeedPicksView['why'] = null;
  let flexible: FeedPicksView['flexible'] = null;
  if (yourClaim) {
    state = 'claimed';
    why = 'held_by_you';
    if (claim && mayHandBack(claim, now) && !job.closedAt) action = 'hand_back';
  } else if (claimable) {
    state = 'claimable';
    if (!eligible) {
      state = 'unavailable';
      why = 'not_eligible';
    } else if (bar) {
      state = 'unavailable';
      why = 'barred';
    } else if (treeJob) {
      action = 'none';
    } else if (claim.flexThrough) {
      const terms = { ...claim, flexThrough: claim.flexThrough };
      const offeredDays = await pickableDays(scope, terms, reader.partyId, now, true);
      // His days in the packer's order where it is on; as built, the near-his-other-work order.
      const strategy = (await packerSettings(scope))?.strategy;
      const ordered = strategy
        ? await packedPlaceOrder(
            scope,
            claim.jobId,
            [reader.partyId],
            offeredDays.map((offered) => ({ ...offered, minutes: claim.minutes })),
            now,
            strategy,
          )
        : offeredDays;
      const days = ordered.map(
        ({
          partyId: _,
          jobsThatDay: __,
          minutes: ___,
          ...offered
        }: (typeof ordered)[number] & { minutes?: number }) => offered,
      );
      if (days.length) {
        action = 'pick';
        flexible = { through: claim.flexThrough, days };
      } else {
        state = 'unavailable';
        why = 'no_day';
      }
    } else action = 'claim';
  } else if (open) {
    state = 'open';
    if (!eligible) {
      state = 'unavailable';
      why = 'not_eligible';
    }
  } else {
    state = 'taken';
    why = 'taken';
  }

  // An earlier time: for a flexible job they may take, or one booked to them for a later day.
  const gap =
    claim && ((claimable && !treeJob && eligible && !bar) || yourClaim)
      ? await gapViewFor(scope, claim, reader.partyId, now)
      : null;

  const paid = !!claim && claim.status !== 'awaiting_payment';
  // A flexible job nobody has taken has no day yet, only a place held for it.
  const dated = paid && !(claim.flexThrough && claim.status === 'open');
  return {
    jobId,
    state,
    action,
    why,
    urgent: !!claim?.urgent && claim.status === 'open',
    priority: paid && !!claim.priorityThrough,
    // After the claim the figure is the one agreed on his assignment; before it, the quote's.
    handyPayPence: yourClaim
      ? ((await liveAgreedPayOf(scope, jobId, reader.partyId))?.totalPence ?? guide.handyPayPence)
      : guide.handyPayPence,
    day: dated ? claim.day : null,
    slot: dated ? claim.slot : null,
    flexible,
    gap,
    // At cost, whatever the job's state: never what the customer pays for them.
    materials: {
      lines: guide.materials,
      costPence: guide.materials.reduce((sum, line) => sum + line.costPence, 0),
    },
    yourClaim,
    barredUntil: bar ? bar.toISOString() : null,
  };
}

/** His claims over the last thirty days, newest first, each as its post shows it. */
export async function feedMine(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<{
  barredUntil: string | null;
  items: Array<{ postId: string; title: string; district: string | null; picks: FeedPicksView }>;
}> {
  const since = new Date(now.getTime() - 30 * DAY);
  const claimed = await scope.tx
    .select({ jobId: jobClaims.jobId, at: jobClaims.claimedAt })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.contractorPartyId, partyId),
        gt(jobClaims.claimedAt, since),
      ),
    );
  const latest = new Map<string, number>();
  for (const row of claimed)
    if (row.at) latest.set(row.jobId, Math.max(latest.get(row.jobId) ?? 0, row.at.getTime()));
  const jobIds = [...latest.keys()];
  const posts = jobIds.length
    ? await scope.tx
        .select()
        .from(feedPosts)
        .where(
          and(
            eq(feedPosts.businessId, scope.businessId),
            inArray(feedPosts.jobId, jobIds),
            ne(feedPosts.status, 'taken_down'),
          ),
        )
    : [];
  posts.sort((a, b) => (latest.get(b.jobId!) ?? 0) - (latest.get(a.jobId!) ?? 0));
  const items = [];
  for (const post of posts) {
    const picks = await feedPicksOf(scope, post, { partyId, plays: true }, now);
    if (picks) {
      const { title } = await shownPost(scope, post);
      items.push({ postId: post.id, title, district: post.district, picks });
    }
  }
  const bar = await barredUntil(scope, partyId, now);
  return { barredUntil: bar ? bar.toISOString() : null, items };
}

// ---------------------------------------------------------------- what the customer's page shows

/** The picks part of the customer's price page: Handy's price to book now or the guide range, and what is booked. */
export async function quotePicksView(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<QuotePicksView | null> {
  if (await jobAwaitsReview(scope, jobId)) return null;
  const guide = await guideRangeOf(scope, jobId);
  if (!guide) return null;
  const sale = await instantPriceOf(scope, jobId);
  const instant = sale.instant;
  const claim = await liveClaimOf(scope, jobId);
  const lead = await leadOf(scope, jobId);

  let booked: QuotePicksView['booked'] = null;
  if (claim && claim.status !== 'awaiting_payment') {
    const holder = claim.contractorPartyId
      ? await scope.tx
          .select({ name: parties.displayName })
          .from(parties)
          .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, claim.contractorPartyId)))
      : [];
    const waiting = claim.flexThrough !== null && claim.status === 'open';
    booked = {
      kind: 'instant',
      day: waiting ? null : claim.day,
      slot: waiting ? null : claim.slot,
      doneBy: waiting ? claim.flexThrough : null,
      priority: claim.priorityThrough !== null,
      handyman: holder[0] ? { firstName: greetingFirstName(holder[0].name) ?? 'Your handyman' } : null,
    };
  } else if (lead) {
    const [won] = await scope.tx
      .select({ day: jobOffers.day, slot: jobOffers.slot, name: parties.displayName })
      .from(jobOffers)
      .innerJoin(
        parties,
        and(eq(parties.businessId, jobOffers.businessId), eq(parties.id, jobOffers.contractorPartyId)),
      )
      .where(
        and(
          eq(jobOffers.businessId, scope.businessId),
          eq(jobOffers.jobId, jobId),
          eq(jobOffers.status, 'won'),
        ),
      );
    if (won)
      booked = {
        kind: 'offer',
        day: won.day,
        slot: won.slot,
        doneBy: null,
        priority: false,
        handyman: { firstName: greetingFirstName(won.name) ?? 'Your handyman' },
      };
  }

  const [handyVersion] = await scope.tx
    .select({ deposit: schema.quoteVersions.depositPence, approvedBy: schema.quoteVersions.approvedBy })
    .from(schema.quoteVersions)
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quoteVersions.id, guide.versionId),
      ),
    );

  // What booking Handy's price now costs: the base price, with the fast-track premium where it is sold
  // so.
  const handyVersionView = instant && !booked ? await loadQuoteVersion(scope, guide.versionId) : null;
  const instantPrice = handyVersionView ? await instantFastTrackPrice(scope, handyVersionView) : null;

  return {
    earlier: await earlierTimeOf(scope, jobId, now),
    // A person approved this price, or a handyman holds the job: the page is the ordinary quote page.
    held: Boolean(lead) || (handyVersion?.approvedBy != null && handyVersion.approvedBy !== PICKS_APPROVER),
    mode: instant ? 'instant' : 'guide',
    instant:
      instant && !booked
        ? {
            totalPence: instantPrice?.totalPence ?? guide.handyPricePence,
            depositPence: instantPrice?.depositPence ?? handyVersion?.deposit ?? 0,
            fastTrack: instantPrice?.premiumPence ? { premiumPence: instantPrice.premiumPence } : null,
            checkFirst: sale.checkFirst,
            days: await instantDays(scope, jobId, now),
            // The price page prices these on the lines she keeps (apps/api).
            priority: null,
            flexible: null,
          }
        : null,
    guide: instant ? null : { lowPence: guide.lowPence, highPence: guide.highPence },
    booked,
  };
}

/** The earlier time a handyman has asked this job's customer about, while they can still take it. */
async function earlierTimeOf(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<QuotePicksView['earlier']> {
  const asked = await pendingGapOf(scope, jobId);
  if (!asked || asked.expiresAt <= now) return null;
  const [handyman] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, asked.contractorPartyId)));
  return {
    offerId: asked.id,
    handymanFirstName: greetingFirstName(handyman?.name) ?? 'Your handyman',
    day: asked.day,
    slot: asked.slot,
    answerBy: asked.expiresAt.toISOString(),
  };
}

/** Ben vets a handyman for customer picks: approved by him (or not), and insured until a day (or not). */
export async function vetHandyman(
  scope: BusinessScope,
  input: { partyId: string; approved: boolean; insuredUntil: string | null; by: Actor },
  now: Date,
): Promise<void> {
  await lockBusinessCapacity(scope);
  const [profile] = !isUuid(input.partyId)
    ? []
    : await scope.tx
        .select({ id: contractorProfiles.id, approvedAt: contractorProfiles.approvedAt })
        .from(contractorProfiles)
        .where(
          and(
            eq(contractorProfiles.businessId, scope.businessId),
            eq(contractorProfiles.partyId, input.partyId),
          ),
        );
  if (!profile) throw new RangeError('he has no profile to vet');
  await scope.tx
    .update(contractorProfiles)
    .set({
      approvedAt: input.approved ? (profile.approvedAt ?? now) : null,
      insuredUntil: input.insuredUntil,
      updatedBy: input.by,
      updatedAt: now,
    })
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.id, profile.id)));
  await appendEvent(scope, {
    type: 'contractor.vetted',
    actor: input.by,
    subjectId: profile.id,
    payload: { partyId: input.partyId, approved: input.approved, insuredUntil: input.insuredUntil },
    idempotencyKey: `contractor.vetted:${profile.id}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
}

// ---------------------------------------------------------------- alerts

export interface PicksAlertInput {
  jobId: string;
  kind: PicksAlertKind;
  /** The claim, for a paid job to claim. */
  subjectId: string;
  /** Alert everyone not yet told: after a head start, or together in the booking skill’s round. */
  rest?: boolean;
}

async function enqueueAlert(scope: BusinessScope, input: PicksAlertInput, now: Date, runAt?: Date) {
  await enqueueJob(
    scope,
    {
      type: 'picks.alert',
      payload: { ...input },
      dedupeKey: `picks.alert:${input.kind}:${input.subjectId}${input.rest ? ':rest' : ''}`,
      ...(runAt ? { runAt } : {}),
    },
    now,
  );
}

export interface ChosenPicksAlert {
  alertId: string;
  contractorPartyId: string;
}

/**
 * Who is alerted to a paid job up to claim, recorded one row each (`picks_alerts`), closest first:
 * every eligible handyman who is not barred from claiming and has not dropped this job, while the
 * claim is still open. An `offers` alert queued before those were retired chooses nobody.
 *
 * Run again for the same alert, it answers the handymen it chose the first time and chooses nobody new.
 */
export async function choosePicksAlerts(
  scope: BusinessScope,
  input: PicksAlertInput,
  now: Date,
): Promise<ChosenPicksAlert[]> {
  if (!isUuid(input.jobId) || !isUuid(input.subjectId)) return [];
  const already = await scope.tx
    .select({ alertId: picksAlerts.id, contractorPartyId: picksAlerts.contractorPartyId })
    .from(picksAlerts)
    .where(
      and(
        eq(picksAlerts.businessId, scope.businessId),
        eq(picksAlerts.kind, input.kind),
        eq(picksAlerts.subjectId, input.subjectId),
      ),
    )
    .orderBy(asc(picksAlerts.createdAt), asc(picksAlerts.id));
  if (already.length && !input.rest) return already;
  const alerted = new Set(already.map((row) => row.contractorPartyId));

  const job = await lockJob(scope, input.jobId);
  if (!job || job.closedAt) return [];
  let candidates = await eligibleHandymen(scope, input.jobId, now);
  if (input.kind !== 'claimable') return [];
  const [claim] = await scope.tx
    .select({
      status: jobClaims.status,
      jobId: jobClaims.jobId,
      minutes: jobClaims.minutes,
      day: jobClaims.day,
      slot: jobClaims.slot,
      flexThrough: jobClaims.flexThrough,
      excludedDays: jobClaims.excludedDays,
    })
    .from(jobClaims)
    .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, input.subjectId)));
  if (!claim || claim.jobId !== input.jobId || claim.status !== 'open') return [];
  const dropped = await scope.tx
    .select({ partyId: jobClaims.contractorPartyId })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, input.jobId),
        eq(jobClaims.status, 'dropped'),
      ),
    );
  const gaveBack = new Set(dropped.map((row) => row.partyId));
  const packer = await packerSettings(scope);
  const kept: PicksHandyman[] = [];
  for (const handyman of candidates)
    if (!gaveBack.has(handyman.partyId) && !(await barredUntil(scope, handyman.partyId, now, packer)))
      kept.push(handyman);
  candidates = kept.filter((handyman) => !alerted.has(handyman.partyId));
  // The rest wave read again after an interruption sends every saved notice once more; the gate keys each by its alert.
  if (!candidates.length) return input.rest ? already : [];

  const day = ukDay(now);
  // Where the packer is on, its pick hears at once and everyone else after `allocation.head_start_minutes`.
  // Who can take this very claim: its fixed day and part of it, or the days the picker would offer each
  // handyman (`pickableDays`: the soonest she can be told of, past the days she crossed out and the
  // job's own hold, closed days he may open).
  const claimFits = async (partyIds: string[], window: Parameters<typeof packerFits>[4]) =>
    packerFits(scope, input.jobId, partyIds, now, window);
  let fits: Awaited<ReturnType<typeof packerFits>> | null = null;
  if (packer) {
    const base = { persist: false, strategy: packer.strategy, minutes: claim.minutes };
    if (claim.flexThrough) {
      fits = new Map();
      for (const handyman of candidates) {
        const open = new Set(
          (
            await pickableDays(
              scope,
              {
                jobId: input.jobId,
                minutes: claim.minutes,
                flexThrough: claim.flexThrough,
                excludedDays: claim.excludedDays,
              },
              handyman.partyId,
              now,
              true,
            )
          ).map((offered) => offered.day),
        );
        const one = await claimFits([handyman.partyId], {
          ...base,
          from: day,
          through: claim.flexThrough,
          accept: true,
          excluded: daysFrom(day, claim.flexThrough).filter((d) => !open.has(d)),
        });
        for (const [partyId, fit] of one) fits.set(partyId, fit);
      }
    } else {
      fits = await claimFits(
        candidates.map((h) => h.partyId),
        {
          ...base,
          onDay: claim.day,
          accept: claim.slot,
          ...(claim.slot === 'am' || claim.slot === 'pm' ? { slot: claim.slot } : {}),
        },
      );
      // The packer's fit only ranks. Whether he can take the claim is the booking check itself, the
      // one claiming and transferring run, so a handyman it would refuse never gets the head start.
      for (const [partyId, fit] of fits) {
        if (fit.bandRank === null) continue;
        const taken = await resolverAccepts(
          scope,
          partyId,
          input.jobId,
          claim.day,
          claim.minutes,
          claim.slot,
          now,
        );
        if (!taken) fits.set(partyId, { ...fit, bandRank: null, firstDay: null, places: [] });
      }
    }
  }
  const packed = packer ? await packedOrder(scope, input.jobId, candidates, fits!, null, now, packer) : null;
  if (packed) {
    candidates = packed;
    // A head start goes only to one who can take this claim; with nobody fitting, all hear at once.
    const canTake = fits!.get(candidates[0]!.partyId)?.bandRank != null;
    if (!input.rest && packer!.headStartMinutes > 0 && candidates.length > 1 && canTake) {
      await enqueueAlert(
        scope,
        { ...input, rest: true },
        now,
        new Date(now.getTime() + packer!.headStartMinutes * 60_000),
      );
      candidates = candidates.slice(0, 1);
    }
  } else
    candidates.sort(
      (a, b) =>
        (a.miles ?? Number.POSITIVE_INFINITY) - (b.miles ?? Number.POSITIVE_INFINITY) ||
        a.partyId.localeCompare(b.partyId),
    );

  const chosen: ChosenPicksAlert[] = [];
  for (const [index, handyman] of candidates.entries()) {
    const alertId = randomUUID();
    // A millisecond apart, so the order they were chosen in (closest first) is the order they are read back in.
    const createdAt = new Date(now.getTime() + index);
    await scope.tx.insert(picksAlerts).values({
      id: alertId,
      businessId: scope.businessId,
      jobId: input.jobId,
      contractorPartyId: handyman.partyId,
      kind: input.kind,
      subjectId: input.subjectId,
      day,
      createdAt,
    });
    await appendEvent(scope, {
      type: 'picks_alert.chosen',
      actor: PICKS,
      subjectId: alertId,
      payload: {
        jobId: input.jobId,
        contractorPartyId: handyman.partyId,
        kind: input.kind,
        subjectId: input.subjectId,
      },
      idempotencyKey: `picks_alert.chosen:${input.kind}:${input.subjectId}:${handyman.partyId}`,
      occurredAt: now,
      jobId: input.jobId,
      partyId: handyman.partyId,
    });
    chosen.push({ alertId, contractorPartyId: handyman.partyId });
  }
  return input.rest ? [...already, ...chosen] : chosen;
}

const STARTED_STAGES: readonly string[] = ['in_progress', 'verifying', 'done', 'closed', 'cancelled'];

export type ShutDayCover =
  | { kind: 'moved'; partyId: string }
  /** The clash is out of date: the booking is already with a handyman whose diary holds it. */
  | { kind: 'stale' }
  | { kind: 'none' };

/**
 * A handyman shut a booked day: while the packer is on, the customer keeps the day and the price
 * and another eligible handyman takes it, the packer's pick among those free that day (HAO-876,
 * "sick day"). He has the usual hour to hand it back. `none`, with nothing changed: the packer is off, the
 * booking is not one confirmed single day, the work has begun or has no start, or nobody can take
 * the day, so she is sent the date picker as ruling 252 set. `stale`: his diary can take the day again,
 * as after an earlier hand-on, so a replayed clash moves nothing and she is sent nothing.
 * Caller holds the job's lock.
 */
export async function handOnShutDay(scope: BusinessScope, jobId: string, now: Date): Promise<ShutDayCover> {
  const none: ShutDayCover = { kind: 'none' };
  const packer = await packerSettings(scope);
  if (!packer) return none;
  const booking = await loadJobBooking(scope, jobId);
  const lead = await leadOf(scope, jobId);
  if (!booking || booking.status !== 'confirmed' || !lead || daysNeeded(booking.minutes) > 1) return none;
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return none;
  const others = (await eligibleHandymen(scope, jobId, now)).filter((h) => h.partyId !== lead);
  // Every diary this reads or tries, in the one sorted order holdClaimDay takes them, before any transfer.
  for (const partyId of [lead, ...others.map((h) => h.partyId)].sort()) await lockDiary(scope, partyId);
  // A replayed or delayed clash finds the day open again, or already handed on: nothing to do, even
  // once the visit has started, so a covered day never raises a clash card afterwards.
  if (await bookingFits(scope, booking, lead, now)) return { kind: 'stale' };
  // Work that has begun, or a booking with no start, is never handed on: she is asked as built.
  if (!booking.startsAt || booking.startsAt <= now || STARTED_STAGES.includes(job.stage)) return none;
  if (!others.length) return none;
  const placed = await placesFor(scope, jobId, {
    now,
    handymen: others,
    packer,
    window: {
      onDay: booking.firstDay,
      // The booked half and length, so a handyman who cannot take that part of the day is not weighed.
      slot: booking.slot === 'am' || booking.slot === 'pm' ? booking.slot : undefined,
      minutes: booking.minutes,
      accept: booking.slot,
      // The window already sold stays: cover arrives inside it.
      told: await toldWindowOf(scope, jobId),
    },
  });
  // Only a handyman the placer's exact fit accepts is tried; the capacity check alone never books a
  // place it rejected.
  const ordered = placed?.handymen.filter((h) => placed.fits.get(h.partyId)?.bandRank != null);
  for (const { partyId } of ordered ?? []) {
    try {
      await transferBooking(scope, { bookingId: booking.id, toContractorPartyId: partyId, by: PICKS }, now);
    } catch (error) {
      // His diary cannot take the day: the next in the packer's order is tried. Nothing was written.
      if (error instanceof SlotUnavailableError) continue;
      throw error;
    }
    await releaseLead(scope, jobId, PICKS, now, 'reassigned');
    await assignLead(scope, { jobId, contractorPartyId: partyId, by: PICKS }, now);
    const claim = await liveClaimOf(scope, jobId);
    const handBackUntil = new Date(now.getTime() + (await readHandBackMinutes(scope)) * 60_000);
    if (claim?.status === 'claimed')
      await setClaim(scope, claim, { contractorPartyId: partyId, claimedAt: now, handBackUntil }, PICKS, now);
    else if (!claim) {
      // A booking the desk made has no Feed record to hand back from: give it one, claimed by him on the
      // booking's own day, so the usual hand-back (and its repost on the same date) works for him.
      const claimId = randomUUID();
      await scope.tx.insert(jobClaims).values({
        id: claimId,
        businessId: scope.businessId,
        jobId,
        status: 'claimed',
        day: booking.firstDay,
        slot: booking.slot,
        minutes: booking.minutes,
        earlyStartRequest: booking.earlyStartRequest ?? null,
        openedAt: now,
        createdAt: now,
        contractorPartyId: partyId,
        claimedAt: now,
        bookingId: booking.id,
        handBackUntil,
      });
      await appendEvent(scope, {
        type: 'job_claim.opened',
        actor: PICKS,
        subjectId: claimId,
        payload: { jobId, urgent: false, status: 'claimed' },
        idempotencyKey: `job_claim.opened:${claimId}`,
        occurredAt: now,
        jobId,
      });
    }
    return { kind: 'moved', partyId };
  }
  return none;
}

/**
 * The nightly pass of the day packer (`allocation.strategy`): a held place no handyman has picked
 * moves to a better-packed day inside the customer's window, in the order the strategy gives. A place
 * already first, one too near to tell her of, or one no diary can move to stays. Returns the number
 * moved; nothing runs while the packer is off.
 */
export async function repackHeldPlaces(scope: BusinessScope, now: Date): Promise<number> {
  let moved = 0;
  for (const id of await heldPlaceIds(scope)) moved += await repackHeldPlace(scope, id, now);
  return moved;
}

/** The open flexible claims no handyman has picked, oldest first. The worker moves each in its own transaction. */
export async function heldPlaceIds(scope: BusinessScope): Promise<string[]> {
  if (!(await packerSettings(scope))) return [];
  const held = await scope.tx
    .select({ id: jobClaims.id })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.status, 'open'),
        isNotNull(jobClaims.flexThrough),
        isNull(jobClaims.contractorPartyId),
        isNull(jobClaims.pickedAt),
      ),
    )
    .orderBy(asc(jobClaims.createdAt), asc(jobClaims.id));
  return held.map((row) => row.id);
}

/**
 * Re-pack one held place: the job's lock first, then the claim and its diaries rechecked under it, so
 * a checkout or claim holding the job never waits on diaries this pass holds. 1 when it moved.
 */
export async function repackHeldPlace(scope: BusinessScope, claimId: string, now: Date): Promise<number> {
  const packer = await packerSettings(scope);
  if (!packer) return 0;
  const [found] = await scope.tx
    .select({ jobId: jobClaims.jobId })
    .from(jobClaims)
    .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, claimId)));
  if (!found) return 0;
  const job = await lockJob(scope, found.jobId);
  const claim = await liveClaimOf(scope, found.jobId);
  if (
    !job ||
    job.closedAt ||
    !claim ||
    claim.id !== claimId ||
    claim.status !== 'open' ||
    !claim.flexThrough ||
    claim.contractorPartyId ||
    claim.pickedAt
  )
    return 0;
  const handymen = await eligibleHandymen(scope, claim.jobId, now);
  for (const partyId of handymen.map((h) => h.partyId).sort()) await lockDiary(scope, partyId);
  const terms = { ...claim, flexThrough: claim.flexThrough };
  const places = await flexiblePlaces(scope, terms, handymen, now, true);
  const seen = new Set<string>();
  const distinct = [{ day: claim.day, slot: claim.slot }, ...places].filter(
    ({ day, slot }) => !seen.has(`${day}/${slot}`) && !!seen.add(`${day}/${slot}`),
  );
  const ordered = await packedPlaceOrder(
    scope,
    claim.jobId,
    handymen.map((h) => h.partyId),
    distinct,
    now,
    packer.strategy,
  );
  for (const place of ordered) {
    if (place.day === claim.day && place.slot === claim.slot) return 0;
    if (!inTimeToTell(place, now)) continue;
    const next = { ...claim, ...place };
    if (await holdClaimDay(scope, next, PICKS, paidHoldEnds(next), now, true, undefined, packer)) {
      const changed = await setClaim(
        scope,
        claim,
        { ...place, holdBookingId: await heldBookingOf(scope, claim.jobId) },
        PICKS,
        now,
      );
      await queueFlexDue(scope, changed, now);
      return 1;
    }
  }
  return 0;
}

/**
 * Places in the order the active strategy would book them, for a customer who named no day (Priority's
 * reach): each weighed by the best fit any eligible handyman has on its day. As built, or with fewer
 * than two places, the order given.
 */
export async function orderPlacesByStrategy<P extends { day: string }>(
  scope: BusinessScope,
  jobId: string,
  places: readonly P[],
  now: Date,
  /** The settings the caller will hold the chosen place under; read here only when not given. */
  snapshot?: Awaited<ReturnType<typeof packerSettings>>,
): Promise<P[]> {
  const packer = snapshot === undefined ? await packerSettings(scope) : snapshot;
  if (!packer || places.length < 2) return [...places];
  const handymen = await eligibleHandymen(scope, jobId, now);
  return packedPlaceOrder(
    scope,
    jobId,
    handymen.map((h) => h.partyId),
    places,
    now,
    packer.strategy,
  );
}
