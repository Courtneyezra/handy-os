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
 *                 it gets it. Ben is alerted if nobody has claimed it 30 minutes after it went up
 *                 (`picks.unclaimed`). A checkout that closes unpaid cancels its claim and frees
 *                 the day (`closeInstantCheckout`). A paid day no diary can hold is Ben's, as a job
 *                 paid with no date (`paid_without_date`), and nothing goes up to claim.
 *   DROPS         a job handed back in his time goes back up with no bar. Otherwise a job given back
 *                 inside 48 hours of its start bars him from claiming for a week; it goes back up
 *                 as urgent and Ben is alerted.
 *   NO PRICE      a price page that goes out with nothing to book (guide range only) is Ben's at once.
 *   ON RECORD     handymen no longer name their own price. The offers already made stay in
 *                 `job_offers`; one still standing lapses at its 24 hours and frees his day
 *                 (`picks.offer_lapse`).
 *
 * Ben's alerts are his existing `unassigned` cards, with the reasons `unclaimed`, `ben_owns`,
 * `nobody_to_offer` and `dropped_claim`. Every change is a row and its event in the caller's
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
  greetingFirstName,
  HANDY_AI_WINDOW_DAYS,
  isUuid,
  JOB_UNCLAIMED_ALERT_MINUTES,
  partyActor,
  systemActor,
  type Actor,
  type DiarySlot,
  type FeedPicksView,
  type PicksNotEligible,
  type PicksAlertKind,
  type PicksHandymanRefusal,
  type QuotePicksView,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { raiseCheckFirst, raisePaidWithoutDate, raiseUnassigned, transitionJobStage } from '@handy-os/desk';
import {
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
  type QuoteVersionView,
  withdrawOwnPrice,
} from '@handy-os/quoting';
import {
  addDays,
  bookedStart,
  capacityOverDays,
  daysFor,
  distanceMiles,
  eligibleForJob,
  jobNeeds,
  normaliseSkill,
  daysNeeded,
  quoteDiary,
  holdSlot,
  loadJobBooking,
  lockDiary,
  MULTI_DAY_SLACK_DAYS,
  requestBookingMove,
  releaseBooking,
  SLOT_HOLD_MINUTES,
  SlotUnavailableError,
  ukDay,
  ukInstant,
  diaryMinutes,
} from '@handy-os/scheduling';
import { customerWindow, routeBandLabel } from '@handy-os/domain';
import { and, asc, desc, eq, gt, gte, inArray, isNull, ne } from 'drizzle-orm';
import { assignLead, bookPaidDay, releaseLead } from './assignments';
import { readHandBackMinutes } from './settings';
import { shownPost } from './feed-kept';

const {
  assignments,
  bookings,
  checkouts,
  contractorProfiles,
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
  constructor(readonly refusal: 'slot_unavailable' | 'not_instant' | 'already_accepted') {
    super(`picks booking refused: ${refusal}`);
    this.name = 'PicksBookRefusal';
  }
}

// ---------------------------------------------------------------- who may

export interface PicksHandyman {
  partyId: string;
  firstName: string;
  rating: number | null;
  /** How far the job is from his base; null for a job with no place yet. */
  miles: number | null;
}

/**
 * The handymen who may claim this job: vetted on `now`'s day, covering every skill and
 * accreditation it needs, and with it inside their radius (`eligibleForJob` in @handy-os/scheduling,
 * which the price writer asks too).
 */
