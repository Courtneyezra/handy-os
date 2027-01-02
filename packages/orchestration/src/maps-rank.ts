/**
 * Google Maps rank check for the growth skill (HAO-2124, part maps-rank-check). The queue's
 * `growth.maps_rank` asks DataForSEO's Google Maps SERP API through treg's pass-through (treg.to/call/dataforseo), in its standard queue ($0.0006 a search),
 * for each of `MAPS_RANK_SEARCHES` at each point of a 5 by 5 grid 2 km apart centred on the premises, once
 * a week, and keeps one row a point and search in `maps_rank_points`: the profile's rank by its place id
 * (null when it is not in the list), the result count and the first result's place id. Figures and place
 * ids only; no search word or point names a person.
 *
 * Every call goes through the one treg caller (`treg.ts`), so its charge counts toward treg's own monthly cap
 * (`growth.treg_cap_usd`) as well as this check's (`growth.maps_rank_cap_usd`, default $2). This check's cap
 * counts what treg has billed for this job in the month, a run that posted and never finished included, and
 * stops a run that would pass it; the founder's panel says so once, `takeMapsRankCap`. The profile's place id and the
 * premises' coordinates are held by the worker alone (`MAPS_RANK_PLACE_ID`, `MAPS_RANK_CENTRE` as
 * "lat,lng"). A search DataForSEO could not answer is left out of the week; a treg failure throws, so the
 * queue tries the week once more with the same keys, and past that the week goes on without this read. A
 * stop by treg's cap, a refusal or a call whose answer was lost ends the run as `stopped` and is told by
 * `tregStopsToShow`.
 */
