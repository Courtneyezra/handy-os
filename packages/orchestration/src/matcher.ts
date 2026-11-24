/**
 * Matching: who a job is put to, and in what order. Eligibility reads:
 *
 *   skills        he covers every skill and accreditation returned by `jobNeeds`;
 *   area          the property is inside the radius he works from his base (no base, no area), or
 *                 at most `matching.soft_radius_miles` (3) past it: such a handyman is asked only
 *                 after everyone inside theirs, and the offer says how far past his area it is;
 *   availability  his diary, read through the one resolver, can start the job on a day inside the
 *                 customer's window (`customerWindow`, @handy-os/domain): urgent is today and the
 *                 next two days, this week to Sunday, two weeks, by a date, or the whole horizon
 *                 for flexible or unknown. A handyman free only outside the window is not chosen.
 *
 * MATCHED INSIDE THE WINDOW (the founder's decision of 18 Nov 2026, answer 288 (6), superseding 144 and 171).
 * A handyman who passes every other test but has opened no working day at all in the horizon is
 * still chosen, marked `awaitingDays`, when the caller asks for such candidates
 * (`includeAwaitingDays`: only the offer chain does). His offer is sent, and he accepts it only by
 * picking a day inside the window (`respondToOffer`). He comes after everyone with a free day in the
 * window. A handyman who HAS opened days, none of them free inside the window, is skipped. Nobody
 * else sees an `awaitingDays` candidate, so no date is ever suggested from a day nobody vouched for.
 *
 * The base order is nearest first, then soonest free. An urgent job takes the soonest free first;
 * see docs/customer-timeframe.md.
 * The filter and the order are lifted from
 * handyservices-app (`server/contractor-matcher.ts`: full coverage only, the service radius by
 * straight-line distance, nearest first with an unknown distance last) with availability read from
 * the resolver rather than left to the date picker.
 *
 * THE ORDER THE CHAIN USES is `routedDayMatch` in `day.ts`: this order re-ranked by how the job fits
 * his days, then by `rankForOffer` (@handy-os/domain) on route fit, his rating and fairness (how long
 * since he was last given a job). PRD requirement 15.
 *
 * WHAT IT DOES NOT READ: how he answered earlier offers. A handyman is free to decline with no
 * penalty, so declining, or not answering, never moves him down the order or out of it for any other
 * job. The one thing an earlier offer does is on the same job: the chain does not put a job to the
 * same handyman twice (`exclude`).
 *
 * THE ROUTED-DAY SEAM. The offer chain takes its matcher as a `JobMatcher` (see `OfferChainOptions`).
 * `routedDayMatch` in `day.ts` wraps this matcher and re-orders its candidates by how the job fits
 * each handyman's day. Nothing here names a travel provider.
 */
import { isUuid, type CustomerTimeframe } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { customerWindow, WINDOW_HORIZON_DAYS } from '@handy-os/domain';
import { onSiteMinutes, ownPriceOf } from '@handy-os/quoting';
import {
  bookingFits,
  capacityOverDays,
  isEngaged,
  loadJobBooking,
  startDays,
  ukDay,
} from '@handy-os/scheduling';
import { and, desc, eq, max, ne } from 'drizzle-orm';
import { distanceMiles, type LatLng } from './distance';
import { normaliseSkill } from './profiles';
import { readMatchingSettings } from './settings';

const { assignments, contractorProfiles, jobs, properties, quoteLines, quoteVersions, quotes, tasks } =
  schema;

/** How far ahead his diary is read: the thirty days the date picker shows. */
export const MATCH_HORIZON_DAYS = WINDOW_HORIZON_DAYS;

