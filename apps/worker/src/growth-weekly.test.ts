/**
 * Intent: HAO-1300's growth skill is woken by the queue's `growth.weekly` job and drafts only while the
 * founder has switched `growth.drafting` on. Run as the production worker runs it: the job claimed by
 * the real worker, with a scripted drafter that counts how often it is asked.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { modelGrowthDrafter } from '@handy-os/agents';
import { FakeModelClient } from '@handy-os/agents/testing';
import { partyActor, type GrowthDrafter, type GrowthPageBrief } from '@handy-os/contracts';
import { enqueueJob, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  lapseGrowthDrafts,
  postHogFromEnv,
  searchConsoleFromEnv,
  setGrowthDrafting,
} from '@handy-os/orchestration';
import { fakeGoogle, fakePostHog, testServiceAccount } from '@handy-os/orchestration/testing';
import { setStandingDay } from '@handy-os/scheduling';
import { runDueQueue } from './testing';

const MONDAY = new Date('2026-12-14T07:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
let clock = MONDAY;
const asked: GrowthPageBrief[] = [];

/** Set by a test: runs while the model is being asked, as the founder's click could. */
let whileAsking: (() => Promise<void>) | null = null;

const drafter: GrowthDrafter = {
  draftPage: async (brief) => {
    asked.push(brief);
    await whileAsking?.();
    return { lead: [brief.jobs[0]!] };
  },
  draftOffer: async () => null,
};

/** A standing day lapses unless its handyman vouches again, so each wake vouches for its own day once. */
let vouchedAt = 0;
const vouch = async () => {
  if (vouchedAt === clock.getTime()) return;
  vouchedAt = clock.getTime();
  for (const dayOfWeek of [1, 2, 3, 4, 5])
    await withBusiness(t.db, seeded.first, (scope) =>
      setStandingDay(
        scope,
        {
          partyId: seeded.first.parties.contractor,
          dayOfWeek,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          by: partyActor(seeded.first.parties.owner),
        },
        clock,
      ),
    );
};

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());
// Each case starts with nothing waiting, so none leans on what an earlier one drafted.
beforeEach(async () => {
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, (scope) =>
      lapseGrowthDrafts(scope, new Date(MONDAY.getTime() + 900 * 86_400_000)),
    );
});

const wake = async (runOn: string, tag = 'first', using: GrowthDrafter = drafter) => {
  await vouch();
  await withBusiness(t.db, seeded.first, (scope) =>
    enqueueJob(
      scope,
      { type: 'growth.weekly', payload: { runOn }, dedupeKey: `test:${runOn}:${tag}`, runAt: clock },
      clock,
    ),
  );
  await runDueQueue(t.db, { clock: () => clock, growthDrafter: using });
};

const drafts = async (businessId: string) =>
  (
    await t.admin<{ n: number }>(
      `select count(*)::int as n from growth_drafts where business_id = $1 and state = 'waiting'`,
      [businessId],
    )
  )[0]!.n;

const switchTo = (on: boolean) =>
  withBusiness(t.db, seeded.first, (scope) =>
    setGrowthDrafting(scope, on, partyActor(seeded.first.parties.owner), clock),
  );

