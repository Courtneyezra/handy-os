/**
 * Intent: HAO-2124's maps-rank-check part. A weekly run asks DataForSEO for six searches at each point of a
 * 5 by 5 grid (150 searches) and keeps one row a point and search; `read_growth` returns this week's grid
 * and last week's; a monthly spend cap stops a run that would pass it and tells the founder once; and with
 * no key, or when DataForSEO fails, nothing is kept and nothing throws, one failed point included.
 * DataForSEO is played by a fake: no live call is made.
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
  setMapsRankCapUsd,
  takeMapsRankCap,
} from './index';
import { fakeDataForSeo, TEST_MAPS_CENTRE, TEST_PLACE_ID } from './testing';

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

const configOn = (google: ReturnType<typeof fakeDataForSeo>) =>
  mapsRankFromEnv(env, google.fetchImpl, { sleep: async () => {}, pollMs: 0 })!;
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
    });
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
    expect(mapsRankFromEnv({})).toBeNull();
    expect(mapsRankFromEnv({ ...env, TREG_KEY: '' })).toBeNull();
    expect(mapsRankFromEnv({ ...env, MAPS_RANK_PLACE_ID: undefined })).toBeNull();
    expect(mapsRankFromEnv({ ...env, MAPS_RANK_CENTRE: 'Nottingham' })).toBeNull();
  });

  it('keeps nothing and throws nothing when every search fails, and a later week can still run', async () => {
    for (const google of [fakeDataForSeo({ lists: () => 'fail' }), fakeDataForSeo({ lists, post: 503 })]) {
      const run = await runMapsRankRead(t.db, seeded.first, {
        config: configOn(google),
        now: new Date('2027-02-07T18:00:00Z'),
        runOn: '2027-02-08',
      });
      expect(run).toEqual({ outcome: 'unavailable' });
    }
    expect((await runs(seeded.first)).map((r) => r.run_on)).toEqual(['2027-01-04', '2027-01-11']);
  });
});

describe('the monthly spend cap', () => {
  it('defaults to two dollars and takes a new figure through the settings writer', async () => {
    expect(await withBusiness(t.db, seeded.first, (scope) => mapsRankCapUsd(scope))).toBe(2);
    await withBusiness(t.db, seeded.second, (scope) =>
      setMapsRankCapUsd(scope, 0.15, founder(seeded.second), SUNDAY),
    );
    expect(await withBusiness(t.db, seeded.second, (scope) => mapsRankCapUsd(scope))).toBe(0.15);
  });

  it('stops the run that would pass the cap, sends nothing, and tells the founder once', async () => {
    // Business two has 149 searches... counted as 150 sent in January; a $0.15 cap holds 250 searches in all.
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
      now: new Date('2027-01-31T18:00:00Z'),
      runOn: '2027-02-01',
    });
    expect(run).toEqual({ outcome: 'read', points: 150 });
  });
});

describe('the top ten kept at the centre', () => {
  // HAO-2130 maps-rivals: the top ten at the centre point come from the answers already received.
  it('keeps each search’s top ten at the centre with names, ratings and reviews, and no phone or address, with no extra call', async () => {
    const invented = Array.from({ length: 12 }, (_, i) => `rival-${i + 1}`);
    const google = fakeDataForSeo({
      lists: (task) =>
        task.keyword === 'handyman' ? [...invented.slice(0, 5), TEST_PLACE_ID, ...invented.slice(5)] : ['x'],
      details: (placeId) => ({
        title: placeId === TEST_PLACE_ID ? 'Handy Services' : `Invented Business ${placeId}`,
        phone: '+447700900456',
        address: '2 Made-up Road, Nottingham',
        rating: {
          value: placeId === TEST_PLACE_ID ? 4.8 : 4.2,
          votes_count: placeId === TEST_PLACE_ID ? 27 : 150,
        },
      }),
    });
    await runMapsRankRead(t.db, seeded.first, {
      config: configOn(google),
      now: SUNDAY,
      runOn: '2027-06-07',
    });
    expect(google.requests.filter((r) => r.url.endsWith('task_post'))).toHaveLength(2);
    const [stored] = await t.admin<{ rivals: unknown }>(
      `select rivals from maps_rank_runs where business_id = $1 and run_on = '2027-06-07'`,
      [seeded.first.businessId],
    );
    const read = await withBusiness(t.db, seeded.first, (scope) => latestMapsRank(scope));
    const handyman = read!.thisWeek.rivals.find((r) => r.search === 'handyman')!;
    expect(handyman.top.map((r) => r.placeId)).toEqual(
      invented.slice(0, 5).concat(TEST_PLACE_ID, invented.slice(5, 9)),
    );
    expect(handyman.top[0]).toEqual({
      placeId: 'rival-1',
      name: 'Invented Business rival-1',
      rating: 4.2,
      reviewCount: 150,
    });
    expect(handyman.own).toEqual({ rank: 6, rating: 4.8, reviewCount: 27 });
    expect(JSON.stringify(stored!.rivals)).not.toMatch(/7700900456|Made-up Road/);
  });
});
