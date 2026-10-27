/**
 * Who is asked first, among the handymen who could do a job (PRD requirement 15). Eligibility is
 * decided before this (skills, territory, diary capacity); this orders the eligible on three things:
 *
 *   route fit   how well the job sits in his days, 0 to 1: how close it brings his best day to the
 *               day aim, and how little driving it adds (route density); see `routeFit`
 *   rating      the business's rating of his work, 1 to 5; unrated reads as the middle
 *   fairness    how long since he was last given a job; never given one reads as the longest
 *
 * Each is scored from 0 to 1 and weighed. With the shared weights route fit leads: rating and
 * fairness separate handymen whose days take the job about as well, and never overturn a day the job
 * clearly fits better. A tie keeps the routed-day order.
 * Fairness reads jobs he was given, never offers he answered: declining, or letting an offer lapse,
 * costs nothing.
 *
 * FILL FIRST. While work is thin (the forward diaries of the handymen who could take the job are
 * under the business's threshold, 60% by default), fairness weighs nothing: the job goes to the
 * handyman whose open day it fills, which is what makes his day pay (hos-day-packer-strategy, step 1).
 * `rankingWeights` chooses between the two.
 *
 * Proved by packages/domain/src/offer-rank.test.ts and orchestration's matcher and day tests.
 */

export interface OfferRankWeights {
  route: number;
  rating: number;
  fairness: number;
}

/** Work is shared: fairness separates handymen whose days take the job about as well. */
export const SHARED_RANK_WEIGHTS: OfferRankWeights = { route: 0.6, rating: 0.25, fairness: 0.15 };
/** Work is thin: fill the day the job fits best; fairness weighs nothing. */
export const FILL_FIRST_RANK_WEIGHTS: OfferRankWeights = { route: 0.75, rating: 0.25, fairness: 0 };

/** Below this share of their forward diaries full, the handymen are ranked fill-first. */
export const DEFAULT_FILL_FIRST_BELOW_PERCENT = 60;

/**
 * The weights for one ranking: fill-first while the forward diaries of the handymen being ranked are,
 * on average, less full than `belowPercent`; shared once they are as full or fuller.
 */
export function rankingWeights(
  forwardUtilisation: number,
  belowPercent: number = DEFAULT_FILL_FIRST_BELOW_PERCENT,
): OfferRankWeights {
  return forwardUtilisation * 100 < belowPercent ? FILL_FIRST_RANK_WEIGHTS : SHARED_RANK_WEIGHTS;
}

/** Past this many days since his last job, fairness is full. */
export const FAIRNESS_HORIZON_DAYS = 14;

export const MIN_RATING = 1;
export const MAX_RATING = 5;

/** Of the route fit, the share that is the day aim; the rest is the driving the job adds. */
export const ROUTE_AIM_SHARE = 0.8;

export interface OfferRankInput {
  /** How well the job sits in his days, from 0 (no day takes it) to 1 (it fills his day to the aim, no added drive). */
  routeFit: number;
  /** 1 to 5, or null when nobody has rated him. */
  rating: number | null;
  /** Days since he was last given a job, or null when he never has been. */
  daysSinceLastJob: number | null;
}

export interface OfferRankScore {
  route: number;
  rating: number;
  fairness: number;
  total: number;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The route fit of his best day for the job: the gap it leaves to the day aim and the drive it adds,
 * each against its own scale (the aim; the business's longest drive between two jobs). A handyman no
 * day of whose can take the job fits not at all.
 */
export function routeFit(
  fit: { aimGapPence: number; addedDriveMinutes: number; fits: boolean },
  scale: { dayAimPence: number; maxDriveMinutes: number },
): number {
  if (!fit.fits || scale.dayAimPence <= 0 || scale.maxDriveMinutes <= 0) return 0;
  const aim = clamp01(fit.aimGapPence / scale.dayAimPence);
  const drive = clamp01(fit.addedDriveMinutes / scale.maxDriveMinutes);
  return clamp01(1 - ROUTE_AIM_SHARE * aim - (1 - ROUTE_AIM_SHARE) * drive);
}

/** The three scores and their weighed total, for one handyman. */
export function offerRankScore(
  input: OfferRankInput,
  weights: OfferRankWeights = SHARED_RANK_WEIGHTS,
): OfferRankScore {
  const route = clamp01(input.routeFit);
  const rating =
    input.rating === null ? 0.5 : clamp01((input.rating - MIN_RATING) / (MAX_RATING - MIN_RATING));
  const fairness =
    input.daysSinceLastJob === null ? 1 : clamp01(input.daysSinceLastJob / FAIRNESS_HORIZON_DAYS);
  const total = weights.route * route + weights.rating * rating + weights.fairness * fairness;
  return { route, rating, fairness, total: Math.round(total * 1e6) / 1e6 };
}

/**
 * The handymen in the order they are asked. `items` arrive in the routed-day order; `read` gives each
 * one's route fit, rating and days since his last job. Highest total first; a tie keeps the order given.
 */
export function rankForOffer<T>(
  items: readonly T[],
  read: (item: T) => OfferRankInput,
  weights: OfferRankWeights = SHARED_RANK_WEIGHTS,
): Array<{ item: T; score: OfferRankScore }> {
  return items
    .map((item, place) => ({ item, place, score: offerRankScore(read(item), weights) }))
    .sort((a, b) => b.score.total - a.score.total || a.place - b.place)
    .map(({ item, score }) => ({ item, score }));
}
