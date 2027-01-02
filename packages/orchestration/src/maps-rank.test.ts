/**
 * Intent: HAO-2124's maps-rank-check part. A weekly run asks DataForSEO for six searches at each point of a
 * 5 by 5 grid (150 searches) and keeps one row a point and search; `read_growth` returns this week's grid
 * and last week's; a monthly spend cap stops a run that would pass it and tells the founder once; with
 * no key nothing runs; a point DataForSEO cannot answer is left out; and a treg failure throws for the queue's
 * retry while its refusal ends the run stopped (HAO-2130: the calls go through treg's one caller and their
 * charges count toward its cap). DataForSEO, behind treg, is played by a fake: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAPS_RANK_SEARCHES, partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  latestMapsRank,
  mapsRankCapUsd,
  mapsRankFromEnv,
  runMapsRankRead,
  tregFromEnv,
  TregProviderError,
  setMapsRankCapUsd,
  takeMapsRankCap,
} from './index';
import { fakeDataForSeo, FAKE_TREG_TASK_COST_MICRO, TEST_MAPS_CENTRE, TEST_PLACE_ID } from './testing';

const SUNDAY = new Date('2027-01-03T18:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
const env = {
  TREG_KEY: 'test-treg-key',
  MAPS_RANK_PLACE_ID: TEST_PLACE_ID,
  MAPS_RANK_CENTRE: TEST_MAPS_CENTRE,
};

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const configOn = (google: ReturnType<typeof fakeDataForSeo>, maxWaitMs = 600_000) =>
  mapsRankFromEnv(env, tregFromEnv(env, google.fetchImpl), { sleep: async () => {}, pollMs: 0, maxWaitMs })!;
/** The profile is 3rd for "handyman" everywhere, 1st for "carpenter" in the centre column, and nowhere else. */
const lists = (task: { keyword: string; tag: string }) => {
  const col = Number(task.tag.split(':')[1]);
  if (task.keyword === 'handyman') return ['a', 'b', TEST_PLACE_ID, 'c'];
  if (task.keyword === 'carpenter' && col === 2) return [TEST_PLACE_ID, 'a'];
  return ['x', 'y'];
};
const rows = (business: SeededBusinesses['first']) =>
  t.admin<{
    search: string;
    grid_row: number;
    grid_col: number;
    rank: number | null;
    result_count: number;
    first_place_id: string | null;
  }>(
    `select p.search, p.grid_row, p.grid_col, p.rank, p.result_count, p.first_place_id
       from maps_rank_points p join maps_rank_runs r on r.business_id = p.business_id and r.id = p.run_id
      where p.business_id = $1 and r.run_on >= '2027-01-01' order by p.search, p.grid_row, p.grid_col`,
    [business.businessId],
  );
const runs = (business: SeededBusinesses['first']) =>
  t.admin<{ run_on: string; state: string; searches: number }>(
    `select run_on::text, state, searches from maps_rank_runs where business_id = $1 and run_on >= '2027-01-01' order by run_on`,
    [business.businessId],
  );
const founder = (business: SeededBusinesses['first']) => partyActor(business.parties.owner);

