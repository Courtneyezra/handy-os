/**
 * Customer picks (the founder's decision of 21 Nov 2026), replacing the one-at-a-time offer chain:
 * a job is put to every eligible handyman at once on the Feed, and the customer picks.
 *
 *   ELIGIBLE      approved by Ben, insured on the day, still working with the business, covering
 *                 every skill the job needs, and with the job inside the radius he works from his
 *                 base. Nobody else may offer or claim, and nobody else is shown a control to.
 *   OFFERS        up to three stand at once (`JOB_OFFER_CAP`). Each is his own price, inside the band
 *                 around Handy's price (picks-pricing's `proposeOwnPrice` writes it, and refuses one
 *                 outside), a day his diary holds for it through @handy-os/scheduling, and one free
 *                 extra from Handy's list (`picks.free_extras`). It binds for 24 hours, then lapses
 *                 and his day is freed (`picks.offer_lapse`).
 *   THE PICK      the customer's tap on an offer makes him the job's lead and his held day the job's
 *                 place, with nothing asked of him; every other offer is closed, its day freed, and
 *                 its handyman told why in a word: a sooner date, a better price, or a better rating.
 *   INSTANT       a booking at Handy's price is paid with no handyman, but its day is held in one
 *                 eligible handyman's diary: while she pays, and once paid until somebody has the
 *                 job. It goes up to claim on that day, and the first eligible handyman whose diary
 *                 takes it gets it. Ben is alerted if nobody has claimed it 30 minutes after it went
 *                 up (`picks.unclaimed`). A checkout that closes unpaid cancels its claim and frees
 *                 the day (`closeInstantCheckout`). A paid day no diary can hold is Ben's, as a job
 *                 paid with no date (`paid_without_date`), and nothing goes up to claim.
 *   DROPS         a claimed job given back inside 48 hours of its start bars him from claiming for a
 *                 week; the job goes back up as urgent and Ben is alerted.
 *   THE CLOCKS    from the price page going out (the job's post on the Feed): at 10 minutes, an
 *                 unclear job with no offer tells the customer prices are on their way and alerts
 *                 Ben; at 20 the offers window closes, and a customer with two or more offers
 *                 standing and nothing booked is told how many, from the lowest price; at 30, still
 *                 nothing, the job is Ben's to price or place.
 *   THE CUSTOMER  hears of offers at most twice a job: once when one worth hearing of arrives (on a
 *                 job with no instant price, the first; on a job with one, the first cheaper than
 *                 Handy's price or sooner than its soonest day), and once at the window's close.
 *                 Nothing once the job is booked or closed.
 *
 * Ben's alerts are his existing `unassigned` cards, with the reasons `unclaimed`, `no_offers`,
 * `ben_owns` and `dropped_claim`, and `nobody_to_offer` in place of the two clocks' alerts while
 * nobody is eligible for the job. Every change is a row and its event in the caller's `withBusiness`
 * transaction, with the clocks and notices that follow it queued in the same transaction. Each step
 * takes the job's row lock first, so two steps on one job run one after the other.
 *
 *   ALERTS        WhatsApp to eligible handymen (`picks.alert`): a paid job up to claim always alerts
 *                 every one of them; a job open for offers alerts each at most
 *                 `PICKS_OFFER_ALERTS_PER_DAY` times a UK day, his first five jobs of the day. This
 *                 module chooses who and records it (`picks_alerts`); @handy-os/comms sends.
 *
 * NOT HERE: the alerts' words and their delivery (@handy-os/comms `picks-alert.ts`); the customer's
 * words (the comms adapter of `picks.tell_customer`); the price itself (@handy-os/quoting).
 */
import { randomUUID } from 'node:crypto';
import {
  CLAIM_DROP_BAR_DAYS,
  CLAIM_DROP_BAR_WITHIN_HOURS,
  exceptionKey,
  greetingFirstName,
  HANDY_AI_WINDOW_DAYS,
  isUuid,
  JOB_BEN_OWNS_MINUTES,
  JOB_NO_OFFER_ALERT_MINUTES,
  JOB_OFFER_CAP,
  JOB_OFFER_HOLD_HOURS,
  JOB_OFFER_WINDOW_MINUTES,
  JOB_UNCLAIMED_ALERT_MINUTES,
  PICKS_OFFER_ALERTS_PER_DAY,
  partyActor,
  systemActor,
  type Actor,
  type DiarySlot,
  type FeedPicksView,
  type PicksNotEligible,
  type JobOfferOutcome,
  type PicksAlertKind,
  type PicksHandymanRefusal,
  type QuotePicksView,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  raiseCheckFirst,
  raisePaidWithoutDate,
  raiseUnassigned,
  resolveException,
  transitionJobStage,
} from '@handy-os/desk';
import {
  adoptOwnPrice,
  flexOptionsOf,
  guideRangeOf,
  instantFastTrackPrice,
  loadQuoteVersion,
  instantPriceOf,
  jobAwaitsReview,
  onSiteMinutes,
  ownPricePayByPound,
  PICKS_APPROVER,
  priorityPlaces,
  priorityReachEnds,
  proposeOwnPrice,
  reviewReleasedAt,
  routeBanded,
  tierDays,
  type OwnMaterialsLine,
  type QuoteVersionView,
  withdrawOwnPrice,
} from '@handy-os/quoting';
import {
  addDays,
  adoptOfferHold,
  bookedStart,
  capacityOverDays,
  daysFor,
  distanceMiles,
  eligibleForJob,
  jobNeeds,
  normaliseSkill,
  daysNeeded,
  quoteDiary,
  holdOfferSlot,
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
  collectionTripMinutes,
} from '@handy-os/scheduling';
import {
  customerWindow,
  OWN_TIMES_SIZE_DIARY_HOLD,
  ownLabourPencePerMinute,
  routeBandLabel,
} from '@handy-os/domain';
import { and, asc, count, desc, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import { assignLead, bookPaidDay, releaseLead } from './assignments';
import { shownPost } from './feed-kept';
import type { ObjectStore } from '@handy-os/money';
import { profilePhotoUrls } from './profile-photo';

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
  settings,
} = schema;

const PICKS = systemActor('picks');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Handy's list of free extras, as it stands when nobody has set one. */
export const DEFAULT_FREE_EXTRAS = [
  'Reseal round the shower tray',
  'Tighten loose door handles',
  'Bleed the radiators',
] as const;
export const FREE_EXTRAS_SETTING = 'picks.free_extras';

/** Stages a job is still open for offers or an instant booking in. */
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
  constructor(readonly refusal: 'offer_gone' | 'slot_unavailable' | 'not_instant' | 'already_accepted') {
    super(`picks booking refused: ${refusal}`);
    this.name = 'PicksBookRefusal';
  }
}

// ---------------------------------------------------------------- settings

/** Handy's free extras. A missing or unreadable row is the default list. */
export async function readFreeExtras(scope: BusinessScope): Promise<string[]> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, FREE_EXTRAS_SETTING)));
  const value = row?.value;
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 120)
  )
    return value as string[];
  return [...DEFAULT_FREE_EXTRAS];
}

/** Set Handy's free extras: one to twelve short lines. */
export async function setFreeExtras(scope: BusinessScope, extras: unknown, by: Actor) {
  if (
    !Array.isArray(extras) ||
    extras.length < 1 ||
    extras.length > 12 ||
    !extras.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= 120)
  )
    throw new RangeError(`${FREE_EXTRAS_SETTING} is one to twelve lines of up to 120 characters`);
  return writeSetting(scope, { key: FREE_EXTRAS_SETTING, value: extras.map((e: string) => e.trim()), by });
}

