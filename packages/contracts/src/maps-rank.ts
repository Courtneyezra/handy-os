/**
 * Where Handy Services' Google Business Profile ranks in the Google Maps list around the premises
 * (HAO-2124, part maps-rank-check). A weekly queue job asks DataForSEO's Google Maps SERP API for each
 * search at each point of a square grid centred on the premises and keeps, for each point and search, the
 * profile's rank (null when it is not in the list), the number of results and the first result's place id.
 * Only figures and Google place ids are kept: no person is named anywhere in a row.
 *
 * Pure: the client that asks DataForSEO is @handy-os/orchestration's `maps-rank.ts`.
 */
import { z } from 'zod';

/** The grid is this many points a side, centred on the premises. */
export const MAPS_GRID_SIZE = 5;
/** The distance between neighbouring grid points, in kilometres. */
export const MAPS_GRID_SPACING_KM = 2;
/** What people type into Google Maps that the profile should answer. */
export const MAPS_RANK_SEARCHES = [
  'handyman',
  'handyman near me',
  'odd jobs',
  'carpenter',
  'fencing',
  'gutter cleaning',
] as const;
/** One search in DataForSEO's standard queue costs $0.0006, in millionths of a dollar. */
export const MAPS_SEARCH_COST_MICRO_USD = 600;
/** The most a month of runs may cost unless the founder's setting says otherwise, in US dollars. */
export const MAPS_RANK_DEFAULT_CAP_USD = 2;
/** How many searches one run sends. */
export const MAPS_RUN_SEARCHES = MAPS_GRID_SIZE * MAPS_GRID_SIZE * MAPS_RANK_SEARCHES.length;

export const MAPS_RANK_STATES = ['read', 'capped'] as const;
export type MapsRankState = (typeof MAPS_RANK_STATES)[number];

export interface MapsGridPoint {
  /** 0 is the northernmost row. */
  row: number;
  /** 0 is the westernmost column. */
  col: number;
  latitude: number;
  longitude: number;
}

const KM_PER_DEGREE_OF_LATITUDE = 110.574;
const KM_PER_DEGREE_AT_EQUATOR = 111.32;

/** The 25 points of the grid around `centre`, north to south then west to east; the middle one is the centre. */
export function mapsGridPoints(centre: { latitude: number; longitude: number }): MapsGridPoint[] {
  const half = (MAPS_GRID_SIZE - 1) / 2;
  const kmPerDegreeOfLongitude = KM_PER_DEGREE_AT_EQUATOR * Math.cos((centre.latitude * Math.PI) / 180);
  const points: MapsGridPoint[] = [];
  for (let row = 0; row < MAPS_GRID_SIZE; row++)
    for (let col = 0; col < MAPS_GRID_SIZE; col++)
      points.push({
        row,
        col,
        latitude: round5(centre.latitude + ((half - row) * MAPS_GRID_SPACING_KM) / KM_PER_DEGREE_OF_LATITUDE),
        longitude: round5(centre.longitude + ((col - half) * MAPS_GRID_SPACING_KM) / kmPerDegreeOfLongitude),
      });
  return points;
}

const round5 = (n: number) => Math.round(n * 1e5) / 1e5;

/** One search at one grid point, as DataForSEO's answer was kept. */
export const MapsRankPoint = z.strictObject({
  search: z.string().min(1).max(80),
  row: z
    .number()
    .int()
    .min(0)
    .max(MAPS_GRID_SIZE - 1),
  col: z
    .number()
    .int()
    .min(0)
    .max(MAPS_GRID_SIZE - 1),
  /** 1 is the top of the list; null when the profile is not in it. */
  rank: z.number().int().min(1).max(200).nullable(),
  resultCount: z.number().int().min(0).max(200),
  firstPlaceId: z.string().min(1).max(200).nullable(),
});
export type MapsRankPoint = z.infer<typeof MapsRankPoint>;

/** How many of a search's top places are kept for the grid's centre point. */
export const MAPS_RIVALS_KEPT = 10;
/** The grid's centre point, where the rivals are read. */
export const MAPS_CENTRE_POINT = { row: 2, col: 2 } as const;

const Rating = z.number().min(0).max(5).nullable();
const ReviewCount = z.number().int().min(0).max(10_000_000).nullable();

/** A business's website address, as a bare host such as `example.co.uk`: what the monthly ad scan looks up. */
const Domain = z
  .string()
  .max(100)
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);

/**
 * A business in a Maps list: its place id, name, website host and the figures beside it. No phone, address
 * or person. A week read before websites were kept has none.
 */
