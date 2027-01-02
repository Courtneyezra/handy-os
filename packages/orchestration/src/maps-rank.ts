/**
 * Google Maps rank check for the growth skill (HAO-2124, part maps-rank-check). The queue's
 * `growth.maps_rank` asks DataForSEO's Google Maps SERP API through treg's pass-through (treg.to/call/dataforseo), in its standard queue ($0.0006 a search),
 * for each of `MAPS_RANK_SEARCHES` at each point of a 5 by 5 grid 2 km apart centred on the premises, once
 * a week, and keeps one row a point and search in `maps_rank_points`: the profile's rank by its place id
 * (null when it is not in the list), the result count and the first result's place id. Figures and place
 * ids only; no search word or point names a person.
 *
 * The treg key, the profile's place id and the premises' coordinates are held by the worker alone
 * (`TREG_KEY`, `MAPS_RANK_PLACE_ID`, `MAPS_RANK_CENTRE` as "lat,lng"); none
 * is logged, stored or put in an error. Every failure of DataForSEO is kept quiet: a point that fails is
 * left out of the week, and a run where every point failed keeps nothing and ends without an error, so
 * the Search Console read and the rest of the growth skill are never held by it.
 * A monthly spend cap (`growth.maps_rank_cap_usd`, default $2) stops a run that would pass it; the
 * founder's panel says so once (`takeMapsRankCap`).
 */
import {
  MAPS_CENTRE_POINT,
  MAPS_RIVALS_KEPT,
  MapsPlaceItem,
  MapsSearchRivals,
  parseMapsRivals,
  MAPS_RANK_DEFAULT_CAP_USD,
  MAPS_RANK_SEARCHES,
  MAPS_RUN_SEARCHES,
  MAPS_SEARCH_COST_MICRO_USD,
  MapsRankPoint,
  mapsGridPoints,
  systemActor,
  type GrowthMapsRank,
  type MapsRival,
  type GrowthMapsWeek,
} from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm';

const { mapsRankRuns, mapsRankPoints, settings } = schema;

/** treg's pass-through to DataForSEO: the provider's own paths under treg's base, billed to the team's treg balance. */
const API = 'https://treg.to/call/dataforseo/serp/google/maps';
const READER = systemActor('maps_rank');
export const MAPS_RANK_CAP_SETTING = 'growth.maps_rank_cap_usd';
/** DataForSEO takes up to 100 tasks in one post. */
const POST_BATCH = 100;
/** A task DataForSEO reports as created, and one it reports as done. */
const CREATED = 20100;
const OK = 20000;

export interface MapsSearchRequest {
  /** Comes back with the answer, so the answer finds its point. */
  tag: string;
  keyword: string;
  latitude: number;
  longitude: number;
}

/** A search's answer: the place ids of the Maps list in order. Null for a search that failed. */
export type MapsSearchAnswer = { placeIds: string[]; places?: MapsRival[] } | null;

export interface MapsSearch {
  search(requests: MapsSearchRequest[]): Promise<Map<string, MapsSearchAnswer>>;
}

export interface MapsRankConfig {
  client: MapsSearch;
  /** The Business Profile's Google place id. */
  placeId: string;
  centre: { latitude: number; longitude: number };
}