export interface MatchCandidate {
  contractorPartyId: string;
  /** The skills the job needs, all of which he has. */
  skills: string[];
  /** From his base to the property, in a straight line. Null when either place is unknown. */
  distanceMiles: number | null;
  /** The first day inside the customer's window his diary could start the job. Empty for `awaitingDays`. */
  firstFreeDay: string;
  /** How many days inside the customer's window the job could start on. */
  freeDays: number;
  /**
   * True when he fits the job but has opened no working day in the horizon: he is chosen, and
   * accepts only by picking a day inside the window. Only returned to a caller that set `includeAwaitingDays`.
   */
  awaitingDays?: boolean;
  /** The business's rating of his work, 1 to 5; null when unrated. */
  rating?: number | null;
  /** Days since he was last given a job (a lead assignment); null when he never has been. */
  daysSinceLastJob?: number | null;
  /** How far past his own radius the property is, in miles; null or absent when it is inside it. */
  outsideRadiusMiles?: number | null;
  /**
   * True when the property was placed at the centre of its postcode district, not at its own
   * postcode: the distance is then about right, and said as "from the district".
   */
  distanceFromDistrict?: boolean;
}

export interface MatchQuery {
  jobId: string;
  booking?: Parameters<typeof bookingFits>[1];
  /** Handymen not to consider: the ones this job has already been put to. */
  exclude?: readonly string[];
  /**
   * Also return, after everyone with a free day in the window, the handymen who fit but have opened
   * no working days (`awaitingDays`). The offer chain asks for them; a booked job, which keeps its
   * day, never does.
   */
  includeAwaitingDays?: boolean;
}

/** A way of choosing who a job goes to, best first. The offer chain asks one each time it moves on. */
export type JobMatcher = (scope: BusinessScope, query: MatchQuery, now: Date) => Promise<MatchCandidate[]>;

export class JobNotFoundError extends Error {
  constructor(readonly jobId: string) {
    super(`job ${jobId} is not held by this business`);
    this.name = 'JobNotFoundError';
  }
}

/** What a job asks of whoever does it. */
export interface JobNeeds {
  customerTimeframe: CustomerTimeframe | null;
  skills: string[];
  accreditations: string[];
  /** The work in minutes, as estimated so far. */
  minutes: number;
  /** Where the work is. Null while the enquiry has not said, or the address has not been placed. */
  location: LatLng | null;
  /** True when `location` is the centre of the postcode district, not the postcode's own point. */
  locationFromDistrict: boolean;
}

/**
 * Non-cancelled tasks own skills, accreditations and duration. With none, the latest quote version
 * supplies skills from categories and duration via onSiteMinutes; it supplies no accreditations.
 * Tasks that name no skill at all (the ones a booking makes from the quote's lines) keep their own
 * duration and leave the skills to the quote, so a booked job the desk moves can still be matched.
 * Matching and day planning share this fallback so a new lead's work still consumes capacity.
 * See matcher.test.ts for draft-duration and task-precedence regressions.
 */