export const MapsRival = z.strictObject({
  placeId: z.string().min(1).max(200),
  name: z.string().min(1).max(120),
  rating: Rating,
  reviewCount: ReviewCount,
  domain: Domain.optional(),
});
export type MapsRival = z.infer<typeof MapsRival>;

/** The host a Maps item's `domain` names, without `www.`, or nothing when it is not a plain host. */
function hostOf(domain: string | null | undefined): { domain?: string } {
  const host = domain
    ?.trim()
    .toLowerCase()
    .replace(/^www\./, '');
  return host && Domain.safeParse(host).success ? { domain: host } : {};
}

/**
 * One item of DataForSEO's Maps answer, reduced to a `MapsRival`. The answer's phone, address, URL and
 * the rest are not read into the result: this schema strips every key it does not name.
 */
export const MapsPlaceItem = z
  .object({
    type: z.literal('maps_search'),
    place_id: z.string().min(1).max(200),
    title: z.string().trim().min(1),
    domain: z.string().nullish(),
    rating: z.object({ value: z.number().nullish(), votes_count: z.number().nullish() }).nullish(),
  })
  .transform((item) => ({
    placeId: item.place_id,
    name: item.title.slice(0, 120),
    rating:
      typeof item.rating?.value === 'number' && item.rating.value >= 0 && item.rating.value <= 5
        ? item.rating.value
        : null,
    reviewCount:
      typeof item.rating?.votes_count === 'number' &&
      Number.isInteger(item.rating.votes_count) &&
      item.rating.votes_count >= 0
        ? item.rating.votes_count
        : null,
    ...hostOf(item.domain),
  }));

/** One search's top places at the grid's centre point, and where the profile itself stands there. */
export const MapsSearchRivals = z.strictObject({
  search: z.string().min(1).max(80),
  top: z.array(MapsRival).max(MAPS_RIVALS_KEPT),
  own: z
    .strictObject({ rank: z.number().int().min(1).max(200), rating: Rating, reviewCount: ReviewCount })
    .nullable(),
});
export type MapsSearchRivals = z.infer<typeof MapsSearchRivals>;

/** The rivals column as stored; a row that does not parse reads as none rather than holding back the week. */
export function parseMapsRivals(stored: unknown): MapsSearchRivals[] {
  const parsed = z.array(MapsSearchRivals).safeParse(stored);
  return parsed.success ? parsed.data : [];
}

export const GrowthMapsWeek = z.strictObject({
  runOn: z.iso.date(),
  points: z.array(MapsRankPoint).max(MAPS_RUN_SEARCHES),
  /** Each search's top ten at the centre point; empty for a week read before rivals were kept. */
  rivals: z.array(MapsSearchRivals).max(MAPS_RANK_SEARCHES.length).default([]),
});
export type GrowthMapsWeek = z.infer<typeof GrowthMapsWeek>;

/** What `read_growth` returns: the latest week read and the one before it (null when there is none). */
export const GrowthMapsRank = z.strictObject({
  thisWeek: GrowthMapsWeek,
  lastWeek: GrowthMapsWeek.nullable(),
});
export type GrowthMapsRank = z.infer<typeof GrowthMapsRank>;

/**
 * How many more reviews the search's leader has than the profile, or null when either count is unknown or
 * the profile leads or is the leader.
 */
export function mapsReviewGap(rivals: MapsSearchRivals): number | null {
  const leader = rivals.top[0]?.reviewCount;
  if (rivals.own === null || rivals.own.rank === 1 || leader == null || rivals.own.reviewCount == null)
    return null;
  return Math.max(0, leader - rivals.own.reviewCount);
}

export interface MapsRankMove {
  search: string;
  /** Points where the profile rose, including where it came into the list. */
  up: number;
  /** Points where the profile fell, including where it left the list. */
  down: number;
}

/**
 * Each search whose rank moved at some point since last week. Only a point read in both weeks counts, and
 * a search where nothing moved is not named.
 */
export function mapsRankMoves(read: GrowthMapsRank): MapsRankMove[] {
  if (!read.lastWeek) return [];
  const before = new Map(read.lastWeek.points.map((p) => [`${p.search}\u0000${p.row}\u0000${p.col}`, p]));
  const moves = new Map<string, MapsRankMove>();
  for (const now of read.thisWeek.points) {
    const was = before.get(`${now.search}\u0000${now.row}\u0000${now.col}`);
    if (!was || was.rank === now.rank) continue;
    // Out of the list is worse than any place in it.
    const rose = (now.rank ?? Infinity) < (was.rank ?? Infinity);
    const move = moves.get(now.search) ?? { search: now.search, up: 0, down: 0 };
    if (rose) move.up += 1;
    else move.down += 1;
    moves.set(now.search, move);
  }
  return [...moves.values()];
}