export async function eligibleHandymen(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<PicksHandyman[]> {
  return (await eligibleForJob(scope, jobId, now)).map((handyman) => ({
    partyId: handyman.partyId,
    firstName: greetingFirstName(handyman.name) ?? 'Handyman',
    rating: handyman.rating,
    miles: handyman.miles,
  }));
}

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

/** A handyman's profile as the eligibility rule reads it. */
interface EligibilityRow {
  skills: string[];
  accreditations: string[];
  lat: number | null;
  lng: number | null;
  radius: number;
  approvedAt: Date | null;
  insuredUntil: string | null;
  erasedAt: Date | null;
}

/**
 * The one eligibility rule, for one handyman and one job: why he may not take it, in the order it is
 * checked, or null with how far it is from his base. `trades` are the job's skills he does not have.
 */
function standingFor(
  row: EligibilityRow,
  needs: Awaited<ReturnType<typeof jobNeeds>>,
  now: Date,
  today: string,
): { why: null; miles: number | null } | { why: PicksNotEligible['reason']; trades: string[] } {
  if (row.erasedAt || !row.approvedAt || row.approvedAt > now) return { why: 'not_approved', trades: [] };
  if (!row.insuredUntil || row.insuredUntil < today) return { why: 'not_insured', trades: [] };
  const has = new Set(row.skills.map(normaliseSkill));
  const trades = needs.skills.filter((skill) => !has.has(skill));
  if (trades.length) return { why: 'trade', trades };
  const accredited = new Set(row.accreditations.map(normaliseSkill));
  if (!needs.accreditations.every((a) => accredited.has(a))) return { why: 'accreditation', trades: [] };
  if (!needs.location) return { why: null, miles: null };
  if (row.lat === null || row.lng === null) return { why: 'area', trades: [] };
  const miles = distanceMiles({ latitude: row.lat, longitude: row.lng }, needs.location);
  return miles > row.radius ? { why: 'area', trades: [] } : { why: null, miles };
}

/**
 * Why this handyman may not offer for or claim this job, by the same rule `eligibleHandymen` uses:
 * the Feed tells him, so an empty Feed says what is in his way and not that he is up to date. Null
 * when he may, and for somebody with no profile.
 */
export async function notEligibleFor(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
  now: Date,
): Promise<PicksNotEligible | null> {
  const [row] = await scope.tx
    .select({
      skills: contractorProfiles.skills,
      accreditations: contractorProfiles.accreditations,
      lat: contractorProfiles.baseLatitude,
      lng: contractorProfiles.baseLongitude,
      radius: contractorProfiles.radiusMiles,
      approvedAt: contractorProfiles.approvedAt,
      insuredUntil: contractorProfiles.insuredUntil,
      erasedAt: parties.erasedAt,
    })
    .from(contractorProfiles)
    .innerJoin(
      parties,
      and(eq(parties.businessId, contractorProfiles.businessId), eq(parties.id, contractorProfiles.partyId)),
    )
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));
  if (!row) return null;
  // The rule that decides is `eligibleForJob`: this only says which part of it he falls at.
  if ((await eligibleForJob(scope, jobId, now)).some((handyman) => handyman.partyId === partyId)) return null;
  const stands = standingFor(row, await jobNeeds(scope, jobId), now, ukDay(now));
  // Cleared on every count here and still not eligible: he no longer works with the business.
  return stands.why ? { reason: stands.why, trades: stands.trades } : { reason: 'not_approved', trades: [] };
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
  return (await eligibleHandymen(scope, jobId, now)).some((handyman) => handyman.partyId === partyId);
}

/** When his claiming bar ends, or null when he is free to claim. */
export async function barredUntil(scope: BusinessScope, partyId: string, now: Date): Promise<Date | null> {
  const [row] = await scope.tx
    .select({ until: jobClaims.barsUntil })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.contractorPartyId, partyId),
        gt(jobClaims.barsUntil, now),
      ),
    )
    .orderBy(desc(jobClaims.barsUntil))
    .limit(1);
  return row?.until ?? null;
}

// ---------------------------------------------------------------- reading a job's state

async function lockJob(scope: BusinessScope, jobId: string) {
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
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  return job ?? null;
}

async function leadOf(scope: BusinessScope, jobId: string): Promise<string | null> {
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

async function liveClaimOf(scope: BusinessScope, jobId: string) {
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

const SLOT_ORDER: Record<DiarySlot, number> = { am: 0, full_day: 0, pm: 1 };

const isOpenStage = (stage: string) => (OPEN_STAGES as readonly string[]).includes(stage);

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
 * kept it so, or its scope was never judged), is Ben's at once to price or place: as
 * `nobody_to_offer` while no handyman is eligible, else `ben_owns`. Run twice, it raises one card.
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
  const eligible = await eligibleForJob(scope, jobId, now);
  await raiseUnassigned(scope, {
    jobId,
    reason: eligible.length ? 'ben_owns' : 'nobody_to_offer',
    by: PICKS,
    at: now,
  });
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

/** A paid job still unclaimed thirty minutes after it went up: Ben is alerted. */
export async function alertUnclaimed(
  scope: BusinessScope,
  claimId: string,
  now: Date,
): Promise<'alerted' | 'skipped'> {
  if (!isUuid(claimId)) return 'skipped';
  const [claim] = await scope.tx
    .select()
    .from(jobClaims)
    .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, claimId)));
  if (!claim || claim.status !== 'open') return 'skipped';
  await raiseUnassigned(scope, { jobId: claim.jobId, reason: unclaimedReason(claim), by: PICKS, at: now });
  return 'alerted';
}

