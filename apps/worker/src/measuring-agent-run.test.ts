// Intent: HAO-611 piece 8 — the measuring agent runs once a week, on Monday morning: the worker's start
// puts the next Monday's run on the queue, and each run puts the following Monday's on before it reads,
// so one failed week does not end the clock. A job delivered twice runs the week once.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { readSettingHistory, withBusiness } from '@handy-os/db';
import { setGrowthDrafting } from '@handy-os/orchestration';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  nextAgentRun,
  MEASURING_AGENT_DEDUPE,
  scheduleMeasuringAgent,
  weeklyMeasuringAgent,
} from './measuring-agent-run';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const queued = (businessId: string) =>
  t.admin<{ dedupe_key: string; run_at: string }>(
    `select dedupe_key, (run_at at time zone 'UTC')::text as run_at from queue.jobs where business_id = $1 and type = 'measuring_agent.weekly' order by run_at`,
    [businessId],
  );

describe('nextAgentRun', () => {
  it('is the next Monday at six in the morning UTC', () => {
    // 2026-12-07 is a Monday.
    expect(nextAgentRun(new Date('2026-12-07T05:59:00Z'))).toEqual({
      runOn: '2026-12-07',
      at: new Date('2026-12-07T06:00:00Z'),
    });
    expect(nextAgentRun(new Date('2026-12-07T06:00:00Z')).runOn).toBe('2026-12-14');
    expect(nextAgentRun(new Date('2026-12-10T12:00:00Z')).runOn).toBe('2026-12-14');
  });
});

describe('the weekly clock', () => {
  it('puts one run on the queue for the next Monday however many workers start', async () => {
    const now = new Date('2026-12-02T09:00:00Z');
    expect(await scheduleMeasuringAgent(t.db, seeded.first, now)).toEqual({
      runOn: '2026-12-07',
      enqueued: true,
    });
    expect((await scheduleMeasuringAgent(t.db, seeded.first, now)).enqueued).toBe(false);
    const rows = await queued(seeded.first.businessId);
    expect(rows.map((r) => r.dedupe_key)).toEqual([MEASURING_AGENT_DEDUPE('2026-12-07')]);
    expect(rows[0]!.run_at.startsWith('2026-12-07 06:00')).toBe(true);
  });

  it('puts the Search Console read on the clock twelve hours before the Monday it feeds, once', async () => {
    const now = new Date('2026-12-02T09:00:00Z');
    await scheduleMeasuringAgent(t.db, seeded.second, now);
    await scheduleMeasuringAgent(t.db, seeded.second, now);
    expect(
      await t.admin(
        `select dedupe_key, (run_at at time zone 'UTC')::text as run_at from queue.jobs where business_id = $1 and type = 'growth.search_console'`,
        [seeded.second.businessId],
      ),
    ).toEqual([{ dedupe_key: 'growth.search_console:2026-12-07', run_at: '2026-12-06 18:00:00' }]);
  });

  it('puts the indexing check on the clock a quarter of an hour after the Search Console read, as its own job, once', async () => {
    const now = new Date('2026-12-02T09:00:00Z');
    await scheduleMeasuringAgent(t.db, seeded.first, now);
    await scheduleMeasuringAgent(t.db, seeded.first, now);
    expect(
      await t.admin(
        `select dedupe_key, (run_at at time zone 'UTC')::text as run_at from queue.jobs where business_id = $1 and type = 'growth.page_indexing'`,
        [seeded.first.businessId],
      ),
    ).toEqual([{ dedupe_key: 'growth.page_indexing:2026-12-07', run_at: '2026-12-06 18:15:00' }]);
  });

  it('puts the following Monday on the queue and reports the run once, however often the job is delivered', async () => {
    const at = new Date('2026-12-07T06:00:05Z');
    const first = await weeklyMeasuringAgent(t.db, seeded.first, at, '2026-12-07');
    expect(first.next).toBe('2026-12-14');
    expect((await queued(seeded.first.businessId)).map((r) => r.dedupe_key)).toContain(
      MEASURING_AGENT_DEDUPE('2026-12-14'),
    );
    const versions = () =>
      withBusiness(
        t.db,
        seeded.first,
        async (scope) => (await readSettingHistory(scope, 'quoting.measuring_agent')).length,
      );
    expect(await versions()).toBe(1);
    const again = await weeklyMeasuringAgent(
      t.db,
      seeded.first,
      new Date('2026-12-07T06:30:00Z'),
      '2026-12-07',
    );
    expect(again.report).toEqual(first.report);
    expect(await versions()).toBe(1);
  });

  // HAO-1300: the growth skill wakes after the measuring agent's run, once for its Monday, and only while it is on.
  it('queues the growth skill’s weekly wake for the same Monday only while the founder has it on', async () => {
    const business = seeded.second;
    const growth = () =>
      t.admin<{ dedupe_key: string }>(
        `select dedupe_key from queue.jobs where business_id = $1 and type = 'growth.weekly' order by dedupe_key`,
        [business.businessId],
      );
    // Off: the measuring run is on the record and no growth wake is queued.
    await weeklyMeasuringAgent(t.db, business, new Date('2026-12-21T06:05:00Z'), '2026-12-21');
    expect(await growth()).toEqual([]);
    // On: the same Monday's run, delivered again, queues its wake, once however often it is delivered.
    await withBusiness(t.db, business, (scope) =>
      setGrowthDrafting(scope, true, partyActor(business.parties.owner), new Date('2026-12-21T06:10:00Z')),
    );
    await weeklyMeasuringAgent(t.db, business, new Date('2026-12-21T06:45:00Z'), '2026-12-21');
    await weeklyMeasuringAgent(t.db, business, new Date('2026-12-21T06:50:00Z'), '2026-12-21');
    expect(await growth()).toEqual([{ dedupe_key: 'growth.weekly:2026-12-21' }]);
  });
  // HAO-2138: the rival-ad scan is monthly: a run queues the next Monday's jobs, and only a first Monday (day 1 to 7) brings the scan.
  it('queues the rival-ad scan for a first Monday only, once for its month', async () => {
    const business = seeded.second;
    const scans = async () =>
      (
        await t.admin<{ dedupe_key: string }>(
          `select dedupe_key from queue.jobs where business_id = $1 and type = 'growth.ad_scan'`,
          [business.businessId],
        )
      ).map((row) => row.dedupe_key);
    // The run of 2027-01-04 queues Monday 2027-01-11 (the second of its month): no scan for January or any month.
    await weeklyMeasuringAgent(t.db, business, new Date('2027-01-04T06:05:00Z'), '2027-01-04');
    expect(await scans()).not.toContain('growth.ad_scan:2027-01');
    // The run of 2027-01-25 queues Monday 2027-02-01, a first Monday, twice delivered, one scan.
    await weeklyMeasuringAgent(t.db, business, new Date('2027-01-25T06:05:00Z'), '2027-01-25');
    await weeklyMeasuringAgent(t.db, business, new Date('2027-01-25T06:50:00Z'), '2027-01-25');
    expect((await scans()).filter((key) => key === 'growth.ad_scan:2027-02')).toEqual([
      'growth.ad_scan:2027-02',
    ]);
  });
});