import {
  MAPS_RANK_DEFAULT_CAP_USD,
  MAPS_RANK_SEARCHES,
  MAPS_RUN_SEARCHES,
  MAPS_SEARCH_COST_MICRO_USD,
  MapsRankPoint,
  mapsGridPoints,
  systemActor,
  type GrowthMapsRank,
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
import { and, desc, eq, isNull } from 'drizzle-orm';
import { nextObservation, tregMonthSpentMicro, type TregCaller } from './treg';

const { mapsRankRuns, mapsRankPoints, settings } = schema;

/** treg's pass-through to DataForSEO: the provider's own paths under treg's base, billed to the team's treg balance. */
const API = 'dataforseo/serp/google/maps';
const TOOL = 'dataforseo.serp.google.maps';
/** Reading a posted task is free at DataForSEO; the ceiling only has to be above what treg reserves for it, in US dollars. */
const GET_MAX_COST_USD = 0.0001;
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
export type MapsSearchAnswer = { placeIds: string[] } | null;

/** The week a batch of searches is for, and who it is for: the treg caller keys and counts each call by it. */
export interface MapsSearchContext {
  db: Database;
  business: { businessId: string };
  runOn: string;
  now: Date;
  assertCurrent?: (scope: BusinessScope) => Promise<void>;
}

export interface MapsSearch {
  /** `stopped` says treg's cap or a refusal held the rest back; the answers so far are kept. */
  search(
    requests: MapsSearchRequest[],
    context: MapsSearchContext,
  ): Promise<{ answers: Map<string, MapsSearchAnswer>; stopped: 'cap' | 'refused' | 'uncertain' | null }>;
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
    result?: { items?: { type?: unknown; place_id?: unknown }[] }[] | null;
  }[];
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The DataForSEO-through-treg client and the profile it looks for, or null when there is no treg caller, or
 * the place id or the centre is not set: the check is then off.
 */
export function mapsRankFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  treg: TregCaller | null,
  options: { sleep?: (ms: number) => Promise<void>; pollMs?: number; maxWaitMs?: number } = {},
): MapsRankConfig | null {
  const placeId = env.MAPS_RANK_PLACE_ID?.trim();
  const centre = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(env.MAPS_RANK_CENTRE ?? '');
  if (!treg || !placeId || !centre) return null;
  const latitude = Number(centre[1]);
  const longitude = Number(centre[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const sleep = options.sleep ?? wait;
  const pollMs = options.pollMs ?? 15_000;
  const maxWaitMs = options.maxWaitMs ?? 10 * 60_000;
  const client: MapsSearch = {
    async search(requests, context) {
      const answers = new Map<string, MapsSearchAnswer>(requests.map((r) => [r.tag, null]));
      const pending = new Map<string, string>(); // task id -> tag
      let stopped: 'cap' | 'refused' | 'uncertain' | null = null;
      const call = (request: string, path: string, maxCostUsd: number, body?: unknown) =>
        treg.call(context.db, context.business, {
          job: 'growth.maps_rank',
          runOn: context.runOn,
          request,
          now: context.now,
          tool: TOOL,
          path: `${API}/${path}`,
          maxCostUsd,
          ...(body === undefined ? {} : { body }),
          ...(context.assertCurrent ? { assertCurrent: context.assertCurrent } : {}),
        });
      for (let i = 0; i < requests.length && !stopped; i += POST_BATCH) {
        const batch = requests.slice(i, i + POST_BATCH);
        const posted = await call(
          `task_post:${i / POST_BATCH}`,
          'task_post',
          (batch.length * MAPS_SEARCH_COST_MICRO_USD) / 1_000_000,
          batch.map((r) => ({
            keyword: r.keyword,
            location_coordinate: `${r.latitude},${r.longitude},15z`,
            language_code: 'en',
            depth: 20,
            tag: r.tag,
          })),
        );
        if (posted.kind === 'stopped') {
          stopped = posted.reason;
          break;
        }
        const tasks = (posted.json as DataForSeoAnswer | null)?.tasks;
        for (const task of Array.isArray(tasks) ? tasks : [])
          if (
            task?.status_code === CREATED &&
            typeof task.id === 'string' &&
            typeof task.data?.tag === 'string'
          )
            pending.set(task.id, task.data.tag);
      }
      const deadline = Date.now() + maxWaitMs;
      while (pending.size > 0 && !stopped) {
        for (const [id, tag] of [...pending]) {
          // Each look at a task is a fresh observation under its own key, so treg never answers a poll from
          // an earlier one's stored "not ready yet"; a look that was never sent is asked again under its key.
          const got = await call(
            await nextObservation(
              context.db,
              context.business,
              'growth.maps_rank',
              context.runOn,
              `task_get:${id}`,
            ),
            `task_get/advanced/${id}`,
            GET_MAX_COST_USD,
          );
          if (got.kind === 'stopped') {
            stopped = got.reason;
            break;
          }
          const task = (got.json as DataForSeoAnswer | null)?.tasks?.[0];
          if (task?.status_code === OK) {
            const items = Array.isArray(task.result?.[0]?.items) ? task.result[0].items : [];
            const placeIds = items.flatMap((item) =>
              item?.type === 'maps_search' && typeof item.place_id === 'string' ? [item.place_id] : [],
            );
            answers.set(tag, { placeIds });
            pending.delete(id);
          } else if (task && task.status_code !== 40601 && task.status_code !== 40602) {
            pending.delete(id);
          }
        }
        if (pending.size === 0 || stopped || Date.now() + pollMs > deadline) break;
        await sleep(pollMs);
      }
      return { answers, stopped };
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
  | { outcome: 'stopped'; reason: 'cap' | 'refused' | 'uncertain' }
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
  const allowed = await withBusiness(db, business, async (scope) => {
    const [existing] = await scope.tx
      .select({ id: mapsRankRuns.id })
      .from(mapsRankRuns)
      .where(and(eq(mapsRankRuns.businessId, scope.businessId), eq(mapsRankRuns.runOn, runOn)));
    if (existing) return 'done' as const;
    // What this month's other weeks have cost treg, batches posted by a run that never finished included; this
    // week's own calls are left out, as the run is about to make them again.
    const spentMicro = await tregMonthSpentMicro(scope, now, {
      job: 'growth.maps_rank',
      exceptRunOn: runOn,
    });
    const capMicro = Math.round((await mapsRankCapUsd(scope)) * 1_000_000);
    const wouldSpend = spentMicro + MAPS_RUN_SEARCHES * MAPS_SEARCH_COST_MICRO_USD;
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
  const { answers, stopped } = await config.client.search(requests, {
    db,
    business,
    runOn,
    now,
    ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
  });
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
  if (kept.length === 0)
    return stopped ? { outcome: 'stopped', reason: stopped } : { outcome: 'unavailable' };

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

async function weekOf(scope: BusinessScope, run: { id: string; runOn: string }): Promise<GrowthMapsWeek> {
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
  return { runOn: run.runOn, points: rows };
}

/** The latest good week and the one before it, as `read_growth` returns them; null when none has been read. */
export async function latestMapsRank(scope: BusinessScope): Promise<GrowthMapsRank | null> {
  const [latest, before] = await scope.tx
    .select({ id: mapsRankRuns.id, runOn: mapsRankRuns.runOn })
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