// ---------------------------------------------------------------- offers on record

/** More than a half day is whole days; a half day or less keeps the part of the day he chose. */
function slotFor(slot: DiarySlot, minutes: number): DiarySlot {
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
 * while a handyman is barred from claiming is not his to offer.
 */
export async function picksDiary(
  scope: BusinessScope,
  jobId: string,
  minutes: number,
  now: Date,
): Promise<{ dates: Array<{ day: string; slots: DiarySlot[] }>; nextWorkingDay: string | null }> {
  const byDay = new Map<string, Set<DiarySlot>>();
  let nextWorkingDay: string | null = null;
  const own = await loadJobBooking(scope, jobId);
  const ignored = own?.status === 'held' ? own.id : undefined;
  for (const handyman of await eligibleHandymen(scope, jobId, now)) {
    const diary = await quoteDiary(scope, handyman.partyId, Math.max(minutes, 1), now, ignored);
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
  return {
    dates: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, slots]) => ({ day, slots: [...slots].sort((a, b) => SLOT_ORDER[a] - SLOT_ORDER[b]) })),
    nextWorkingDay,
  };
}

/** The days an eligible handyman's diary could start the job, soonest first: Handy's price's days. */
export async function instantDays(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<Array<{ day: string; slots: DiarySlot[] }>> {
  const minutes = Math.max((await jobNeeds(scope, jobId)).minutes, 1);
  return (await picksDiary(scope, jobId, minutes, now)).dates;
}

/**
 * What Handy's price's page works its days from: the eligible handymen's diary for the lines she
 * keeps, kept to her window, and the version's date tiers.
 */
async function instantPageDiary(scope: BusinessScope, jobId: string, version: QuoteVersionView, now: Date) {
  const kept = version.lines.filter((line) => line.status !== 'declined');
  const diary = await picksDiary(scope, jobId, await diaryMinutes(scope, onSiteMinutes(kept), kept), now);
  const [job] = await scope.tx
    .select({ timeframe: jobs.customerTimeframe })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const window = customerWindow(job?.timeframe ?? null, ukDay(now));
  const inside = (day: string | null) => day !== null && (window.whole || day <= window.through);
  const dates = diary.dates.filter((date) => inside(date.day));
  // Each tier as the page reads it (apps/api's `recordedQuoteChoices.tiersOf`): Pick a Day's bands
  // count only once the version has priced one.
  const tiers = (flexOptionsOf(version.flexOptions)?.tiers ?? []).map(({ routeBands, days, ...option }) => {
    const banded = routeBanded({ routeBands, pricedBands: option.pricedBands });
    return {
      ...option,
      ...(banded ? { routeBands } : {}),
      days: days.map(({ date, routeReason, band }) => ({
        date,
        routeReason,
        ...(banded && band ? { band: { ...band, label: routeBandLabel(band) } } : {}),
      })),
    };
  });
  return {
    dates,
    tiers,
    firstDay: addDays(ukDay(now), 1),
    nextWorkingDay: inside(diary.nextWorkingDay) ? diary.nextWorkingDay : null,
    windowEnds: window.whole ? null : window.through,
  };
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
  return priorityPlaces(tiers, dates, firstDay, nextWorkingDay, windowEnds) !== null;
}

/**
 * When the instant price's page can start the job: the first day it offers to book, and whether that
 * day is inside `HANDY_AI_WINDOW_DAYS` (tomorrow to a week today); null when it offers no day. The
 * page's days are its calendar's: the eligible handymen's days for the lines she keeps, kept to her
 * window, and where the version carries date tiers, only the days Flex and Pick a Day offer of them
 * (`tierDays`; Priority's reach is no calendar day), worked out as apps/api's view and apps/web's
 * `calendarDays` do. What the desk says of the page's dates reads this.
 */
export async function instantPageStart(
  scope: BusinessScope,
  jobId: string,
  version: QuoteVersionView,
  now: Date,
): Promise<{ day: string; withinWindow: boolean } | null> {
  const { dates, tiers, firstDay, nextWorkingDay } = await instantPageDiary(scope, jobId, version, now);
  const priorityEnds = priorityReachEnds(tiers, firstDay, nextWorkingDay);
  const offered = tiers.length
    ? tiers
        .filter((tier) => tier.tier === 'flex' || tier.tier === 'pick_a_day')
        .flatMap((tier) => tierDays(tier, dates, firstDay, priorityEnds).map((date) => date.day))
    : dates.map((date) => date.day);
  const [day] = offered.sort();
  if (!day) return null;
  return { day, withinWindow: day <= addDays(ukDay(now), HANDY_AI_WINDOW_DAYS) };
}

/** The day a claim is for, how long its work takes, and her request to start early with it. */
type ClaimDay = Pick<ClaimRow, 'jobId' | 'day' | 'slot' | 'minutes' | 'earlyStartRequest'>;
/** A claim's day, and the last day Priority promised where it was sold so. */
type ClaimTerms = ClaimDay & Pick<ClaimRow, 'priorityThrough'>;

/** A paid day stays held past the last day its work could reach, so it never lapses before the visit. */
const paidHoldEnds = ({ day, minutes }: ClaimDay): Date =>
  ukInstant(addDays(day, daysNeeded(minutes) + MULTI_DAY_SLACK_DAYS), '00:00');

/**
 * Hold a claim's day in the diary of one eligible handyman who can claim it, until `until`: those
 * free to claim now before any still barred, then the one already holding it, then the nearest.
 * Null, with nothing changed, when no such diary can take the day. `paid`: the days the job already
 * holds are sold, so its holder's lapsed week keeps them.
 */
async function holdClaimDay(
  scope: BusinessScope,
  claim: ClaimDay,
  by: Actor,
  until: Date,
  now: Date,
  paid = false,
) {
  const { jobId, day, slot, minutes } = claim;
  if (day < ukDay(now)) return null;
  const own = await loadJobBooking(scope, jobId);
  if (own?.status === 'confirmed') return null;
  const first = (h: PicksHandyman) => Number(h.partyId === own?.contractorPartyId);
  const eligible = await eligibleHandymen(scope, jobId, now);
  const bars = new Map<string, Date | null>();
  for (const { partyId } of eligible) bars.set(partyId, await barredUntil(scope, partyId, now));
  const barred = (h: PicksHandyman) => Number(!!bars.get(h.partyId));
  // A payment books the holder straight in, so a man barred now holds a day only when nobody else can.
  const candidates = eligible.sort(
    (a, b) =>
      barred(a) - barred(b) ||
      first(b) - first(a) ||
      (a.miles ?? Infinity) - (b.miles ?? Infinity) ||
      a.partyId.localeCompare(b.partyId),
  );
  // Every diary this may write, locked in one order, so two bookings cannot wait on each other.
  for (const partyId of candidates.map((h) => h.partyId).sort()) await lockDiary(scope, partyId);
  for (const { partyId: contractorPartyId } of candidates) {
    const bar = bars.get(contractorPartyId);
    if (bar && bar > bookedStart(day, slot)) continue;
    const soldDays = paid && contractorPartyId === own?.contractorPartyId ? own.days : undefined;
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
  return null;
}

/**
 * Hold a paid claim's day until somebody has the job: its own day first, in whichever diary can take
 * it. She picked no day for Priority, so where its own is gone the claim moves to the soonest other
 * open day up to the last one promised. The claim as it now stands, or null, with nothing changed,
 * when no diary can keep her to it.
 */
async function holdPaidDay(
  scope: BusinessScope,
  claim: ClaimRow,
  by: Actor,
  now: Date,
): Promise<ClaimRow | null> {
  if (await holdClaimDay(scope, claim, by, paidHoldEnds(claim), now, true)) return claim;
  const { priorityThrough } = claim;
  if (!priorityThrough) return null;
  const { dates } = await picksDiary(scope, claim.jobId, claim.minutes, now);
  for (const { day, slots } of dates.filter((date) => date.day <= priorityThrough))
    for (const slot of slots) {
      const moved = { ...claim, day, slot };
      if (await holdClaimDay(scope, moved, by, paidHoldEnds(moved), now, true))
        return setClaim(scope, claim, { day, slot }, by, now);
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
  await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, PICKS, now);
  await releaseClaimDay(scope, jobId, 'slot_taken', PICKS, now);
  await raisePaidWithoutDate(scope, { jobId, by: PICKS, at: now });
  return 'undated';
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
   */
  input: {
    jobId: string;
    day: string;
    slot: DiarySlot;
    by: Actor;
    minutes?: number;
    holdMinutes?: number;
    earlyStartRequest?: { version: number; wording: string };
    priorityThrough?: string | null;
  },
  now: Date,
): Promise<{ claimId: string; minutes: number }> {
  const job = await lockJob(scope, input.jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage)) throw new PicksBookRefusal('already_accepted');
  if (await leadOf(scope, input.jobId)) throw new PicksBookRefusal('already_accepted');
  if (!(await instantPriceOf(scope, input.jobId)).instant) throw new PicksBookRefusal('not_instant');
  const minutes = Math.max(input.minutes ?? (await jobNeeds(scope, input.jobId)).minutes, 1);
  const days = (await picksDiary(scope, input.jobId, minutes, now)).dates;
  const slot = slotFor(input.slot, minutes);
  if (!days.some((d) => d.day === input.day && d.slots.includes(slot)))
    throw new PicksBookRefusal('slot_unavailable');
  const live = await liveClaimOf(scope, input.jobId);
  if (live && live.status !== 'awaiting_payment') throw new PicksBookRefusal('already_accepted');
  const until = new Date(now.getTime() + (input.holdMinutes ?? SLOT_HOLD_MINUTES) * MINUTE);
  const earlyStartRequest = input.earlyStartRequest
    ? { ...input.earlyStartRequest, requestedAt: now.toISOString() }
    : null;
  const held = await holdClaimDay(
    scope,
    { jobId: input.jobId, day: input.day, slot, minutes, earlyStartRequest },
    input.by,
    until,
    now,
  );
  if (!held) throw new PicksBookRefusal('slot_unavailable');
  if (live) await setClaim(scope, live, { status: 'cancelled', closedAt: now }, input.by, now);
  const claimId = randomUUID();
  await scope.tx.insert(jobClaims).values({
    id: claimId,
    businessId: scope.businessId,
    jobId: input.jobId,
    status: 'awaiting_payment',
    day: input.day,
    slot,
    minutes,
    earlyStartRequest,
    priorityThrough: input.priorityThrough ?? null,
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

async function setClaim(
  scope: BusinessScope,
  claim: ClaimRow,
  change: Partial<typeof jobClaims.$inferInsert>,
  by: Actor,
  now: Date,
): Promise<ClaimRow> {
  const next = { ...claim, ...change } as ClaimRow;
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
    idempotencyKey: `job_claim.changed:${claim.id}:${next.status}:${next.checkoutId ?? '-'}:${now.toISOString()}${change.day ? `:${next.day}:${next.slot}` : ''}`,
    occurredAt: now,
    jobId: claim.jobId,
  });
  return next;
}

/**
 * Whether the claim waiting on this checkout is for one of these places: the same choice pressed
 * again is the same payment.
 */
export async function instantCheckoutTakes(
  scope: BusinessScope,
  input: { checkoutId: string; places: ReadonlyArray<{ day: string; slot: DiarySlot }>; minutes: number },
): Promise<boolean> {
  const [claim] = await scope.tx
    .select({ day: jobClaims.day, slot: jobClaims.slot })
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.checkoutId, input.checkoutId),
        eq(jobClaims.status, 'awaiting_payment'),
      ),
    );
  return (
    !!claim &&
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
): Promise<void> {
  const [checkout] = await scope.tx
    .select({ jobId: checkouts.jobId, status: checkouts.status })
    .from(checkouts)
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, input.checkoutId)));
  if (!checkout || checkout.status === 'open' || checkout.status === 'paid') return;
  await lockJob(scope, checkout.jobId);
  const claim = await liveClaimOf(scope, checkout.jobId);
  if (claim?.status !== 'awaiting_payment' || claim.checkoutId !== input.checkoutId) return;
  await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, input.by, now);
  const refused = checkout.status === 'failed' || checkout.status === 'expired';
  await releaseClaimDay(scope, checkout.jobId, refused ? 'payment_failed' : 'replaced', input.by, now);
}