describe('the weekly Google Maps rank check', () => {
  it('sends 150 searches to DataForSEO through treg with the treg key, and keeps a row for each point and search', async () => {
    const google = fakeDataForSeo({ lists });
    const run = await runMapsRankRead(t.db, seeded.first, {
      config: configOn(google),
      now: SUNDAY,
      runOn: '2027-01-04',
    });
    expect(run).toEqual({ outcome: 'read', points: 150 });
    expect(google.tasks.size).toBe(150);
    expect(new Set([...google.tasks.values()].map((task) => task.keyword))).toEqual(
      new Set(MAPS_RANK_SEARCHES),
    );
    expect(google.requests[0]).toEqual({
      url: 'https://treg.to/call/dataforseo/serp/google/maps/task_post',
      token: 'test-treg-key',
      idempotencyKey: 'growth.maps_rank:2027-01-04:task_post:0',
      maxCost: '0.06',
      redirect: 'manual',
    });
    // Its spend is treg's own charge, and is what the monthly treg cap counts: two posts, 100 and 50 searches.
    expect(
      await t.admin<{ micro: string }>(
        `select sum(charge_micro)::text micro from treg_calls where business_id = $1 and job = 'growth.maps_rank' and run_on = '2027-01-04'`,
        [seeded.first.businessId],
      ),
    ).toEqual([{ micro: String(150 * FAKE_TREG_TASK_COST_MICRO) }]);
    const kept = await rows(seeded.first);
    expect(kept).toHaveLength(150);
    expect(kept.find((r) => r.search === 'handyman' && r.grid_row === 0 && r.grid_col === 4)).toEqual({
      search: 'handyman',
      grid_row: 0,
      grid_col: 4,
      rank: 3,
      result_count: 4,
      first_place_id: 'a',
    });
    expect(kept.find((r) => r.search === 'carpenter' && r.grid_col === 2 && r.grid_row === 1)).toMatchObject({
      rank: 1,
      first_place_id: TEST_PLACE_ID,
    });
    expect(kept.find((r) => r.search === 'odd jobs' && r.grid_row === 2)).toMatchObject({
      rank: null,
      result_count: 2,
      first_place_id: 'x',
    });
    expect(await runs(seeded.first)).toEqual([{ run_on: '2027-01-04', state: 'read', searches: 150 }]);
    expect(await rows(seeded.second)).toEqual([]);
  });

  it('does not ask again for a week already on the record', async () => {
    const google = fakeDataForSeo({ lists });
    const run = await runMapsRankRead(t.db, seeded.first, {
      config: configOn(google),
      now: SUNDAY,
      runOn: '2027-01-04',
    });
    expect(run).toEqual({ outcome: 'done' });
    expect(google.requests).toEqual([]);
  });

  it('returns this week and last week to read_growth, and a later week replaces the earlier as this one', async () => {
    const better = fakeDataForSeo({
      lists: (task) => (task.keyword === 'handyman' ? [TEST_PLACE_ID] : lists(task)),
    });
    await runMapsRankRead(t.db, seeded.first, {
      config: configOn(better),
      now: new Date('2027-01-10T18:00:00Z'),
      runOn: '2027-01-11',
    });
    const read = await withBusiness(t.db, seeded.first, (scope) => latestMapsRank(scope));
    expect(read!.thisWeek.runOn).toBe('2027-01-11');
    expect(read!.lastWeek!.runOn).toBe('2027-01-04');
    expect(read!.thisWeek.points).toHaveLength(150);
    expect(read!.thisWeek.points.find((p) => p.search === 'handyman')!.rank).toBe(1);
    expect(read!.lastWeek!.points.find((p) => p.search === 'handyman')!.rank).toBe(3);
    // The other business sees only its own seeded week, never this business's.
    expect((await withBusiness(t.db, seeded.second, (scope) => latestMapsRank(scope)))!.thisWeek.runOn).toBe(
      '2026-10-05',
    );
  });

  it('leaves out a point that failed and still keeps the rest', async () => {
    const google = fakeDataForSeo({
      lists: (task) => (task.keyword === 'fencing' && task.tag.startsWith('0:0:') ? 'fail' : lists(task)),
    });
    const run = await runMapsRankRead(t.db, seeded.second, {
      config: configOn(google),
      now: SUNDAY,
      runOn: '2027-01-04',
    });
    expect(run).toEqual({ outcome: 'read', points: 149 });
    expect(
      (await rows(seeded.second)).some((r) => r.search === 'fencing' && r.grid_row === 0 && r.grid_col === 0),
    ).toBe(false);
  });
});