const sameExtra = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The free extra a handyman's quotes carry (the founder, 24 Nov 2026): he chooses it once, on his Me
 * page, and is not asked with each quote. `extras` is Handy's list with his choice first, so the
 * first line is the one that goes; `chosen` is null until he chooses, and when the line he chose is
 * no longer on the list, which reads as not chosen.
 */
export async function handymanFreeExtra(
  scope: BusinessScope,
  partyId: string,
): Promise<{ extras: string[]; chosen: string | null }> {
  const extras = await readFreeExtras(scope);
  const [profile] = !isUuid(partyId)
    ? []
    : await scope.tx
        .select({ freeExtra: contractorProfiles.freeExtra })
        .from(contractorProfiles)
        .where(
          and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)),
        );
  const stored = profile?.freeExtra;
  const chosen = stored ? (extras.find((extra) => sameExtra(extra, stored)) ?? null) : null;
  return { extras: chosen ? [chosen, ...extras.filter((extra) => extra !== chosen)] : extras, chosen };
}

/**
 * He chooses his free extra: one line of Handy's list, kept as the list words it. A line that is not
 * on the list is refused `extra_not_listed`; somebody with no profile is `not_eligible`.
 */
export async function setHandymanFreeExtra(
  scope: BusinessScope,
  input: { partyId: string; extra: string; by: Actor },
  now: Date,
): Promise<{ extras: string[]; chosen: string | null }> {
  const listed = (await readFreeExtras(scope)).find((extra) => sameExtra(extra, input.extra));
  if (!listed) throw new PicksRefusal('extra_not_listed');
  const [profile] = !isUuid(input.partyId)
    ? []
    : await scope.tx
        .select({ id: contractorProfiles.id, freeExtra: contractorProfiles.freeExtra })
        .from(contractorProfiles)
        .where(
          and(
            eq(contractorProfiles.businessId, scope.businessId),
            eq(contractorProfiles.partyId, input.partyId),
          ),
        );
  if (!profile) throw new PicksRefusal('not_eligible');
  // The same line again changes nothing, and records nothing.
  if (profile.freeExtra !== listed) {
    await scope.tx
      .update(contractorProfiles)
      .set({ freeExtra: listed, updatedBy: input.by, updatedAt: now })
      .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.id, profile.id)));
    await appendEvent(scope, {
      type: 'contractor.free_extra_set',
      actor: input.by,
      subjectId: profile.id,
      payload: { partyId: input.partyId, chosen: true },
      idempotencyKey: `contractor.free_extra_set:${profile.id}:${now.toISOString()}`,
      occurredAt: now,
      partyId: input.partyId,
    });
  }
  return handymanFreeExtra(scope, input.partyId);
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
 * The handymen who may offer for or claim this job: vetted on `now`'s day, covering every skill and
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

/** Whether a job still looking for a handyman has none who may offer for it or claim it. */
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
 * Whether he holds this job or may take it now: who, of the handymen, the Feed sends its customer's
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
  if (claim) {
    if (claim.status !== 'open' || (await barredUntil(scope, partyId, now))) return false;
  } else if (!isOpenStage(job.stage)) return false;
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

type OfferRow = typeof jobOffers.$inferSelect;

async function standingOffers(scope: BusinessScope, jobId: string, now: Date): Promise<OfferRow[]> {
  const rows = await scope.tx
    .select()
    .from(jobOffers)
    .where(
      and(
        eq(jobOffers.businessId, scope.businessId),
        eq(jobOffers.jobId, jobId),
        eq(jobOffers.status, 'standing'),
        gt(jobOffers.expiresAt, now),
      ),
    );
  return sortOffers(rows);
}

const SLOT_ORDER: Record<DiarySlot, number> = { am: 0, full_day: 0, pm: 1 };

/** Soonest day first; then the morning; then the first made. */
const sortOffers = <T extends Pick<OfferRow, 'day' | 'slot' | 'madeAt'>>(rows: T[]): T[] =>
  [...rows].sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot] ||
      a.madeAt.getTime() - b.madeAt.getTime(),
  );

/** When the job's price page went out: its post on the Feed. Null when it has none. */
async function openedAt(scope: BusinessScope, jobId: string): Promise<Date | null> {
  const [post] = await scope.tx
    .select({ postedAt: feedPosts.postedAt })
    .from(feedPosts)
    .where(and(eq(feedPosts.businessId, scope.businessId), eq(feedPosts.jobId, jobId)));
  return post ? laterOf(post.postedAt, await reviewReleasedAt(scope, jobId)) : null;
}

/** A price held for review opens to offers when it is passed, however long ago the job was posted. */
const laterOf = (postedAt: Date, releasedAt: Date | null): Date =>
  releasedAt && releasedAt > postedAt ? releasedAt : postedAt;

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

// ---------------------------------------------------------------- the clocks

/**
 * The job's price page has gone out (its post is on the Feed): start its clocks. Called by the
 * worker when it posts a quoted job. Starting them twice queues nothing more.
 */
export async function startPicksClocks(scope: BusinessScope, jobId: string, now: Date): Promise<void> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  // A job already booked or finished when it was posted has nothing to pick.
  if (!job || job.closedAt || !isOpenStage(job.stage)) return;
  // Nothing opens while the price waits for its check: its release starts these.
  if (await jobAwaitsReview(scope, jobId)) return;
  const at = (await openedAt(scope, jobId)) ?? now;
  // Eligible handymen hear the job is open for offers, up to five such alerts each a day.
  await enqueueAlert(scope, { jobId, kind: 'offers', subjectId: jobId }, now);
  await enqueueJob(
    scope,
    {
      type: 'picks.no_offer_alert',
      payload: { jobId },
      dedupeKey: `picks.no_offer_alert:${jobId}`,
      runAt: new Date(at.getTime() + JOB_NO_OFFER_ALERT_MINUTES * MINUTE),
    },
    now,
  );
  await enqueueJob(
    scope,
    {
      type: 'picks.offers_close',
      payload: { jobId },
      dedupeKey: `picks.offers_close:${jobId}`,
      runAt: new Date(at.getTime() + JOB_OFFER_WINDOW_MINUTES * MINUTE),
    },
    now,
  );
  await enqueueJob(
    scope,
    {
      type: 'picks.ben_owns',
      payload: { jobId },
      dedupeKey: `picks.ben_owns:${jobId}`,
      runAt: new Date(at.getTime() + JOB_BEN_OWNS_MINUTES * MINUTE),
    },
    now,
  );
}

/**
 * A price that stood unsent has just gone to the customer: eligible handymen hear the job is open for
 * offers. A job never posted to the Feed is posted now, which starts its clocks. A posted one gets the
 * alert only, because clocks counted from its old posting would all fall due at once.
 */
export async function openSentJobForOffers(scope: BusinessScope, jobId: string, now: Date): Promise<void> {
  const job = await lockJob(scope, jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage) || (await leadOf(scope, jobId))) return;
  if (await openedAt(scope, jobId)) {
    await enqueueAlert(scope, { jobId, kind: 'offers', subjectId: jobId }, now);
    return;
  }
  await enqueueJob(
    scope,
    { type: 'feed.post_job', payload: { jobId }, dedupeKey: `feed.post_job:unsent_quote:${jobId}` },
    now,
  );
}

/** Whether nothing has happened on the job since its page went out: no offer, no booking, nobody holds it. */
async function stillUnpicked(scope: BusinessScope, jobId: string, now: Date): Promise<boolean> {
  const job = await lockJob(scope, jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage)) return false;
  if (await jobAwaitsReview(scope, jobId)) return false;
  if (await leadOf(scope, jobId)) return false;
  if (await liveClaimOf(scope, jobId)) return false;
  return (await standingOffers(scope, jobId, now)).length === 0;
}