describe('the growth weekly wake on the worker', () => {
  it('drafts nothing and asks the drafter nothing while growth.drafting is off', async () => {
    await wake('2026-12-14');
    expect(asked).toHaveLength(0);
    expect(await drafts(seeded.first.businessId)).toBe(0);
  });

  it('drafts for the founder once they have switched it on, and only for that business', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setGrowthDrafting(scope, true, partyActor(seeded.first.parties.owner), clock),
    );
    const secondBefore = await drafts(seeded.second.businessId);
    clock = new Date(MONDAY.getTime() + 7 * 86_400_000);
    await wake('2026-12-21');
    expect(asked).toHaveLength(1);
    expect(await drafts(seeded.first.businessId)).toBe(1);
    expect(await drafts(seeded.second.businessId)).toBe(secondBefore);
  });

  it('drafts a week once however often it is delivered, though nothing else holds it back', async () => {
    clock = new Date(MONDAY.getTime() + 21 * 86_400_000);
    await switchTo(true);
    await wake('2027-01-04');
    const askedAfterFirst = asked.length;
    expect(await drafts(seeded.first.businessId)).toBe(1);
    // The draft is gone from the waiting list, so only the week's own receipt stands in the way.
    await withBusiness(t.db, seeded.first, (scope) =>
      lapseGrowthDrafts(scope, new Date(clock.getTime() + 400 * 86_400_000)),
    );
    expect(await drafts(seeded.first.businessId)).toBe(0);
    await wake('2027-01-04', 'again');
    expect(await drafts(seeded.first.businessId)).toBe(0);
    expect(asked).toHaveLength(askedAfterFirst);
  });

  it('saves nothing when the founder switches it off while the words are being written', async () => {
    clock = new Date(MONDAY.getTime() + 28 * 86_400_000);
    await switchTo(true);
    const before = await drafts(seeded.first.businessId);
    whileAsking = () =>
      withBusiness(t.db, seeded.first, async (scope) => {
        await setGrowthDrafting(scope, false, partyActor(seeded.first.parties.owner), clock);
      });
    clock = new Date(MONDAY.getTime() + 28 * 86_400_000);
    const askedBefore = asked.length;
    await wake('2027-01-11');
    whileAsking = null;
    expect(asked).toHaveLength(askedBefore + 1);
    expect(await drafts(seeded.first.businessId)).toBe(before);
  });

  it('retries the week when the model provider fails, and drafts it once the provider answers', async () => {
    clock = new Date(MONDAY.getTime() + 35 * 86_400_000);
    await switchTo(true);
    const before = await drafts(seeded.first.businessId);
    const down = modelGrowthDrafter(
      new FakeModelClient({ specialist: () => ({ error: 'provider down', status: 503 }) }),
    );
    await wake('2027-01-18', 'provider', down);
    const job = async () =>
      (
        await t.admin<{ status: string; attempts: number; last_error: string | null }>(
          `select status, attempts, last_error from queue.jobs where business_id = $1 and dedupe_key = $2`,
          [seeded.first.businessId, 'test:2027-01-18:provider'],
        )
      )[0]!;
    // The failure reached the queue as an error: the job waits to be tried again and nothing was drafted.
    expect(await job()).toMatchObject({ status: 'pending', attempts: 1 });
    expect((await job()).last_error).not.toBeNull();
    expect(await drafts(seeded.first.businessId)).toBe(before);

    clock = new Date(clock.getTime() + 60_000);
    await runDueQueue(t.db, { clock: () => clock, growthDrafter: drafter });
    expect(await job()).toMatchObject({ status: 'done' });
    expect(await drafts(seeded.first.businessId)).toBe(before + 1);
  });

  // HAO-2145 (HAO-2156): a failing PostHog never stops the week's growth run, drafting on, through the real queue.
  it('drafts the week after the PostHog read fails in the same queue run, with Search Console read beside it', async () => {
    clock = new Date(MONDAY.getTime() + 42 * 86_400_000);
    await switchTo(true);
    const before = await drafts(seeded.first.businessId);
    const posthog = fakePostHog({ status: 503 });
    const google = fakeGoogle({});
    const client = postHogFromEnv(
      { POSTHOG_PERSONAL_API_KEY: 'phx_test_key_not_real', POSTHOG_PROJECT_ID: '424242' },
      posthog.fetchImpl,
    )!;
    const searchConsole = searchConsoleFromEnv(
      {
        SEARCH_CONSOLE_SERVICE_ACCOUNT: testServiceAccount(),
        SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid',
      },
      google.fetchImpl,
    )!;
    // How many PostHog calls had already failed when the drafter was first asked: the failure comes first.
    const failedBeforeDrafting: number[] = [];
    const watching: GrowthDrafter = {
      ...drafter,
      draftPage: (brief) => {
        failedBeforeDrafting.push(posthog.requests.length);
        return drafter.draftPage(brief);
      },
    };
    await vouch();
    // Queued in the order the week runs them: the two reads a day early, the wake last.
    for (const [type, key, runAt] of [
      ['growth.posthog', 'test:2027-01-25:posthog', new Date(clock.getTime() - 2_000)],
      ['growth.search_console', 'test:2027-01-25:search', new Date(clock.getTime() - 1_000)],
      ['growth.weekly', 'test:2027-01-25:weekly', clock],
    ] as const)
      await withBusiness(t.db, seeded.first, (scope) =>
        enqueueJob(scope, { type, payload: { runOn: '2027-01-25' }, dedupeKey: key, runAt }, clock),
      );
    await runDueQueue(t.db, {
      clock: () => clock,
      growthDrafter: watching,
      postHog: { client, businessId: seeded.first.businessId },
      searchConsole,
    });
    const job = async (key: string) =>
      (
        await t.admin<{ status: string; attempts: number; last_error: string | null }>(
          `select status, attempts, last_error from queue.jobs where business_id = $1 and dedupe_key = $2`,
          [seeded.first.businessId, key],
        )
      )[0]!;
    const failed = await job('test:2027-01-25:posthog');
    expect(failed).toMatchObject({ status: 'pending', attempts: 1 });
    expect(failed.last_error).toMatch(/503/);
    expect(failedBeforeDrafting).toEqual([1]);
    expect(await job('test:2027-01-25:search')).toMatchObject({ status: 'done' });
    expect(
      await t.admin<{ state: string }>(
        `select state from search_console_reads where business_id = $1 and run_on = '2027-01-25'`,
        [seeded.first.businessId],
      ),
    ).toEqual([{ state: 'read' }]);
    expect(await job('test:2027-01-25:weekly')).toMatchObject({ status: 'done', attempts: 1 });
    expect(await drafts(seeded.first.businessId)).toBe(before + 1);
  });
});
