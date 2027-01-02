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

  it('puts the PostHog read on the clock twelve hours before the Monday it feeds, once, so it is on the record before growth.weekly', async () => {
    const now = new Date('2026-12-02T09:00:00Z');
    await scheduleMeasuringAgent(t.db, seeded.second, now);
    await scheduleMeasuringAgent(t.db, seeded.second, now);
    expect(
      await t.admin(
        `select dedupe_key, (run_at at time zone 'UTC')::text as run_at from queue.jobs where business_id = $1 and type = 'growth.posthog'`,
        [seeded.second.businessId],
      ),
    ).toEqual([{ dedupe_key: 'growth.posthog:2026-12-07', run_at: '2026-12-06 18:00:00' }]);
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

  // HAO-1300: the growth skill wakes after the measuring agent's run, once for its Monday, drafting on or off (HAO-2156: an off week still records its pages to improve).
  it('queues the growth skill’s weekly wake for the same Monday whether or not the founder has drafting on', async () => {
    const business = seeded.second;
    const growth = () =>
      t.admin<{ dedupe_key: string }>(
        `select dedupe_key from queue.jobs where business_id = $1 and type = 'growth.weekly' order by dedupe_key`,
        [business.businessId],
      );
    // Off: the wake is queued all the same, because an off week still records the pages to improve.
    await weeklyMeasuringAgent(t.db, business, new Date('2026-12-21T06:05:00Z'), '2026-12-21');
    expect(await growth()).toEqual([{ dedupe_key: 'growth.weekly:2026-12-21' }]);
    // On: the same Monday's run, delivered again, queues no second wake however often it is delivered.
    await withBusiness(t.db, business, (scope) =>
      setGrowthDrafting(scope, true, partyActor(business.parties.owner), new Date('2026-12-21T06:10:00Z')),
    );
    await weeklyMeasuringAgent(t.db, business, new Date('2026-12-21T06:45:00Z'), '2026-12-21');
    await weeklyMeasuringAgent(t.db, business, new Date('2026-12-21T06:50:00Z'), '2026-12-21');
    expect(await growth()).toEqual([{ dedupe_key: 'growth.weekly:2026-12-21' }]);
  });
});