/**
 * With nobody eligible for the job no offer can come, so the job is Ben's as `nobody_to_offer` and
 * the customer is not told that prices will. True when that is so.
 */
async function raisedForNobodyEligible(scope: BusinessScope, jobId: string, now: Date): Promise<boolean> {
  if ((await eligibleForJob(scope, jobId, now)).length) return false;
  await raiseUnassigned(scope, { jobId, reason: 'nobody_to_offer', by: PICKS, at: now });
  return true;
}

/**
 * Ten minutes on. A job sold by guide range only (Ben kept it so, or it is not judged yet) with no
 * offer: the customer is told prices from our handymen are on their way, and Ben is alerted. A job
 * that sells Handy's price, checked first or not, has something to book and nothing is said, and
 * with nobody eligible for the job she is told nothing either.
 */
export async function alertNoOffers(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<'told' | 'skipped'> {
  if (!(await stillUnpicked(scope, jobId, now))) return 'skipped';
  if ((await instantPriceOf(scope, jobId)).instant) return 'skipped';
  if (await raisedForNobodyEligible(scope, jobId, now)) return 'skipped';
  await enqueueJob(
    scope,
    {
      type: 'picks.tell_customer',
      payload: { jobId, kind: 'prices_coming', subjectId: jobId },
      dedupeKey: `picks.tell_customer:prices_coming:${jobId}`,
    },
    now,
  );
  await raiseUnassigned(scope, { jobId, reason: 'no_offers', by: PICKS, at: now });
  return 'told';
}

/**
 * Twenty minutes on, the offers window closes. With two or more offers standing and nothing booked,
 * the customer is told how many, from the lowest price; once a job, whatever runs it again.
 */
export async function closeOffersWindow(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<'told' | 'skipped'> {
  const job = await lockJob(scope, jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage)) return 'skipped';
  if (await leadOf(scope, jobId)) return 'skipped';
  if (await liveClaimOf(scope, jobId)) return 'skipped';
  if ((await standingOffers(scope, jobId, now)).length < 2) return 'skipped';
  await enqueueJob(
    scope,
    {
      type: 'picks.tell_customer',
      payload: { jobId, kind: 'offers_roundup', subjectId: jobId },
      dedupeKey: `picks.tell_customer:offers_roundup:${jobId}`,
    },
    now,
  );
  return 'told';
}

/**
 * Whether an offer is news to the customer. With no instant price, any named offer is (the first is
 * the one told, by the dedupe key). With one, only an offer cheaper than Handy's price, or on a day
 * sooner than the soonest Handy's price can be booked for (or when it can be booked for none).
 */
export function offerIsNews(offer: {
  instant: boolean;
  pricePence: number;
  handyPricePence: number;
  day: string;
  soonestInstantDay: string | null;
}): boolean {
  if (!offer.instant) return true;
  if (offer.pricePence < offer.handyPricePence) return true;
  return offer.soonestInstantDay === null || offer.day < offer.soonestInstantDay;
}

/**
 * A new offer, told to the customer when it is worth hearing of: on a job with no instant price, the
 * first named offer; on a job with one, the first cheaper than Handy's price or on a day sooner than
 * the soonest its page offers. Once a job either way (the dedupe key is the job's).
 */
async function tellCustomerOfOffer(
  scope: BusinessScope,
  offer: { jobId: string; offerId: string; pricePence: number; handyPricePence: number; day: string },
  now: Date,
): Promise<void> {
  const instant = (await instantPriceOf(scope, offer.jobId)).instant;
  // Handy's price's days as her page now shows them, with this offer's day already held.
  const soonest = instant ? ((await instantDays(scope, offer.jobId, now))[0]?.day ?? null) : null;
  if (!offerIsNews({ ...offer, instant, soonestInstantDay: soonest })) return;
  await enqueueJob(
    scope,
    {
      type: 'picks.tell_customer',
      payload: { jobId: offer.jobId, kind: 'offer_arrived', subjectId: offer.offerId },
      dedupeKey: `picks.tell_customer:offer_arrived:${offer.jobId}`,
    },
    now,
  );
}

/** Thirty minutes on, a guide-only job still with no offer and nobody booked: it is Ben's. */
export async function benOwnsJob(scope: BusinessScope, jobId: string, now: Date): Promise<'ben' | 'skipped'> {
  if (!(await stillUnpicked(scope, jobId, now))) return 'skipped';
  if ((await instantPriceOf(scope, jobId)).instant) return 'skipped';
  if (await raisedForNobodyEligible(scope, jobId, now)) return 'ben';
  await raiseUnassigned(scope, { jobId, reason: 'ben_owns', by: PICKS, at: now });
  return 'ben';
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

// ---------------------------------------------------------------- offers

export interface OfferInput {
  jobId: string;
  contractorPartyId: string;
  pricePence: number;
  day: string;
  slot: DiarySlot;
  extra: string;
  /** His own materials for the lines he changed; a line left out keeps Handy's. */
  materials?: OwnMaterialsLine[] | undefined;
  /** His own time for each part of the job as sold, in the post's part order. Left out: the offer as it always was. */
  partMinutes?: readonly number[] | undefined;
}

/**
 * He puts himself forward: checked, priced by the price writer, his day held, and the clock that
 * lapses it queued. Refused with a word he is told.
 */
export async function makeOffer(
  scope: BusinessScope,
  input: OfferInput,
  now: Date,
): Promise<{ offerId: string; bookingId: string }> {
  const job = await lockJob(scope, input.jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage)) throw new PicksRefusal('closed');
  if (await leadOf(scope, input.jobId)) throw new PicksRefusal('taken');
  if (await liveClaimOf(scope, input.jobId)) throw new PicksRefusal('taken');
  const eligible = await eligibleHandymen(scope, input.jobId, now);
  if (!eligible.some((h) => h.partyId === input.contractorPartyId)) throw new PicksRefusal('not_eligible');
  const standing = await standingOffers(scope, input.jobId, now);
  if (standing.some((o) => o.contractorPartyId === input.contractorPartyId))
    throw new PicksRefusal('already_offered');
  if (standing.length >= JOB_OFFER_CAP) throw new PicksRefusal('offers_full');
  const extras = await readFreeExtras(scope);
  const extra = extras.find((e) => sameExtra(e, input.extra));
  if (!extra) throw new PicksRefusal('extra_not_listed');
  if (input.day <= ukDay(now)) throw new PicksRefusal('day_unavailable');

  const by = partyActor(input.contractorPartyId);
  const priced = await proposeOwnPrice(
    scope,
    {
      jobId: input.jobId,
      handymanPartyId: input.contractorPartyId,
      pricePence: input.pricePence,
      ...(input.materials?.length ? { materials: input.materials } : {}),
      ...(input.partMinutes ? { partMinutes: input.partMinutes } : {}),
      by,
    },
    now,
  );
  if (!priced.ok) {
    if (
      priced.reason === 'below_band' ||
      priced.reason === 'above_band' ||
      priced.reason === 'not_whole_pounds'
    )
      throw new PicksRefusal('outside_band');
    if (priced.reason === 'unknown_line' || priced.reason === 'unknown_material')
      throw new PicksRefusal('unknown_material');
    if (priced.reason === 'material_needs_cost') throw new PicksRefusal('material_needs_cost');
    if (priced.reason === 'part_times_mismatch') throw new PicksRefusal('part_times_mismatch');
    if (priced.reason === 'already_accepted') throw new PicksRefusal('taken');
    throw new PicksRefusal('closed');
  }
  // His diary holds the job at his own total time when he sent times (`OWN_TIMES_SIZE_DIARY_HOLD`):
  // his version's time on site, which is his times and the job's setup and cleanup allowance. With
  // no times it is the job's time. Either way an either-or pair counts its longer option, so the day
  // held fits whichever she keeps. A total past a half day is held as whole days.
  const needs = await jobNeeds(scope, input.jobId);
  const ownTime =
    OWN_TIMES_SIZE_DIARY_HOLD && input.partMinutes ? priced.onSiteMinutes + needs.tripMinutes : null;
  const minutes = Math.max(ownTime ?? needs.longestMinutes, 1);
  const expiresAt = new Date(now.getTime() + JOB_OFFER_HOLD_HOURS * HOUR);
  let held;
  try {
    held = await holdOfferSlot(
      scope,
      {
        jobId: input.jobId,
        contractorPartyId: input.contractorPartyId,
        day: input.day,
        slot: slotFor(input.slot, minutes),
        minutes,
        by,
        until: expiresAt,
      },
      now,
    );
  } catch (error) {
    if (error instanceof SlotUnavailableError) throw new PicksRefusal('day_unavailable');
    throw error;
  }
  const offerId = randomUUID();
  await scope.tx.insert(jobOffers).values({
    id: offerId,
    businessId: scope.businessId,
    jobId: input.jobId,
    contractorPartyId: input.contractorPartyId,
    quoteVersionId: priced.versionId,
    bookingId: held.bookingId,
    pricePence: priced.totalPence,
    payPence: priced.payPence,
    handyPricePence: priced.handyPricePence,
    day: input.day,
    slot: held.slot,
    extra,
    madeAt: now,
    expiresAt,
  });
  await appendEvent(scope, {
    type: 'job_offer.made',
    actor: by,
    subjectId: offerId,
    payload: {
      jobId: input.jobId,
      contractorPartyId: input.contractorPartyId,
      quoteVersionId: priced.versionId,
      bookingId: held.bookingId,
    },
    idempotencyKey: `job_offer.made:${offerId}`,
    occurredAt: now,
    jobId: input.jobId,
    partyId: input.contractorPartyId,
  });
  // An offer is something for the customer: Ben's no-offers card, if he has one, is cleared.
  await resolveException(scope, {
    key: exceptionKey.unassigned(input.jobId),
    resolution: 'assigned',
    by,
    at: now,
  });
  await enqueueJob(
    scope,
    {
      type: 'picks.offer_lapse',
      payload: { offerId },
      dedupeKey: `picks.offer_lapse:${offerId}`,
      runAt: expiresAt,
    },
    now,
  );
  await tellCustomerOfOffer(
    scope,
    {
      jobId: input.jobId,
      offerId,
      pricePence: priced.totalPence,
      handyPricePence: priced.handyPricePence,
      day: input.day,
    },
    now,
  );
  return { offerId, bookingId: held.bookingId };
}

/** More than a half day is whole days; a half day or less keeps the part of the day he chose. */
export function slotFor(slot: DiarySlot, minutes: number): DiarySlot {
  if (minutes > 240) return 'full_day';
  return slot === 'full_day' ? 'am' : slot;
}

async function closeOffer(
  scope: BusinessScope,
  offer: OfferRow,
  outcome: JobOfferOutcome,
  wonByOfferId: string | null,
  by: Actor,
  now: Date,
): Promise<void> {
  const status = outcome === 'won' ? 'won' : outcome === 'lapsed' ? 'lapsed' : 'not_picked';
  await scope.tx
    .update(jobOffers)
    .set({ status, outcome, wonByOfferId, closedAt: now })
    .where(and(eq(jobOffers.businessId, scope.businessId), eq(jobOffers.id, offer.id)));
  await appendEvent(scope, {
    type: 'job_offer.closed',
    actor: by,
    subjectId: offer.id,
    payload: { outcome, wonByOfferId },
    idempotencyKey: `job_offer.closed:${offer.id}`,
    occurredAt: now,
    jobId: offer.jobId,
    partyId: offer.contractorPartyId,
  });
  if (outcome !== 'won') {
    const [hold] = await scope.tx
      .select()
      .from(bookings)
      .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, offer.bookingId)));
    if (hold?.status === 'held' && hold.offerHold)
      await releaseBooking(scope, hold, outcome === 'lapsed' ? 'offer_lapsed' : 'offer_not_picked', by, now);
    await withdrawOwnPrice(scope, { versionId: offer.quoteVersionId, by }, now);
  }
}