describe('when DataForSEO cannot be used', () => {
  it('is off with no key, with no place id or with a centre that is not a point', () => {
    const treg = tregFromEnv(env);
    expect(mapsRankFromEnv({}, null)).toBeNull();
    expect(mapsRankFromEnv(env, tregFromEnv({ ...env, TREG_KEY: '' }))).toBeNull();
    expect(mapsRankFromEnv({ ...env, MAPS_RANK_PLACE_ID: undefined }, treg)).toBeNull();
    expect(mapsRankFromEnv({ ...env, MAPS_RANK_CENTRE: 'Nottingham' }, treg)).toBeNull();
  });

  it('keeps nothing and throws nothing when DataForSEO answers no search, and a later week can still run', async () => {
    const run = await runMapsRankRead(t.db, seeded.first, {
      config: configOn(fakeDataForSeo({ lists: () => 'fail' })),
      now: new Date('2027-02-07T18:00:00Z'),
      runOn: '2027-02-08',
    });
    expect(run).toEqual({ outcome: 'unavailable' });
    expect((await runs(seeded.first)).map((r) => r.run_on)).toEqual(['2027-01-04', '2027-01-11']);
  });

  it('throws when treg fails, so the queue can try the week again with the same keys, and keeps nothing', async () => {
    const google = fakeDataForSeo({ lists, post: 503 });
    await expect(
      runMapsRankRead(t.db, seeded.first, {
        config: configOn(google),
        now: new Date('2027-02-07T18:00:00Z'),
        runOn: '2027-02-08',
      }),
    ).rejects.toBeInstanceOf(TregProviderError);
    const retry = fakeDataForSeo({ lists });
    expect(
      await runMapsRankRead(t.db, seeded.first, {
        config: configOn(retry),
        now: new Date('2027-02-07T18:30:00Z'),
        runOn: '2027-02-08',
      }),
    ).toEqual({ outcome: 'read', points: 150 });
    expect(retry.requests[0]!.idempotencyKey).toBe(google.requests[0]!.idempotencyKey);
  });

  it('ends stopped as uncertain, and does not ask again, when a posted batch gets no answer', async () => {
    const lost = fakeDataForSeo({ lists, dropAfterBilling: [0] });
    const config = configOn(lost);
    const run = { now: new Date('2027-02-14T18:00:00Z'), runOn: '2027-02-15' };
    expect(await runMapsRankRead(t.db, seeded.first, { config, ...run })).toEqual({
      outcome: 'stopped',
      reason: 'uncertain',
    });
    expect(await runMapsRankRead(t.db, seeded.first, { config, ...run })).toEqual({
      outcome: 'stopped',
      reason: 'uncertain',
    });
    expect(lost.requests).toHaveLength(1);
    expect((await runs(seeded.first)).map((r) => r.run_on)).not.toContain('2027-02-15');
  });

  it('ends stopped, asking nothing more, when treg refuses the key', async () => {
    const refused = fakeDataForSeo({ lists, reply: () => Response.json({}, { status: 401 }) });
    const run = await runMapsRankRead(t.db, seeded.second, {
      config: configOn(refused),
      now: new Date('2027-03-07T18:00:00Z'),
      runOn: '2027-03-08',
    });
    expect(run).toEqual({ outcome: 'stopped', reason: 'refused' });
    expect(refused.requests).toHaveLength(1);
    expect((await runs(seeded.second)).map((r) => r.run_on)).not.toContain('2027-03-08');
  });
});

