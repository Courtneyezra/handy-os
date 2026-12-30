/**
 * The day packer's order: who a job goes to, at every step where a handyman is chosen (HAO-876,
 * Part 1). Eligibility is decided before this; this orders the handymen who may take the job.
 *
 * The order, first difference wins:
 *   1. a handyman barred from claiming comes last (a bar is a hard rule, as built)
 *   2. a handyman who already holds the job's place comes first, then those a day takes it on before
 *      those none does
 *   3. a handyman on a late hand-back comes after everyone else, still bookable
 *   4. the strategy's own order (below), each ending in the same tie-breaks
 *   5. rating, then who is nearer, then the party id, so the order is always the same
 *
 * Strategies, a founder setting (`allocation.strategy`):
 *   as_built     today's rules; the packer is off and callers keep their own order
 *   full_days    lowest route band, then the day brought nearest the aim, then least added drive
 *   short_drives least added drive first
 *   soonest      earliest day first
 *   fair_share   longest since last given a job first
 * With `sameHandyman` on, whoever last finished a job at the property comes first among the
 * handymen in one route band (full days) or one tie (the others).
 */

export const ALLOCATION_STRATEGIES = [
  'as_built',
  'full_days',
  'short_drives',
  'soonest',
  'fair_share',
] as const;
export type AllocationStrategy = (typeof ALLOCATION_STRATEGIES)[number];
export const DEFAULT_ALLOCATION_STRATEGY: AllocationStrategy = 'as_built';

/** Nearby 0, worked further away 1, an empty day 2, an empty day with a long round trip 3 (`routeBandOf`). */
export type RouteBandRank = 0 | 1 | 2 | 3;

export interface PackerCandidate {
  partyId: string;
  /** His best day for the job: its route band, the gap to the day aim, the drive the job adds and its date. */
  bandRank: RouteBandRank;
  aimGapPence: number;
  addedDriveMinutes: number;
  firstDay: string | null;
  rating: number | null;
  /** From his base to the job; null when unknown. */
  miles: number | null;
  /** Days since he was last given a job; null when never. */
  daysSinceLastJob: number | null;
  holdsPlace: boolean;
  /** He last finished a job at this property. */
  lastAtProperty: boolean;
  barred: boolean;
  /** Handed a job back late within the last seven days. */
  lateHandBack: boolean;
  /** Some day or place he holds takes the job. False comes after every handyman who can. */
  fits?: boolean;
}

export interface PackerOptions {
  strategy: Exclude<AllocationStrategy, 'as_built'>;
  sameHandyman: boolean;
}

const NO_DAY = '9999-12-31';

function strategyKeys(
  a: PackerCandidate,
  b: PackerCandidate,
  { strategy, sameHandyman }: PackerOptions,
): number {
  const band = a.bandRank - b.bandRank;
  // Knowing the home breaks a tie in the strategy's first key and never lifts a handyman over it. It
  // always sits right after that key, so the order stays one lexicographic sort and is the same
  // whatever order the candidates arrive in.
  const home = sameHandyman ? Number(b.lastAtProperty) - Number(a.lastAtProperty) : 0;
  const aim = a.aimGapPence - b.aimGapPence;
  const drive = a.addedDriveMinutes - b.addedDriveMinutes;
  const day = (a.firstDay ?? NO_DAY).localeCompare(b.firstDay ?? NO_DAY);
  const idle = (b.daysSinceLastJob ?? Infinity) - (a.daysSinceLastJob ?? Infinity);
  const idleOrder = Number.isNaN(idle) ? 0 : idle;
  switch (strategy) {
    case 'full_days':
      return band || home || aim || drive;
    case 'short_drives':
      return drive || home || band || aim;
    case 'soonest':
      return day || home || band || aim;
    case 'fair_share':
      return idleOrder || home || band || aim;
  }
}

/** The handymen in the order the packer gives out the job, best first. */
export function packerOrder<T extends PackerCandidate>(
  candidates: readonly T[],
  options: PackerOptions,
): T[] {
  return [...candidates].sort(
    (a, b) =>
      Number(a.barred) - Number(b.barred) ||
      Number(b.holdsPlace) - Number(a.holdsPlace) ||
      Number(a.fits === false) - Number(b.fits === false) ||
      Number(a.lateHandBack) - Number(b.lateHandBack) ||
      strategyKeys(a, b, options) ||
      (b.rating ?? 3) - (a.rating ?? 3) ||
      (a.miles ?? Infinity) - (b.miles ?? Infinity) ||
      a.partyId.localeCompare(b.partyId),
  );
}

/** A day's route band rank from what the route measured, as `routeBandOf` reads it. */
export function bandRankOf(
  bands: { nearbyMaxAddedMinutes: number; farRoundTripMinutes: number },
  route: { jobsThatDay: number; addedDriveMinutes: number },
): RouteBandRank {
  if (route.jobsThatDay > 0) return route.addedDriveMinutes <= bands.nearbyMaxAddedMinutes ? 0 : 1;
  return route.addedDriveMinutes > bands.farRoundTripMinutes ? 3 : 2;
}

/** One day a handyman could take the job on, as `bestPlace` and `placeOrder` weigh it. */
export interface PackerPlace {
  day: string;
  bandRank: RouteBandRank;
  aimGapPence: number;
  /** The drive the job adds; on an empty day, the round trip. */
  addedDriveMinutes: number;
}

/**
 * Places, best first for a strategy: the same keys `packerOrder` gives a handyman's best day, so the
 * day a handyman is held to and the handyman chosen for it come from one comparison. An equal pair
 * goes to the earlier day.
 */
export function placeOrder<T extends PackerPlace>(
  places: readonly T[],
  strategy: Exclude<AllocationStrategy, 'as_built'>,
): T[] {
  const keys = (a: T, b: T) => {
    const band = a.bandRank - b.bandRank;
    const aim = a.aimGapPence - b.aimGapPence;
    const drive = a.addedDriveMinutes - b.addedDriveMinutes;
    const day = a.day.localeCompare(b.day);
    switch (strategy) {
      case 'full_days':
      case 'fair_share':
        return band || aim || drive;
      case 'short_drives':
        return drive || band || aim;
      case 'soonest':
        return day || band || aim;
    }
  };
  return [...places].sort((a, b) => keys(a, b) || a.day.localeCompare(b.day));
}

/** The place a strategy would book the job on, or null when none is open. */
export function bestPlace<T extends PackerPlace>(
  places: readonly T[],
  strategy: Exclude<AllocationStrategy, 'as_built'>,
): T | null {
  return placeOrder(places, strategy)[0] ?? null;
}