/** His offer has stood 24 hours unpicked: it lapses and his day is freed. */
export async function lapseOffer(
  scope: BusinessScope,
  offerId: string,
  now: Date,
): Promise<'lapsed' | 'skipped'> {
  if (!isUuid(offerId)) return 'skipped';
  const [found] = await scope.tx
    .select({ jobId: jobOffers.jobId })
    .from(jobOffers)
    .where(and(eq(jobOffers.businessId, scope.businessId), eq(jobOffers.id, offerId)));
  if (!found) return 'skipped';
  await lockJob(scope, found.jobId);
  const [offer] = await scope.tx
    .select()
    .from(jobOffers)
    .where(and(eq(jobOffers.businessId, scope.businessId), eq(jobOffers.id, offerId)));
  if (!offer || offer.status !== 'standing' || offer.expiresAt > now) return 'skipped';
  await closeOffer(scope, offer, 'lapsed', null, PICKS, now);
  return 'lapsed';
}

/**
 * The customer changed the work and Handy's price was re-priced for it (the founder, 24 Nov 2026):
 * every offer still standing on the job was priced for the old work, so it is closed as lapsed, its
 * held day released and his own price withdrawn, exactly as when its hours run out. The handymen see
 * the revised post in the Feed and may offer again. Returns how many were closed.
 */