describe('the monthly spend cap', () => {
  it('defaults to two dollars and takes a new figure through the settings writer', async () => {
    expect(await withBusiness(t.db, seeded.first, (scope) => mapsRankCapUsd(scope))).toBe(2);
    await withBusiness(t.db, seeded.second, (scope) =>
      setMapsRankCapUsd(scope, 0.1, founder(seeded.second), SUNDAY),
    );
    expect(await withBusiness(t.db, seeded.second, (scope) => mapsRankCapUsd(scope))).toBe(0.1);
  });

  it('stops the run that would pass the cap, sends nothing, and tells the founder once', async () => {
    // Treg billed business two $0.042 for January's first run; a run's 150 searches are held at $0.09, past a $0.10 cap.
    const google = fakeDataForSeo({ lists });
    const second = await runMapsRankRead(t.db, seeded.second, {
      config: configOn(google),
      now: new Date('2027-01-10T18:00:00Z'),
      runOn: '2027-01-11',
    });
    expect(second).toEqual({ outcome: 'capped' });
    expect(google.requests).toEqual([]);
    expect(await runs(seeded.second)).toEqual([
      { run_on: '2027-01-04', state: 'read', searches: 150 },
      { run_on: '2027-01-11', state: 'capped', searches: 0 },
    ]);
    const told = await withBusiness(t.db, seeded.second, (scope) =>
      takeMapsRankCap(scope, founder(seeded.second), SUNDAY),
    );
    expect(told).not.toBeNull();
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        takeMapsRankCap(scope, founder(seeded.second), SUNDAY),
      ),
    ).toBeNull();
    // Next week is capped too, and is not told again.
    await runMapsRankRead(t.db, seeded.second, {
      config: configOn(google),
      now: new Date('2027-01-17T18:00:00Z'),
      runOn: '2027-01-18',
    });
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        takeMapsRankCap(scope, founder(seeded.second), SUNDAY),
      ),
    ).toBeNull();
  });

  it('counts a month at a time: the same cap lets the first run of February go', async () => {
    const google = fakeDataForSeo({ lists });
    const run = await runMapsRankRead(t.db, seeded.second, {
      config: configOn(google),
      now: new Date('2027-02-01T06:00:00Z'),
      runOn: '2027-02-01',
    });
    expect(run).toEqual({ outcome: 'read', points: 150 });
  });
});

describe('reading what treg has answered', () => {
  it('reads a task again until it is ready, never replaying a stored "not ready yet"', async () => {
    // treg keeps the answer of a call sent with a key for a day, so a keyed poll would be told "not ready" for good.
    const google = fakeDataForSeo({ lists, pending: 2 });
    const run = await runMapsRankRead(t.db, seeded.first, {
      config: configOn(google, 20_000),
      now: new Date('2027-03-14T18:00:00Z'),
      runOn: '2027-03-15',
    });
    expect(run).toEqual({ outcome: 'read', points: 150 });
    const polls = google.requests.filter((r) => r.url.includes('/task_get/'));
    expect(polls).toHaveLength(150 * 3);
    // Each look at a task is its own key, so treg's stored "pending" of the first is never the answer to the next.
    expect(new Set(polls.map((r) => r.idempotencyKey)).size).toBe(150 * 3);
    expect(polls.slice(0, 3).map((r) => r.idempotencyKey?.split(':').slice(-3).join(':'))).toEqual([
      'task_get:task-1:1',
      'task_get:task-2:1',
      'task_get:task-3:1',
    ]);
    expect(google.requests.find((r) => r.url.endsWith('/task_post'))!.idempotencyKey).toBe(
      'growth.maps_rank:2027-03-15:task_post:0',
    );
  });

  it('counts batches treg billed for a run that never finished toward the Maps cap, not only finished runs', async () => {
    await withBusiness(t.db, seeded.second, (scope) =>
      setMapsRankCapUsd(scope, 0.1, founder(seeded.second), SUNDAY),
    );
    // The batches are posted and billed ($0.042), then no task can be read, so the run keeps no row.
    const unread = fakeDataForSeo({ lists: () => 'fail' });
    expect(
      await runMapsRankRead(t.db, seeded.second, {
        config: configOn(unread, 200),
        now: new Date('2027-05-02T18:00:00Z'),
        runOn: '2027-05-03',
      }),
    ).toEqual({ outcome: 'unavailable' });
    expect(unread.requests.some((r) => r.url.endsWith('/task_post'))).toBe(true);
    const next = fakeDataForSeo({ lists });
    expect(
      await runMapsRankRead(t.db, seeded.second, {
        config: configOn(next),
        now: new Date('2027-05-09T18:00:00Z'),
        runOn: '2027-05-10',
      }),
    ).toEqual({ outcome: 'capped' });
    expect(next.requests).toEqual([]);
  });
});