/**
 * The instant booking is paid. Its day is booked to the handyman whose diary holds it, and the dated
 * confirmation names him. Where only a barred man's diary can take it, it goes up on the Feed to
 * claim instead, the customer is told they are booked (no name yet), and Ben's clock starts. A payment
 * that lands after its checkout closed is treated the same way. Where Ben has placed the job while
 * she paid, the day is booked for his handyman and its dated confirmation is her one message. When no
 * diary can take the day, nothing goes up: the job is Ben's as paid with no date (`dated` false).
 * Null when no claim waits for this payment.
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
    if (held) dated = await bookForHolder(scope, held, now);
  } else if (claim.status === 'awaiting_payment') {
    // Booking the day sends her its dated confirmation, so no booked message goes besides.
    dated = (await bookForLead(scope, claim, lead, now)) !== null;
  }
  if (!dated) {
    if (claim.status === 'awaiting_payment')
      await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, PICKS, now);
    if (!lead) await releaseClaimDay(scope, input.jobId, 'slot_taken', PICKS, now);
    await raisePaidWithoutDate(scope, { jobId: input.jobId, by: PICKS, at: now });
  }
  // Sold on a scope the quote agent was unsure of: Ben checks her photos before a handyman goes.
  if ((await instantPriceOf(scope, input.jobId)).checkFirst)
    await raiseCheckFirst(scope, { jobId: input.jobId, by: PICKS, at: now });
  return { claimId: claim.id, dated };
}

/**
 * The paid day, just held, goes to the handyman whose diary holds it: booked, he the job's lead, with
 * a time to hand it back. Only where that diary is a barred man's, no other having room, does the job
 * go up to claim instead. False when the day cannot be booked after all.
 */