export async function jobNeeds(scope: BusinessScope, jobId: string): Promise<JobNeeds> {
  if (!isUuid(jobId)) throw new JobNotFoundError(jobId);
  const [job] = await scope.tx
    .select({
      latitude: properties.latitude,
      longitude: properties.longitude,
      locationSource: properties.locationSource,
      customerTimeframe: jobs.customerTimeframe,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) throw new JobNotFoundError(jobId);
  const work = await scope.tx
    .select({
      requiredSkills: tasks.requiredSkills,
      requiredAccreditations: tasks.requiredAccreditations,
      estimatedMinutes: tasks.estimatedMinutes,
    })
    .from(tasks)
    .where(
      and(eq(tasks.businessId, scope.businessId), eq(tasks.jobId, jobId), ne(tasks.status, 'cancelled')),
    );
  let categories: string[] = [];
  let quoteMinutes = 0;
  // The tasks a booking makes from the quote's lines name no skill: the quote still says what the work is.
  const unskilled = work.every((task) => task.requiredSkills.length === 0);
  if (unskilled) {
    const [quote] = await scope.tx
      .select({ id: quotes.id })
      .from(quotes)
      .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)));
    if (quote) {
      const versions = await scope.tx
        .select({ id: quoteVersions.id, status: quoteVersions.status, pricing: quoteVersions.pricing })
        .from(quoteVersions)
        .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.quoteId, quote.id)))
        .orderBy(desc(quoteVersions.versionNo));
      // The newest version, passing over a handyman's own price that does not stand: one still
      // proposed, or one withdrawn or beaten. His lines may carry his own times (the Feed's send),
      // and those are the job's time only once the customer has picked him.
      const version = versions.find(
        (v) =>
          v.status !== 'proposed' &&
          !((v.status === 'declined' || v.status === 'superseded') && ownPriceOf(v.pricing)),
      );
      if (version) {
        const booked = (await loadJobBooking(scope, jobId))?.status === 'confirmed';
        const lines = await scope.tx
          .select({
            category: quoteLines.category,
            status: quoteLines.status,
            minutes: quoteLines.minutes,
            allowanceMinutes: quoteLines.allowanceMinutes,
          })
          .from(quoteLines)
          .where(and(eq(quoteLines.businessId, scope.businessId), eq(quoteLines.quoteVersionId, version.id)));
        const kept = booked ? lines.filter((line) => line.status !== 'declined') : lines;
        categories = kept.map((line) => line.category.replace(/_minor$/, ''));
        quoteMinutes = onSiteMinutes(kept);
      }
    }
  }
  const distinct = (values: string[]) => [...new Set(values.map(normaliseSkill).filter(Boolean))].sort();
  return {
    customerTimeframe: job.customerTimeframe,
    skills: distinct(unskilled ? categories : work.flatMap((t) => t.requiredSkills)),
    accreditations: distinct(work.flatMap((t) => t.requiredAccreditations)),
    minutes: work.length ? work.reduce((sum, t) => sum + (t.estimatedMinutes ?? 0), 0) : quoteMinutes,
    location:
      job.latitude !== null && job.longitude !== null
        ? { latitude: job.latitude, longitude: job.longitude }
        : null,
    locationFromDistrict:
      job.latitude !== null && job.longitude !== null && job.locationSource === 'district',
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When each handyman was last given a job: his newest lead assignment, released or not. Fairness
 * reads this and never an offer's answer, so declining costs nothing.
 */
async function lastJobOf(scope: BusinessScope): Promise<Map<string, Date>> {
  const rows = await scope.tx
    .select({ partyId: assignments.contractorPartyId, at: max(assignments.assignedAt) })
    .from(assignments)
    .where(and(eq(assignments.businessId, scope.businessId), eq(assignments.role, 'lead')))
    .groupBy(assignments.contractorPartyId);
  return new Map(rows.flatMap((row) => (row.at ? [[row.partyId, row.at] as const] : [])));
}

/** Nearest first, an unknown distance last; then the soonest free; then a fixed order, so a tie is stable. */
export function rankCandidates(candidates: readonly MatchCandidate[]): MatchCandidate[] {
  return [...candidates].sort((a, b) => {
    if (a.distanceMiles !== null && b.distanceMiles !== null && a.distanceMiles !== b.distanceMiles)
      return a.distanceMiles - b.distanceMiles;
    if ((a.distanceMiles === null) !== (b.distanceMiles === null)) return a.distanceMiles === null ? 1 : -1;
    if (a.firstFreeDay !== b.firstFreeDay) return a.firstFreeDay < b.firstFreeDay ? -1 : 1;
    return a.contractorPartyId < b.contractorPartyId ? -1 : a.contractorPartyId > b.contractorPartyId ? 1 : 0;
  });
}

/** Everyone inside his own radius before anyone asked past it; each group keeps its order. */
export function insideRadiusFirst<T extends Pick<MatchCandidate, 'outsideRadiusMiles'>>(
  candidates: readonly T[],
): T[] {
  const inside = candidates.filter((candidate) => !candidate.outsideRadiusMiles);
  return [...inside, ...candidates.filter((candidate) => !!candidate.outsideRadiusMiles)];
}

/**
 * The handymen a job could go to, best first. Empty when nobody fits or `jobNeeds` yields no skill:
 * a job nobody has scoped or placed cannot be matched to anybody. An unknown service location goes to the operator.
 */
export const matchJob: JobMatcher = async (scope, query, now) => {
  const needs = await jobNeeds(scope, query.jobId);
  if (needs.skills.length === 0 || !needs.location) return [];
  const exclude = new Set(query.exclude ?? []);
  const today = ukDay(now);
  // A booked job keeps its day; anything else is matched inside the customer's window.
  const window = customerWindow(needs.customerTimeframe, today);

  const profiles = await scope.tx
    .select()
    .from(contractorProfiles)
    .where(eq(contractorProfiles.businessId, scope.businessId));
  const lastJobs = await lastJobOf(scope);
  const { softRadiusMiles } = await readMatchingSettings(scope);
  const candidates: MatchCandidate[] = [];
  const waiting: MatchCandidate[] = [];
  for (const profile of profiles) {
    if (exclude.has(profile.partyId)) continue;
    // Skills: all of them. Somebody who covers part of a job is not offered it.
    if (!needs.skills.every((skill) => profile.skills.includes(skill))) continue;
    if (!needs.accreditations.every((held) => profile.accreditations.includes(held))) continue;

    // Area: inside his radius from his base, or a little past it (asked last). A handyman nobody
    // has placed on the map has no area, so he is offered nothing until Ben gives him a base.
    if (profile.baseLatitude === null || profile.baseLongitude === null) continue;
    const distance = distanceMiles(needs.location, {
      latitude: profile.baseLatitude,
      longitude: profile.baseLongitude,
    });
    if (distance > profile.radiusMiles + softRadiusMiles) continue;
    const outsideRadiusMiles = distance > profile.radiusMiles ? distance - profile.radiusMiles : null;

    // Availability: through the one resolver. It also answers for whether he still works here.
    if (!(await isEngaged(scope, profile.partyId))) continue;
    let starts: string[];
    // No day in the horizon is opened by anything he or the desk vouched for: he has no working days.
    let noDays = false;
    if (query.booking) {
      if (!(await bookingFits(scope, query.booking, profile.partyId, now))) continue;
      starts = [query.booking.firstDay];
    } else {
      const diary = await capacityOverDays(
        scope,
        { contractorPartyId: profile.partyId, from: today, days: MATCH_HORIZON_DAYS },
        now,
      );
      starts = startDays(diary, Math.max(needs.minutes, 1)).filter((day) => day <= window.through);
      noDays = !diary.some((day) => day.window);
    }
    const [firstFreeDay] = starts;
    // Days opened, none free for this job inside the window: skipped. No days opened at all: chosen,
    // and he picks his days to accept.
    const awaitingDays = !firstFreeDay && noDays && !!query.includeAwaitingDays;
    if (!firstFreeDay && !awaitingDays) continue;

    const lastJob = lastJobs.get(profile.partyId);
    (awaitingDays ? waiting : candidates).push({
      contractorPartyId: profile.partyId,
      skills: needs.skills,
      distanceMiles: distance,
      firstFreeDay: firstFreeDay ?? '',
      freeDays: starts.length,
      ...(awaitingDays ? { awaitingDays: true } : {}),
      rating: profile.rating,
      daysSinceLastJob: lastJob ? Math.max(0, (now.getTime() - lastJob.getTime()) / DAY_MS) : null,
      outsideRadiusMiles,
      ...(needs.locationFromDistrict ? { distanceFromDistrict: true } : {}),
    });
  }
  const ranked = insideRadiusFirst(rankCandidates(candidates));
  // Anyone with a free day in the window comes before anyone who must pick his; those keep nearest first.
  return [
    ...ranked.sort((a, b) => compareTimeframeDays(needs.customerTimeframe, a.firstFreeDay, b.firstFreeDay)),
    ...insideRadiusFirst(rankCandidates(waiting)),
  ];
};

export function compareTimeframeDays(timeframe: CustomerTimeframe | null, a: string, b: string): number {
  if (timeframe?.urgency === 'urgent') return a.localeCompare(b);
  if (timeframe?.byDate) return Number(a > timeframe.byDate) - Number(b > timeframe.byDate);
  return 0;
}