/** The parts of DataForSEO's answers read here; every field may be missing, and is checked where it is used. */
interface DataForSeoAnswer {
  tasks?: {
    id?: unknown;
    status_code?: unknown;
    data?: { tag?: unknown };
    result?: { items?: unknown[] }[] | null;
  }[];
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The DataForSEO-through-treg client and the profile it looks for, or null when the treg key, the place id
 * or the centre is not set: the check is then off.
 */
export function mapsRankFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
  options: { sleep?: (ms: number) => Promise<void>; pollMs?: number; maxWaitMs?: number } = {},
): MapsRankConfig | null {
  const token = env.TREG_KEY?.trim();
  const placeId = env.MAPS_RANK_PLACE_ID?.trim();
  const centre = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(env.MAPS_RANK_CENTRE ?? '');
  if (!token || !placeId || !centre) return null;
  const latitude = Number(centre[1]);
  const longitude = Number(centre[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const sleep = options.sleep ?? wait;
  const pollMs = options.pollMs ?? 15_000;
  const maxWaitMs = options.maxWaitMs ?? 10 * 60_000;
  const call = async (path: string, body?: unknown): Promise<DataForSeoAnswer> => {
    const response = await fetchImpl(`${API}/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'x-treg-token': token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`DataForSEO answered ${response.status}`);
    return (await response.json()) as DataForSeoAnswer;
  };
  const client: MapsSearch = {
    async search(requests) {
      const answers = new Map<string, MapsSearchAnswer>(requests.map((r) => [r.tag, null]));
      const pending = new Map<string, string>(); // task id -> tag
      for (let i = 0; i < requests.length; i += POST_BATCH) {
        const batch = requests.slice(i, i + POST_BATCH);
        try {
          const posted = await call(
            'task_post',
            batch.map((r) => ({
              keyword: r.keyword,
              location_coordinate: `${r.latitude},${r.longitude},15z`,
              language_code: 'en',
              depth: 20,
              tag: r.tag,
            })),
          );
          for (const task of Array.isArray(posted?.tasks) ? posted.tasks : [])
            if (
              task?.status_code === CREATED &&
              typeof task.id === 'string' &&
              typeof task.data?.tag === 'string'
            )
              pending.set(task.id, task.data.tag);
        } catch {
          // A batch that did not post leaves its points unanswered.
        }
      }
      const deadline = Date.now() + maxWaitMs;
      while (pending.size > 0) {
        for (const [id, tag] of [...pending]) {
          try {
            const got = await call(`task_get/advanced/${id}`);
            const task = got?.tasks?.[0];
            if (task?.status_code === OK) {
              const items = Array.isArray(task.result?.[0]?.items) ? task.result[0].items : [];
              // The same answer gives the ids and the businesses: no second call.
              const places = items.flatMap((item) => {
                const parsed = MapsPlaceItem.safeParse(item);
                return parsed.success ? [parsed.data] : [];
              });
              const placeIds = items.flatMap((item) => {
                const it = item as { type?: unknown; place_id?: unknown } | null;
                return it?.type === 'maps_search' && typeof it.place_id === 'string' ? [it.place_id] : [];
              });
              answers.set(tag, { placeIds, places });
              pending.delete(id);
            } else if (task && task.status_code !== 40601 && task.status_code !== 40602) {
              pending.delete(id);
            }
          } catch {
            // Asked again on the next round, until the deadline.
          }
        }
        if (pending.size === 0 || Date.now() + pollMs > deadline) break;
        await sleep(pollMs);
      }
      return answers;
    },
  };
  return { client, placeId, centre: { latitude, longitude } };
}

/** The cap in US dollars: the setting when it holds a positive number, else the default. */
export async function mapsRankCapUsd(scope: BusinessScope): Promise<number> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, MAPS_RANK_CAP_SETTING)));
  const value = row?.value;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1000
    ? value
    : MAPS_RANK_DEFAULT_CAP_USD;
}

/** The founder's cap, through the one settings writer. The caller has checked the right to change it. */
export async function setMapsRankCapUsd(
  scope: BusinessScope,
  usd: number,
  by: Parameters<typeof writeSetting>[1]['by'],
  now: Date,
) {
  if (!Number.isFinite(usd) || usd <= 0 || usd > 1000)
    throw new Error('the cap is a number of dollars above 0');
  return writeSetting(scope, {
    key: MAPS_RANK_CAP_SETTING,
    value: usd,
    by,
    at: now,
    reason: 'The founder set the monthly cap on Google Maps rank checks',
  });
}

export type MapsRankRun =
  | { outcome: 'read'; points: number }
  | { outcome: 'capped' }
  | { outcome: 'unavailable' }
  | { outcome: 'done' };

/**
 * One week's check. A week already on the record is not asked again. The calls to DataForSEO are made
 * outside any transaction. A run that would take the month's searches past the cap sends nothing and is
 * kept as `capped`.
 */
export async function runMapsRankRead(
  db: Database,
  business: { businessId: string },
  options: {
    config: MapsRankConfig;
    now: Date;
    runOn: string;
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
  },
): Promise<MapsRankRun> {
  const { config, now, runOn } = options;
  const month = runOn.slice(0, 7);
  const nextMonth = new Date(Date.UTC(Number(runOn.slice(0, 4)), Number(runOn.slice(5, 7)), 1))
    .toISOString()
    .slice(0, 10);
  const allowed = await withBusiness(db, business, async (scope) => {
    const [existing] = await scope.tx
      .select({ id: mapsRankRuns.id })
      .from(mapsRankRuns)
      .where(and(eq(mapsRankRuns.businessId, scope.businessId), eq(mapsRankRuns.runOn, runOn)));
    if (existing) return 'done' as const;
    const [spent] = await scope.tx
      .select({ searches: sql<number>`coalesce(sum(${mapsRankRuns.searches}), 0)::int` })
      .from(mapsRankRuns)
      .where(
        and(
          eq(mapsRankRuns.businessId, scope.businessId),
          gte(mapsRankRuns.runOn, `${month}-01`),
          lt(mapsRankRuns.runOn, nextMonth),
        ),
      );
    const capMicro = Math.round((await mapsRankCapUsd(scope)) * 1_000_000);
    const wouldSpend = ((spent?.searches ?? 0) + MAPS_RUN_SEARCHES) * MAPS_SEARCH_COST_MICRO_USD;
    if (wouldSpend <= capMicro) return 'go' as const;
    await options.assertCurrent?.(scope);
    const [last] = await scope.tx
      .select({ state: mapsRankRuns.state })
      .from(mapsRankRuns)
      .where(eq(mapsRankRuns.businessId, scope.businessId))
      .orderBy(desc(mapsRankRuns.runOn))
      .limit(1);
    const [run] = await scope.tx
      .insert(mapsRankRuns)
      .values({
        businessId: scope.businessId,
        runOn,
        state: 'capped',
        searches: 0,
        // Told once: a cap that follows another cap is already told.
        shownAt: last?.state === 'capped' ? now : null,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: mapsRankRuns.id });
    if (!run) return 'done' as const;
    await appendEvent(scope, {
      type: 'maps_rank.run',
      actor: READER,
      subjectId: run.id,
      payload: { state: 'capped', searches: 0, points: 0 },
      idempotencyKey: `maps_rank.run:${runOn}`,
      occurredAt: now,
    });
    return 'capped' as const;
  });
  if (allowed === 'done') return { outcome: 'done' };
  if (allowed === 'capped') return { outcome: 'capped' };

  const grid = mapsGridPoints(config.centre);
  const requests = grid.flatMap((point) =>
    MAPS_RANK_SEARCHES.map((keyword) => ({
      tag: `${point.row}:${point.col}:${keyword}`,
      keyword,
      latitude: point.latitude,
      longitude: point.longitude,
    })),
  );
  let answers = new Map<string, MapsSearchAnswer>();
  try {
    answers = await config.client.search(requests);
  } catch {
    // Quiet by design: see the file's note.
  }
  const kept: MapsRankPoint[] = [];
  for (const point of grid)
    for (const search of MAPS_RANK_SEARCHES) {
      const answer = answers.get(`${point.row}:${point.col}:${search}`);
      if (!answer) continue;
      const placeIds = answer.placeIds.slice(0, 200);
      const index = placeIds.indexOf(config.placeId);
      const parsed = MapsRankPoint.safeParse({
        search,
        row: point.row,
        col: point.col,
        rank: index === -1 ? null : index + 1,
        resultCount: placeIds.length,
        firstPlaceId: placeIds[0] ?? null,
      });
      if (parsed.success) kept.push(parsed.data);
    }
  if (kept.length === 0) return { outcome: 'unavailable' };
  const rivals = rivalsAtCentre(answers, config.placeId);

  return withBusiness(db, business, async (scope) => {
    await options.assertCurrent?.(scope);
    const [run] = await scope.tx
      .insert(mapsRankRuns)
      .values({
        businessId: scope.businessId,
        runOn,
        state: 'read',
        // Every search sent is counted, answered or not, so the cap errs on the side of spending less.
        searches: requests.length,
        rivals,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: mapsRankRuns.id });
    if (!run) return { outcome: 'done' as const };
    await appendEvent(scope, {
      type: 'maps_rank.run',
      actor: READER,
      subjectId: run.id,
      payload: { state: 'read', searches: requests.length, points: kept.length },
      idempotencyKey: `maps_rank.run:${runOn}`,
      occurredAt: now,
    });
    for (const point of kept) {
      const [row] = await scope.tx
        .insert(mapsRankPoints)
        .values({
          businessId: scope.businessId,
          runId: run.id,
          search: point.search,
          gridRow: point.row,
          gridCol: point.col,
          rank: point.rank,
          resultCount: point.resultCount,
          firstPlaceId: point.firstPlaceId,
          createdAt: now,
        })
        .returning({ id: mapsRankPoints.id });
      await appendEvent(scope, {
        type: 'maps_rank.point',
        actor: READER,
        subjectId: row!.id,
        payload: { rank: point.rank },
        idempotencyKey: `maps_rank.point:${run.id}:${point.search}:${point.row}:${point.col}`,
        occurredAt: now,
      });
    }
    return { outcome: 'read' as const, points: kept.length };
  });
}

/** Each search's top ten at the grid's centre, from the answers already received, and the profile's own standing. */
function rivalsAtCentre(answers: Map<string, MapsSearchAnswer>, ownPlaceId: string): MapsSearchRivals[] {
  const out: MapsSearchRivals[] = [];
  for (const search of MAPS_RANK_SEARCHES) {
    const places = answers.get(`${MAPS_CENTRE_POINT.row}:${MAPS_CENTRE_POINT.col}:${search}`)?.places;
    if (!places) continue;
    const index = places.findIndex((p) => p.placeId === ownPlaceId);
    const own = index === -1 ? null : places[index]!;
    const parsed = MapsSearchRivals.safeParse({
      search,
      top: places.slice(0, MAPS_RIVALS_KEPT),
      own: own ? { rank: index + 1, rating: own.rating, reviewCount: own.reviewCount } : null,
    });
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

async function weekOf(
  scope: BusinessScope,
  run: { id: string; runOn: string; rivals: unknown },
): Promise<GrowthMapsWeek> {
  const rows = await scope.tx
    .select({
      search: mapsRankPoints.search,
      row: mapsRankPoints.gridRow,
      col: mapsRankPoints.gridCol,
      rank: mapsRankPoints.rank,
      resultCount: mapsRankPoints.resultCount,
      firstPlaceId: mapsRankPoints.firstPlaceId,
    })
    .from(mapsRankPoints)
    .where(and(eq(mapsRankPoints.businessId, scope.businessId), eq(mapsRankPoints.runId, run.id)))
    .orderBy(mapsRankPoints.search, mapsRankPoints.gridRow, mapsRankPoints.gridCol);
  return { runOn: run.runOn, points: rows, rivals: parseMapsRivals(run.rivals) };
}

/** The latest good week and the one before it, as `read_growth` returns them; null when none has been read. */
export async function latestMapsRank(scope: BusinessScope): Promise<GrowthMapsRank | null> {
  const [latest, before] = await scope.tx
    .select({ id: mapsRankRuns.id, runOn: mapsRankRuns.runOn, rivals: mapsRankRuns.rivals })
    .from(mapsRankRuns)
    .where(and(eq(mapsRankRuns.businessId, scope.businessId), eq(mapsRankRuns.state, 'read')))
    .orderBy(desc(mapsRankRuns.runOn))
    .limit(2);
  if (!latest) return null;
  return {
    thisWeek: await weekOf(scope, latest),
    lastWeek: before ? await weekOf(scope, before) : null,
  };
}

/**
 * Whether the spend cap stopped a run and the founder has not been told: returns when it did, and marks it
 * told in the same transaction, so a second look finds nothing.
 */
export async function takeMapsRankCap(
  scope: BusinessScope,
  by: Parameters<typeof appendEvent>[1]['actor'],
  now: Date,
): Promise<{ at: string } | null> {
  const [latest] = await scope.tx
    .select({ state: mapsRankRuns.state })
    .from(mapsRankRuns)
    .where(eq(mapsRankRuns.businessId, scope.businessId))
    .orderBy(desc(mapsRankRuns.runOn))
    .limit(1);
  // A good run since the cap means the cap no longer holds anything back.
  if (latest?.state !== 'capped') return null;
  const rows = await scope.tx
    .update(mapsRankRuns)
    .set({ shownAt: now })
    .where(
      and(
        eq(mapsRankRuns.businessId, scope.businessId),
        eq(mapsRankRuns.state, 'capped'),
        isNull(mapsRankRuns.shownAt),
      ),
    )
    .returning({ id: mapsRankRuns.id, at: mapsRankRuns.createdAt });
  for (const row of rows)
    await appendEvent(scope, {
      type: 'maps_rank.cap_shown',
      actor: by,
      subjectId: row.id,
      payload: {},
      idempotencyKey: `maps_rank.cap_shown:${row.id}`,
      occurredAt: now,
    });
  const newest = rows.map((row) => row.at.getTime()).sort((a, b) => b - a)[0];
  return newest === undefined ? null : { at: new Date(newest).toISOString() };
}