async function bookForHolder(scope: BusinessScope, claim: ClaimRow, now: Date): Promise<boolean> {
  const { jobId } = claim;
  const contractorPartyId = (await loadJobBooking(scope, jobId))!.contractorPartyId;
  if (await barredUntil(scope, contractorPartyId, now)) {
    await setClaim(scope, claim, { status: 'open', openedAt: now, closedAt: null }, PICKS, now);
    await afterOpened(scope, jobId, claim.id, now);
    await enqueueJob(
      scope,
      {
        type: 'picks.tell_customer',
        payload: { jobId, kind: 'booked_instant', subjectId: claim.id },
        dedupeKey: `picks.tell_customer:booked_instant:${claim.id}`,
      },
      now,
    );
    return true;
  }
  const handBackUntil = new Date(now.getTime() + (await readHandBackMinutes(scope)) * MINUTE);
  const bookingId = await bookForLead(scope, claim, contractorPartyId, now, handBackUntil);
  if (!bookingId) return false;
  // The booking's dated confirmation names him to her (ruling 276), and his notice says he is booked.
  await assignLead(scope, { jobId, contractorPartyId, by: PICKS }, now, {
    tellCustomer: false,
    tellHandyman: false,
  });
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: { jobId, contractorPartyId, kind: 'booked', subjectId: bookingId },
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
async function bookForLead(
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
    { status: 'claimed', openedAt: now, contractorPartyId, claimedAt: now, bookingId, handBackUntil },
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

async function afterOpened(scope: BusinessScope, jobId: string, claimId: string, now: Date) {
  // A paid job to claim always alerts every eligible handyman, whether first posted or reposted.
  await enqueueAlert(scope, { jobId, kind: 'claimable', subjectId: claimId }, now);
  await enqueueJob(
    scope,
    {
      type: 'picks.unclaimed',
      payload: { claimId },
      dedupeKey: `picks.unclaimed:${claimId}`,
      runAt: new Date(now.getTime() + JOB_UNCLAIMED_ALERT_MINUTES * MINUTE),
    },
    now,
  );
}

/**
 * He claims a paid job: the first eligible handyman whose diary takes its day gets it. He is its
 * lead, booked on that day with its work as his tasks; the customer is told his name.
 */
export async function claimJob(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string },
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
  const eligible = await eligibleHandymen(scope, input.jobId, now);
  if (!eligible.some((h) => h.partyId === input.contractorPartyId)) throw new PicksRefusal('not_eligible');
  const by = partyActor(input.contractorPartyId);
  let bookingId: string;
  // A paid job dropped by the handyman before keeps its place: it passes to him as it stands.
  const standing = await loadJobBooking(scope, input.jobId);
  try {
    bookingId = await bookPaidDay(scope, { claim, contractorPartyId: input.contractorPartyId, by }, now);
  } catch (error) {
    if (error instanceof SlotUnavailableError) throw new PicksRefusal('day_unavailable');
    throw error;
  }
  // The customer hears his name once: from the booking's confirmation when this claim books her day,
  // otherwise from the notice for any handyman taking her job (ruling 276).
  await assignLead(scope, { jobId: input.jobId, contractorPartyId: input.contractorPartyId, by }, now, {
    tellCustomer: standing?.status === 'confirmed',
  });
  await setClaim(
    scope,
    claim,
    { status: 'claimed', contractorPartyId: input.contractorPartyId, claimedAt: now, bookingId },
    by,
    now,
  );
  if (job.stage !== 'scheduled')
    await transitionJobStage(scope, {
      jobId: input.jobId,
      to: 'scheduled',
      by,
      evidence: `booking:${bookingId}`,
      at: now,
    });
  return { claimId: claim.id, bookingId };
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

/**
 * He gives back a job he holds from a claim. Handed back within the time a payment's booking gave him,
 * it goes back up on the same day with no bar, and Ben is alerted only if it stays unclaimed. After
 * that, or for a job he claimed: inside 48 hours of its start he is barred from claiming for a week,
 * the job goes back up urgent, and Ben is alerted at once.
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
  const by = partyActor(input.contractorPartyId);
  const [booking] = claim.bookingId
    ? await scope.tx
        .select()
        .from(bookings)
        .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, claim.bookingId)))
    : [];
  const startsAt = booking?.startsAt ?? new Date(`${claim.day}T08:00:00Z`);
  const handedBack = mayHandBack(claim, now);
  const bars =
    !handedBack && startsAt.getTime() - now.getTime() <= CLAIM_DROP_BAR_WITHIN_HOURS * HOUR
      ? new Date(now.getTime() + CLAIM_DROP_BAR_DAYS * DAY)
      : null;
  // The customer's paid day stands: the booking waits, with a move to another handyman open on it,
  // until the next claim takes it as it is (`transferBooking`).
  if (booking?.status === 'confirmed' && !booking.moveKind)
    await requestBookingMove(scope, { booking, kind: 'handyman', reason: 'handyman_notice', by }, now);
  await releaseLead(scope, input.jobId, by, now, 'claim_dropped');
  await setClaim(
    scope,
    claim,
    { status: 'dropped', droppedAt: now, barsUntil: bars, closedAt: now },
    by,
    now,
  );
  const repostId = await repost(scope, claim, by, now, handedBack ? 'handed_back' : 'dropped_claim');
  return { barredUntil: bars, claimId: repostId };
}

/**
 * A paid job put back up on the Feed on the same day: alerted and timed. One handed back in time goes
 * up as a job just paid for would; any other is urgent and on Ben's list at once.
 */
async function repost(
  scope: BusinessScope,
  input: ClaimTerms & Pick<ClaimRow, 'checkoutId'>,
  by: Actor,
  now: Date,
  reason: 'handed_back' | 'dropped_claim' | 'unclaimed',
): Promise<string> {
  const urgent = reason !== 'handed_back';
  const repostId = randomUUID();
  await scope.tx.insert(jobClaims).values({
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
    urgent,
    openedAt: now,
    createdAt: now,
  });
  await appendEvent(scope, {
    type: 'job_claim.opened',
    actor: by,
    subjectId: repostId,
    payload: { jobId: input.jobId, urgent, status: 'open' },
    idempotencyKey: `job_claim.opened:${repostId}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  await afterOpened(scope, input.jobId, repostId, now);
  if (reason === 'handed_back') return repostId;
  await raiseUnassigned(scope, {
    jobId: input.jobId,
    reason: reason === 'unclaimed' ? unclaimedReason(input) : reason,
    by: PICKS,
    at: now,
  });
  return repostId;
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
  if (!open && !claimable && claim?.status !== 'claimed') return null;

  const guide = await guideRangeOf(scope, jobId);
  if (!guide) return null;
  const bar = reader.plays ? await barredUntil(scope, reader.partyId, now) : null;
  const eligible =
    reader.plays && (await eligibleHandymen(scope, jobId, now)).some((h) => h.partyId === reader.partyId);
  const notEligible =
    reader.plays && !eligible ? await notEligibleFor(scope, jobId, reader.partyId, now) : null;

  const yourClaim =
    claim?.status === 'claimed' && claim.contractorPartyId === reader.partyId
      ? {
          day: claim.day,
          slot: claim.slot,
          dropBars:
            new Date(`${claim.day}T08:00:00Z`).getTime() - now.getTime() <=
            CLAIM_DROP_BAR_WITHIN_HOURS * HOUR,
          // Sent once passed too: it is what says the job was booked into his diary, not claimed.
          handBackUntil: claim.handBackUntil?.toISOString() ?? null,
        }
      : null;

  let state: FeedPicksView['state'];
  let action: FeedPicksView['action'] = 'none';
  let why: FeedPicksView['why'] = null;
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

  const paid = !!claim && claim.status !== 'awaiting_payment';
  return {
    jobId,
    state,
    action,
    why,
    notEligible: why === 'not_eligible' ? notEligible : null,
    urgent: !!claim?.urgent && claim.status === 'open',
    priority: paid && !!claim.priorityThrough,
    handyPayPence: guide.handyPayPence,
    day: paid ? claim.day : null,
    slot: paid ? claim.slot : null,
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
    booked = {
      kind: 'instant',
      day: claim.day,
      slot: claim.slot,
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
  // so, and the fixed-price guarantee where it is sold checked first (a percent of Handy's price).
  const handyVersionView = instant && !booked ? await loadQuoteVersion(scope, guide.versionId) : null;
  const instantPrice = handyVersionView ? await instantFastTrackPrice(scope, handyVersionView) : null;

  return {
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
            // The price page prices it on the lines she keeps (apps/api).
            priority: null,
          }
        : null,
    guide: instant ? null : { lowPence: guide.lowPence, highPence: guide.highPence },
    booked,
  };
}

/** Ben vets a handyman for customer picks: approved by him (or not), and insured until a day (or not). */
export async function vetHandyman(
  scope: BusinessScope,
  input: { partyId: string; approved: boolean; insuredUntil: string | null; by: Actor },
  now: Date,
): Promise<void> {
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
}

async function enqueueAlert(scope: BusinessScope, input: PicksAlertInput, now: Date) {
  await enqueueJob(
    scope,
    {
      type: 'picks.alert',
      payload: { ...input },
      dedupeKey: `picks.alert:${input.kind}:${input.subjectId}`,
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
  if (already.length) return already;

  const job = await lockJob(scope, input.jobId);
  if (!job || job.closedAt) return [];
  let candidates = await eligibleHandymen(scope, input.jobId, now);
  if (input.kind !== 'claimable') return [];
  const [claim] = await scope.tx
    .select({ status: jobClaims.status, jobId: jobClaims.jobId })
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
  const kept: PicksHandyman[] = [];
  for (const handyman of candidates)
    if (!gaveBack.has(handyman.partyId) && !(await barredUntil(scope, handyman.partyId, now)))
      kept.push(handyman);
  candidates = kept;
  if (!candidates.length) return [];

  const day = ukDay(now);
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
  return chosen;
}