export async function lapseOffersOfRepricedJob(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<number> {
  if (!isUuid(jobId)) return 0;
  await lockJob(scope, jobId);
  const standing = await scope.tx
    .select()
    .from(jobOffers)
    .where(
      and(
        eq(jobOffers.businessId, scope.businessId),
        eq(jobOffers.jobId, jobId),
        eq(jobOffers.status, 'standing'),
      ),
    );
  for (const offer of standing) await closeOffer(scope, offer, 'lapsed', null, PICKS, now);
  return standing.length;
}

/** Why a handyman lost to the winner, in a word: a sooner date, then a better price, then a better rating. */
export function whyNotPicked(
  winner: Pick<OfferRow, 'day' | 'slot' | 'pricePence'>,
  loser: Pick<OfferRow, 'day' | 'slot' | 'pricePence'>,
): 'sooner_date' | 'price' | 'rating' {
  const sooner =
    winner.day < loser.day || (winner.day === loser.day && SLOT_ORDER[winner.slot] < SLOT_ORDER[loser.slot]);
  if (sooner) return 'sooner_date';
  if (winner.pricePence < loser.pricePence) return 'price';
  return 'rating';
}

/**
 * The customer tapped a named offer: he is the job's lead, his price the quote that stands, his held
 * day the job's place until `holdUntil` while they pay. Every other offer is closed with the word its
 * handyman is told, and its day freed. Nothing is asked of him. Answers the place to pay for.
 */
export async function pickOffer(
  scope: BusinessScope,
  /**
   * `day` (and `slot`): book him on another of his available days instead of the day his offer
   * holds. Left out, or his held day, books the held day.
   */
  input: { jobId: string; offerId: string; by: Actor; holdUntil: Date; day?: string; slot?: DiarySlot },
  now: Date,
): Promise<{
  bookingId: string;
  versionId: string;
  contractorPartyId: string;
  day: string;
  slot: DiarySlot;
}> {
  const job = await lockJob(scope, input.jobId);
  if (!job || job.closedAt || !isOpenStage(job.stage)) throw new PicksBookRefusal('already_accepted');
  if (await leadOf(scope, input.jobId)) throw new PicksBookRefusal('offer_gone');
  if (await liveClaimOf(scope, input.jobId)) throw new PicksBookRefusal('already_accepted');
  const standing = await standingOffers(scope, input.jobId, now);
  const found = standing.find((o) => o.id === input.offerId);
  if (!found) throw new PicksBookRefusal('offer_gone');
  const winner =
    input.day === undefined ? found : await moveOfferDay(scope, found, input.day, input.slot, input.by, now);
  await adoptOwnPrice(scope, { versionId: winner.quoteVersionId, by: input.by }, now);
  await adoptOfferHold(scope, { bookingId: winner.bookingId, until: input.holdUntil, by: input.by }, now);
  // The customer hears his name once they have paid (`picks.tell_customer`), not while paying.
  await assignLead(
    scope,
    { jobId: input.jobId, contractorPartyId: winner.contractorPartyId, by: input.by },
    now,
    { tellCustomer: false },
  );
  await closeOffer(scope, winner, 'won', null, input.by, now);
  for (const loser of standing)
    if (loser.id !== winner.id)
      await closeOffer(scope, loser, whyNotPicked(winner, loser), winner.id, input.by, now);
  return {
    bookingId: winner.bookingId,
    versionId: winner.quoteVersionId,
    contractorPartyId: winner.contractorPartyId,
    day: winner.day,
    slot: winner.slot,
  };
}

/** How many days a handyman's row offers the customer, his held day among them, and how far ahead. */
export const OFFER_DAYS_SHOWN = 5;
export const OFFER_DAYS_AHEAD = 14;

/**
 * The days the customer may book him on for his offer, soonest first: the day it holds, always, and up
 * to four more his diary could start the job on over the next fortnight. Read through the
 * one resolver (`quoteDiary`, as Handy's price's days are), with his own offer's hold not counted
 * against him, so a day it overlaps is still his to move to.
 */
export async function offerAvailableDays(
  scope: BusinessScope,
  offer: Pick<OfferRow, 'contractorPartyId' | 'bookingId' | 'day' | 'slot'>,
  minutes: number,
  now: Date,
): Promise<Array<{ day: string; slots: DiarySlot[] }>> {
  const last = addDays(ukDay(now), OFFER_DAYS_AHEAD);
  const diary = await quoteDiary(scope, offer.contractorPartyId, Math.max(minutes, 1), now, offer.bookingId);
  const others = diary.dates
    .filter((d) => d.day !== offer.day && d.day <= last)
    .slice(0, OFFER_DAYS_SHOWN - 1)
    .map((d) => ({ day: d.day, slots: [...d.slots] as DiarySlot[] }));
  // In date order, soonest first: his held day sits among them, never pushed to the front.
  return [{ day: offer.day, slots: [offer.slot] }, ...others].sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * The customer chose another of his days: checked again through the one resolver while his diary is
 * locked, his offer's hold moved to it (the old day given up, the new one held until the offer lapses),
 * and the offer row moved with it. The price does not change. Refused `slot_unavailable` when the day
 * is outside his fortnight or his diary can no longer take the job then. His held day is no move.
 */
async function moveOfferDay(
  scope: BusinessScope,
  offer: OfferRow,
  day: string,
  slot: DiarySlot | undefined,
  by: Actor,
  now: Date,
): Promise<OfferRow> {
  const sameSlot =
    slot === undefined || offer.slot === 'full_day' || (slot === 'full_day' ? 'am' : slot) === offer.slot;
  if (day === offer.day && sameSlot) return offer;
  const [hold] = await scope.tx
    .select()
    .from(bookings)
    .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, offer.bookingId)))
    .for('update');
  if (!hold || hold.status !== 'held' || !hold.offerHold) throw new PicksBookRefusal('offer_gone');
  const minutes = Math.max(hold.minutes, 1);
  const wanted: DiarySlot[] =
    minutes > 240 ? ['full_day'] : slot ? [slotFor(slot, minutes)] : (['am', 'pm'] as DiarySlot[]);
  if (day <= ukDay(now) || day > addDays(ukDay(now), OFFER_DAYS_AHEAD))
    throw new PicksBookRefusal('slot_unavailable');

  // His old day is given up first, so a new day it overlapped is free to hold; a refusal below
  // throws, and the whole transaction, the release with it, is undone.
  await releaseBooking(scope, hold, 'replaced', by, now);
  let held: Awaited<ReturnType<typeof holdOfferSlot>> | null = null;
  for (const part of wanted) {
    try {
      held = await holdOfferSlot(
        scope,
        {
          jobId: offer.jobId,
          contractorPartyId: offer.contractorPartyId,
          day,
          slot: part,
          minutes,
          by,
          until: offer.expiresAt,
        },
        now,
      );
      break;
    } catch (error) {
      if (!(error instanceof SlotUnavailableError)) throw error;
    }
  }
  if (!held) throw new PicksBookRefusal('slot_unavailable');

  await scope.tx
    .update(jobOffers)
    .set({ bookingId: held.bookingId, day, slot: held.slot })
    .where(and(eq(jobOffers.businessId, scope.businessId), eq(jobOffers.id, offer.id)));
  await appendEvent(scope, {
    type: 'job_offer.moved',
    actor: by,
    subjectId: offer.id,
    payload: { bookingId: held.bookingId, replacedBookingId: hold.id },
    idempotencyKey: `job_offer.moved:${offer.id}:${held.bookingId}`,
    occurredAt: now,
    jobId: offer.jobId,
    partyId: offer.contractorPartyId,
  });
  return { ...offer, bookingId: held.bookingId, day, slot: held.slot };
}

// ---------------------------------------------------------------- instant booking and claims

/**
 * The days one handyman's diary could start a job of these minutes, soonest first, over the next
 * fortnight, read through the one resolver (`capacityOverDays`).
 */
async function diaryDays(
  scope: BusinessScope,
  partyId: string,
  minutes: number,
  now: Date,
  horizonDays = 14,
): Promise<Array<{ day: string; slot: DiarySlot }>> {
  const tomorrow = ukDay(new Date(now.getTime() + DAY));
  const capacities = await capacityOverDays(
    scope,
    { contractorPartyId: partyId, from: tomorrow, days: horizonDays },
    now,
  );
  const slots: DiarySlot[] = minutes > 240 ? ['full_day'] : (['am', 'pm'] as DiarySlot[]);
  const open: Array<{ day: string; slot: DiarySlot }> = [];
  for (let i = 0; i < capacities.length; i += 1) {
    const from = capacities.slice(i);
    for (const slot of slots) if (daysFor(from, slot, minutes)) open.push({ day: capacities[i]!.day, slot });
  }
  return open;
}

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
  const diary = await picksDiary(
    scope,
    jobId,
    onSiteMinutes(kept) + (await collectionTripMinutes(scope, version)),
    now,
  );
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
 * When Handy's price's page says the job can start: the first day it offers to book, and whether that
 * day keeps Handy AI's promise of done within `HANDY_AI_WINDOW_DAYS` (tomorrow to a week today), as
 * the page words it (apps/web's `handyAiWindow`); null when it offers no day. The page's days are its
 * calendar's: the eligible handymen's days for the lines she keeps, kept to her window, and where the
 * version carries date tiers, only the days Flex and Pick a Day offer of them (`tierDays`; Priority's
 * reach is no calendar day), worked out as apps/api's view and apps/web's `calendarDays` do. What the
 * desk says of the page's dates reads this.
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

/**
 * The days he may offer for the job, soonest first: every free slot of the first `OFFER_DAYS_SHOWN`
 * days his diary could start it on over the next `OFFER_DAYS_AHEAD` days. The first is his soonest,
 * the day his offer starts on. Empty when his diary has none.
 */
export async function offerDaysFor(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
  now: Date,
): Promise<Array<{ day: string; slot: DiarySlot }>> {
  const minutes = Math.max((await jobNeeds(scope, jobId)).longestMinutes, 1);
  const open = await diaryDays(scope, partyId, minutes, now, OFFER_DAYS_AHEAD);
  const days = [...new Set(open.map((slot) => slot.day))].slice(0, OFFER_DAYS_SHOWN);
  return open.filter((slot) => days.includes(slot.day));
}

/** The day a claim is for, how long its work takes, and her request to start early with it. */
type ClaimDay = Pick<ClaimRow, 'jobId' | 'day' | 'slot' | 'minutes' | 'earlyStartRequest'>;
/** A claim's day, and the last day Priority promised where it was sold so. */
type ClaimTerms = ClaimDay & Pick<ClaimRow, 'priorityThrough'>;

/** A paid day stays held past the last day its work could reach, so it never lapses before the visit. */
const paidHoldEnds = ({ day, minutes }: ClaimDay): Date =>
  ukInstant(addDays(day, daysNeeded(minutes) + MULTI_DAY_SLACK_DAYS), '00:00');

/**
 * Hold a claim's day in the diary of one eligible handyman who can claim it, until `until`: the one
 * already holding it first, then the nearest. Null, with nothing changed, when no such diary can take
 * the day. `paid`: the days the job already holds are sold, so its holder's lapsed week keeps them.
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
  const candidates = (await eligibleHandymen(scope, jobId, now)).sort(
    (a, b) =>
      first(b) - first(a) ||
      (a.miles ?? Infinity) - (b.miles ?? Infinity) ||
      a.partyId.localeCompare(b.partyId),
  );
  // Every diary this may write, locked in one order, so two bookings cannot wait on each other.
  for (const partyId of candidates.map((h) => h.partyId).sort()) await lockDiary(scope, partyId);
  for (const { partyId: contractorPartyId } of candidates) {
    const bar = await barredUntil(scope, contractorPartyId, now);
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
 * in an eligible handyman's diary for `holdMinutes`. Refused when the job sells only named offers, or
 * no eligible handyman could start it then. Each press is a claim of its own, so a checkout names the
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
 * The instant booking is paid. Its day is held until somebody has the job, it goes up on the Feed to
 * claim, the customer is told they are booked (no name yet), and Ben's clock starts. A payment that
 * lands after its checkout closed reopens the claim the same way. Where Ben has placed the job while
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
  const open = { status: 'open', openedAt: now, closedAt: null } as const;
  let dated = false;
  if (!lead) {
    const held = await holdPaidDay(scope, claim, PICKS, now);
    dated = held !== null;
    if (held) {
      await setClaim(scope, held, open, PICKS, now);
      await afterOpened(scope, input.jobId, claim.id, now);
      await enqueueJob(
        scope,
        {
          type: 'picks.tell_customer',
          payload: { jobId: input.jobId, kind: 'booked_instant', subjectId: claim.id },
          dedupeKey: `picks.tell_customer:booked_instant:${claim.id}`,
        },
        now,
      );
    }
  } else if (claim.status === 'awaiting_payment') {
    // Booking the day sends her its dated confirmation, so no booked message goes besides.
    dated = await bookForLead(scope, claim, lead, now);
  }
  if (!dated) {
    if (claim.status === 'awaiting_payment')
      await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, PICKS, now);
    if (!lead) await releaseClaimDay(scope, input.jobId, 'slot_taken', PICKS, now);
    await raisePaidWithoutDate(scope, { jobId: input.jobId, by: PICKS, at: now });
  }
  // Nothing more is offered for: the standing offers close as if another was picked, on the date.
  for (const offer of await standingOffers(scope, input.jobId, now))
    await closeOffer(scope, offer, 'sooner_date', null, PICKS, now);
  // Sold on a scope the quote agent was unsure of: Ben checks her photos before a handyman goes.
  if ((await instantPriceOf(scope, input.jobId)).checkFirst)
    await raiseCheckFirst(scope, { jobId: input.jobId, by: PICKS, at: now });
  return { claimId: claim.id, dated };
}

/** The paid day booked for the handyman Ben placed the job with. False when his diary cannot take it. */
async function bookForLead(
  scope: BusinessScope,
  claim: ClaimRow,
  contractorPartyId: string,
  now: Date,
): Promise<boolean> {
  let bookingId: string;
  try {
    // A savepoint: a refused day leaves the held one as it was, and the payment still settles.
    bookingId = await scope.tx.transaction((tx) =>
      bookPaidDay({ ...scope, tx }, { claim, contractorPartyId, by: PICKS }, now),
    );
  } catch (error) {
    if (error instanceof SlotUnavailableError) return false;
    throw error;
  }
  await setClaim(
    scope,
    claim,
    { status: 'claimed', openedAt: now, contractorPartyId, claimedAt: now, bookingId },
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
  return true;
}

async function afterOpened(scope: BusinessScope, jobId: string, claimId: string, now: Date) {
  // A paid job to claim always alerts every eligible handyman, first posted or reposted urgent.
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
 * He gives back a job he claimed. Inside 48 hours of its start he is barred from claiming for a
 * week. The job goes back up, urgent, on the same day, and Ben is alerted.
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
  const bars =
    startsAt.getTime() - now.getTime() <= CLAIM_DROP_BAR_WITHIN_HOURS * HOUR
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
  const repostId = await repostUrgent(scope, claim, by, now);
  return { barredUntil: bars, claimId: repostId };
}

/** A paid job put back up on the Feed, urgent, on the same day: alerted, timed, and on Ben's list. */
async function repostUrgent(
  scope: BusinessScope,
  input: ClaimTerms & Pick<ClaimRow, 'checkoutId'>,
  by: Actor,
  now: Date,
  reason: 'dropped_claim' | 'unclaimed' = 'dropped_claim',
): Promise<string> {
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
    urgent: true,
    openedAt: now,
    createdAt: now,
  });
  await appendEvent(scope, {
    type: 'job_claim.opened',
    actor: by,
    subjectId: repostId,
    payload: { jobId: input.jobId, urgent: true, status: 'open' },
    idempotencyKey: `job_claim.opened:${repostId}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  await afterOpened(scope, input.jobId, repostId, now);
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
    return { claimId: await repostUrgent(scope, held, input.by, now, 'unclaimed') };
  }
  if (live?.status === 'open') return { claimId: live.id };
  const booking = await loadJobBooking(scope, input.jobId);
  if (!booking || booking.status !== 'confirmed') return null;
  if (live) await setClaim(scope, live, { status: 'cancelled', closedAt: now }, input.by, now);
  const minutes = Math.max((await jobNeeds(scope, input.jobId)).minutes, 1);
  const claimId = await repostUrgent(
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
  post: { jobId: string | null; postedAt: Date },
  /** `timed`: he has set his own time for every part of the post. Only then is a price suggested. */
  reader: { partyId: string; plays: boolean; timed?: boolean },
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
  const mineRows = await scope.tx
    .select()
    .from(jobOffers)
    .where(
      and(
        eq(jobOffers.businessId, scope.businessId),
        eq(jobOffers.jobId, jobId),
        eq(jobOffers.contractorPartyId, reader.partyId),
      ),
    )
    .orderBy(desc(jobOffers.madeAt))
    .limit(1);
  const mine = mineRows[0] ?? null;
  const lead = await leadOf(scope, jobId);
  const open = !job.closedAt && isOpenStage(job.stage) && !lead && !claim;
  const claimable = claim?.status === 'open';
  const heldByMe = lead === reader.partyId;
  if (!open && !claimable && !mine && !heldByMe && claim?.status !== 'claimed') return null;

  const guide = await guideRangeOf(scope, jobId);
  if (!guide) return null;
  // Handy's list with the reader's own choice first: the first line is the one his quote carries.
  const { extras } = await handymanFreeExtra(scope, reader.partyId);
  const standing = await standingOffers(scope, jobId, now);
  const bar = reader.plays ? await barredUntil(scope, reader.partyId, now) : null;
  const eligible =
    reader.plays && (await eligibleHandymen(scope, jobId, now)).some((h) => h.partyId === reader.partyId);
  const notEligible =
    reader.plays && !eligible ? await notEligibleFor(scope, jobId, reader.partyId, now) : null;
  const opened = laterOf(post.postedAt, await reviewReleasedAt(scope, jobId));

  let yourOffer: FeedPicksView['yourOffer'] = null;
  if (mine) {
    const standingNow = mine.status === 'standing' && mine.expiresAt > now;
    const [hold] = await scope.tx
      .select({ status: bookings.status, offerHold: bookings.offerHold, until: bookings.holdExpiresAt })
      .from(bookings)
      .where(and(eq(bookings.businessId, scope.businessId), eq(bookings.id, mine.bookingId)));
    let wonBy: string | null = null;
    if (mine.wonByOfferId) {
      const [winner] = await scope.tx
        .select({ name: parties.displayName })
        .from(jobOffers)
        .innerJoin(
          parties,
          and(eq(parties.businessId, jobOffers.businessId), eq(parties.id, jobOffers.contractorPartyId)),
        )
        .where(and(eq(jobOffers.businessId, scope.businessId), eq(jobOffers.id, mine.wonByOfferId)));
      wonBy = greetingFirstName(winner?.name) ?? null;
    }
    yourOffer = {
      offerId: mine.id,
      pricePence: mine.pricePence,
      payPence: mine.payPence,
      day: mine.day,
      slot: mine.slot,
      extra: mine.extra,
      expiresAt: mine.expiresAt.toISOString(),
      status: mine.status === 'standing' && !standingNow ? 'lapsed' : mine.status,
      outcome: mine.status === 'standing' ? (standingNow ? null : 'lapsed') : mine.outcome,
      wonBy,
      slotHeld: !!hold && hold.status === 'held' && hold.offerHold && hold.until > now,
    };
  }

  const yourClaim =
    claim?.status === 'claimed' && claim.contractorPartyId === reader.partyId
      ? {
          day: claim.day,
          slot: claim.slot,
          dropBars:
            new Date(`${claim.day}T08:00:00Z`).getTime() - now.getTime() <=
            CLAIM_DROP_BAR_WITHIN_HOURS * HOUR,
        }
      : null;

  let state: FeedPicksView['state'];
  let action: FeedPicksView['action'] = 'none';
  let why: FeedPicksView['why'] = null;
  if (yourClaim) {
    state = 'claimed';
    why = 'held_by_you';
  } else if (yourOffer?.status === 'won') {
    state = 'won';
    why = 'held_by_you';
  } else if (yourOffer?.status === 'standing') {
    state = 'put_forward';
    why = 'already_offered';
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
    } else if (standing.length >= JOB_OFFER_CAP) {
      state = 'unavailable';
      why = 'offers_full';
    } else action = 'offer';
  } else if (yourOffer?.status === 'not_picked') {
    state = 'not_picked';
    why = 'taken';
  } else if (yourOffer?.status === 'lapsed') {
    state = 'lapsed';
    why = 'closed';
  } else {
    state = 'taken';
    why = 'taken';
  }

  // A paid job (to claim, or claimed) shows him his pay, never the price the customer paid.
  const paid = !!claim && claim.status !== 'awaiting_payment';
  const days = action === 'offer' ? await offerDaysFor(scope, jobId, reader.partyId, now) : [];
  return {
    jobId,
    state,
    action,
    why,
    notEligible: why === 'not_eligible' ? notEligible : null,
    urgent: !!claim?.urgent && claim.status === 'open',
    priority: paid && !!claim.priorityThrough,
    handyPricePence: paid ? null : guide.handyPricePence,
    handyPayPence: guide.handyPayPence,
    day: claim && claim.status !== 'awaiting_payment' ? claim.day : null,
    slot: claim && claim.status !== 'awaiting_payment' ? claim.slot : null,
    soonest: days[0] ?? null,
    days,
    band: {
      // On a paid job there is no price of his to offer, and the range is Handy's price give or take:
      // it would say what the customer paid, so it is not sent.
      minPence: paid ? 0 : guide.lowPence,
      maxPence: paid ? 0 : guide.highPence,
      payByPound:
        action === 'offer'
          ? ((await ownPricePayByPound(scope, { jobId, handymanPartyId: reader.partyId }))?.payByPound ??
            null)
          : null,
    },
    // Only once he has timed every part himself: Handy's labour price beside its price per minute is
    // Handy's time for the job, and that stays hidden until his own is set, as each part's estimate does.
    suggest:
      action === 'offer' && reader.timed
        ? {
            labourPencePerMinute: ownLabourPencePerMinute(guide.labour.pence, guide.labour.minutes),
            handyLabourPence: guide.labour.pence,
            parts: guide.labour.parts,
          }
        : null,
    // At cost, whatever the job's state: never what the customer pays for them.
    materials: {
      lines: guide.materials,
      costPence: guide.materials.reduce((sum, line) => sum + line.costPence, 0),
      markupBps: action === 'offer' ? guide.materialsMarkupBps : null,
    },
    extras,
    offersCloseAt: new Date(opened.getTime() + JOB_OFFER_WINDOW_MINUTES * MINUTE).toISOString(),
    offersStanding: standing.length,
    yourOffer,
    yourClaim,
    barredUntil: bar ? bar.toISOString() : null,
  };
}

/** His offers and claims over the last thirty days, newest first, each as its post shows it. */
export async function feedMine(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<{
  barredUntil: string | null;
  items: Array<{ postId: string; title: string; district: string | null; picks: FeedPicksView }>;
}> {
  const since = new Date(now.getTime() - 30 * DAY);
  const offered = await scope.tx
    .select({ jobId: jobOffers.jobId, at: jobOffers.madeAt })
    .from(jobOffers)
    .where(
      and(
        eq(jobOffers.businessId, scope.businessId),
        eq(jobOffers.contractorPartyId, partyId),
        gt(jobOffers.madeAt, since),
      ),
    );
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
  for (const row of [...offered, ...claimed])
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

/**
 * The picks part of the customer's price page: Handy's price to book now or the guide range, the
 * named offers soonest first, and what is booked.
 */
export async function quotePicksView(
  scope: BusinessScope,
  jobId: string,
  now: Date,
  photos?: { store: ObjectStore; link: (signed: string) => string },
): Promise<QuotePicksView | null> {
  if (await jobAwaitsReview(scope, jobId)) return null;
  const guide = await guideRangeOf(scope, jobId);
  if (!guide) return null;
  const sale = await instantPriceOf(scope, jobId);
  const instant = sale.instant;
  const opened = await openedAt(scope, jobId);
  const offersCloseAt = opened ? new Date(opened.getTime() + JOB_OFFER_WINDOW_MINUTES * MINUTE) : null;
  const noOfferAlertAt = opened ? new Date(opened.getTime() + JOB_NO_OFFER_ALERT_MINUTES * MINUTE) : null;
  const claim = await liveClaimOf(scope, jobId);
  const lead = await leadOf(scope, jobId);
  const standing =
    lead || (claim && claim.status !== 'awaiting_payment') ? [] : await standingOffers(scope, jobId, now);

  const ids = standing.map((o) => o.contractorPartyId);
  const people = ids.length
    ? await scope.tx
        .select({
          id: parties.id,
          name: parties.displayName,
          rating: contractorProfiles.rating,
          lat: contractorProfiles.baseLatitude,
          lng: contractorProfiles.baseLongitude,
        })
        .from(parties)
        .leftJoin(
          contractorProfiles,
          and(
            eq(contractorProfiles.businessId, parties.businessId),
            eq(contractorProfiles.partyId, parties.id),
          ),
        )
        .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, ids)))
    : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  // His completed jobs with Handy: the jobs he was booked on that are finished.
  const doneRows = ids.length
    ? await scope.tx
        .selectDistinct({ jobId: bookings.jobId, partyId: bookings.contractorPartyId })
        .from(bookings)
        .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
        .where(
          and(
            eq(bookings.businessId, scope.businessId),
            inArray(bookings.contractorPartyId, ids),
            eq(bookings.status, 'confirmed'),
            inArray(jobs.stage, ['done', 'closed']),
          ),
        )
    : [];
  const jobsDone = new Map<string, number>();
  for (const row of doneRows) jobsDone.set(row.partyId, (jobsDone.get(row.partyId) ?? 0) + 1);
  const place = ids.length ? (await jobNeeds(scope, jobId)).location : null;
  const photoUrls = photos && ids.length ? await profilePhotoUrls(scope, ids, photos.store) : new Map();
  const deposits = new Map<string, number>();
  for (const offer of standing) {
    const [v] = await scope.tx
      .select({ deposit: schema.quoteVersions.depositPence })
      .from(schema.quoteVersions)
      .where(
        and(
          eq(schema.quoteVersions.businessId, scope.businessId),
          eq(schema.quoteVersions.id, offer.quoteVersionId),
        ),
      );
    deposits.set(offer.id, v?.deposit ?? 0);
  }
  // Each handyman's days to book him on, his held day among them, for the length his offer holds.
  const holdMinutes = standing.length
    ? await scope.tx
        .select({ id: bookings.id, minutes: bookings.minutes })
        .from(bookings)
        .where(
          and(
            eq(bookings.businessId, scope.businessId),
            inArray(
              bookings.id,
              standing.map((o) => o.bookingId),
            ),
          ),
        )
    : [];
  const minutesOf = new Map(holdMinutes.map((row) => [row.id, row.minutes]));
  const availableDays = new Map<string, Array<{ day: string; slots: DiarySlot[] }>>();
  for (const offer of standing)
    availableDays.set(
      offer.id,
      await offerAvailableDays(
        scope,
        offer,
        minutesOf.get(offer.bookingId) ?? (await jobNeeds(scope, jobId)).longestMinutes,
        now,
      ),
    );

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
    offers: standing.map((offer) => {
      const person = byId.get(offer.contractorPartyId);
      const photo = photoUrls.get(offer.contractorPartyId);
      return {
        offerId: offer.id,
        handyman: {
          firstName: greetingFirstName(person?.name) ?? 'Handyman',
          photoUrl: photo && photos ? photos.link(photo) : null,
          rating: person?.rating ?? null,
          newToHandy: (person?.rating ?? null) === null,
          jobsDone: jobsDone.get(offer.contractorPartyId) ?? 0,
          distanceMiles:
            place && person?.lat != null && person?.lng != null
              ? Math.round(distanceMiles({ latitude: person.lat, longitude: person.lng }, place) * 10) / 10
              : null,
        },
        totalPence: offer.pricePence,
        depositPence: deposits.get(offer.id) ?? 0,
        day: offer.day,
        slot: offer.slot,
        availableDays: availableDays.get(offer.id) ?? [{ day: offer.day, slots: [offer.slot] }],
        freeExtra: offer.extra,
        expiresAt: offer.expiresAt.toISOString(),
        // Priced on every line: what the booking checks. The price page rechecks on the kept jobs.
        bookable: true,
      };
    }),
    offersCloseAt: offersCloseAt ? offersCloseAt.toISOString() : null,
    pricesComing:
      !booked &&
      standing.length === 0 &&
      !instant &&
      !!noOfferAlertAt &&
      noOfferAlertAt.getTime() <= now.getTime(),
    handymenLooking:
      !booked && offersCloseAt && now.getTime() < offersCloseAt.getTime()
        ? (await eligibleHandymen(scope, jobId, now)).length
        : 0,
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
  /** The claim, for a paid job to claim; the job, for one open for offers. */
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
 * Who is alerted to a job on the Feed, recorded one row each (`picks_alerts`), closest first.
 *
 *   claimable  the claim is still open: every eligible handyman who is not barred from claiming and
 *              has not dropped this job. Never capped.
 *   offers     the job is still open for offers (open, nobody holds it, no paid claim, fewer than three
 *              standing): every eligible handyman who has had fewer than `PICKS_OFFER_ALERTS_PER_DAY`
 *              offers alerts this UK day. His first five jobs of the day reach him; the rest he finds
 *              on the Feed. Paid jobs' alerts never count towards it.
 *
 * Run again for the same alert, it answers the handymen it chose the first time and chooses nobody new.
 * Each handyman's profile row is locked while his day's count is read, so two jobs alerting at once
 * cannot take him past the cap.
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
  if (input.kind === 'claimable') {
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
  } else {
    if (input.subjectId !== input.jobId || !isOpenStage(job.stage)) return [];
    if ((await leadOf(scope, input.jobId)) || (await liveClaimOf(scope, input.jobId))) return [];
    if ((await standingOffers(scope, input.jobId, now)).length >= JOB_OFFER_CAP) return [];
  }
  if (!candidates.length) return [];

  const day = ukDay(now);
  const ids = candidates.map((h) => h.partyId).sort();
  if (input.kind === 'offers') {
    await scope.tx
      .select({ partyId: contractorProfiles.partyId })
      .from(contractorProfiles)
      .where(
        and(eq(contractorProfiles.businessId, scope.businessId), inArray(contractorProfiles.partyId, ids)),
      )
      .orderBy(asc(contractorProfiles.partyId))
      .for('update');
    const counts = await scope.tx
      .select({ partyId: picksAlerts.contractorPartyId, n: count() })
      .from(picksAlerts)
      .where(
        and(
          eq(picksAlerts.businessId, scope.businessId),
          eq(picksAlerts.kind, 'offers'),
          eq(picksAlerts.day, day),
          inArray(picksAlerts.contractorPartyId, ids),
        ),
      )
      .groupBy(picksAlerts.contractorPartyId);
    const today = new Map(counts.map((row) => [row.partyId, Number(row.n)]));
    candidates = candidates.filter((h) => (today.get(h.partyId) ?? 0) < PICKS_OFFER_ALERTS_PER_DAY);
  }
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
