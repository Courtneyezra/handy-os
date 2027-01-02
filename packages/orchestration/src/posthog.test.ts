/**
 * Intent: HAO-2145's growth-posthog-read part. A weekly read calls the saved PostHog Endpoint once per
 * week with a read-only key and keeps figures (no visitor id) by landing page, campaign and page-test
 * version; a key PostHog refuses is kept as a durable event, not retried; any other failure
 * throws so the queue retries; and one business's figures never reach another's. PostHog is a recorded
 * answer behind a fake `fetch`: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { postHogFromEnv, postHogWindow, runPostHogRead } from './index';
import { fakePostHog } from './testing';

const SUNDAY_EVENING = new Date('2026-12-13T18:00:00Z');
const MONDAY = new Date('2026-12-14T06:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
const env = {
  POSTHOG_PERSONAL_API_KEY: 'phx_test_key_not_real',
  POSTHOG_PROJECT_ID: '424242',
  POSTHOG_APP_HOST: 'https://eu.posthog.com',
};

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const clientOn = (posthog: ReturnType<typeof fakePostHog>) => postHogFromEnv(env, posthog.fetchImpl)!;
const figuresOf = (business: SeededBusinesses['first'], runOn: string) =>
  t.admin<{ state: string; figures: unknown[]; window_start: string; window_end: string }>(
    `select state, figures, window_start::text, window_end::text from posthog_reads where business_id = $1 and run_on = $2`,
    [business.businessId, runOn],
  );

describe('the weekly PostHog read', () => {
  it('runs the saved Endpoint with the key as a bearer token and keeps the figures by page, campaign and version, with no visitor id', async () => {
    const posthog = fakePostHog({});
    const run = await runPostHogRead(t.db, seeded.first, {
      client: clientOn(posthog),
      now: SUNDAY_EVENING,
      runOn: '2026-12-14',
    });
    expect(run).toEqual({ outcome: 'read', rows: 5 });
    expect(posthog.requests).toEqual([
      {
        url: 'https://eu.posthog.com/api/projects/424242/endpoints/handy_growth_visits/run',
        method: 'POST',
        authorization: 'Bearer phx_test_key_not_real',
        body: JSON.stringify({ variables: { date_from: '2026-11-15', date_to: '2026-12-12' } }),
      },
    ]);
    const [row] = await figuresOf(seeded.first, '2026-12-14');
    expect(row).toMatchObject({ state: 'read', window_start: '2026-11-15', window_end: '2026-12-12' });
    // The two addresses of the painter page with one campaign add up (150 + 10 visitors, 180 + 20 visits);
    // the page the website does not serve keeps its visits with no page; a source that is not one of the
    // website's and an unknown version become null.
    expect(row!.figures).toEqual([
      {
        page: 'home',
        source: null,
        medium: null,
        campaign: null,
        version: null,
        visitors: 300,
        visits: 340,
      },
      {
        page: 'nottingham/painter-decorator',
        source: 'google',
        medium: 'cpc',
        campaign: 'painter-decorator-nottingham',
        version: 'service-standard',
        visitors: 160,
        visits: 200,
      },
      {
        page: 'nottingham/painter-decorator',
        source: null,
        medium: null,
        campaign: null,
        version: 'service-price-first',
        visitors: 90,
        visits: 100,
      },
      {
        page: null,
        source: null,
        medium: null,
        campaign: null,
        version: null,
        visitors: 40,
        visits: 50,
      },
      {
        page: 'nottingham',
        source: null,
        medium: null,
        campaign: null,
        version: null,
        visitors: 20,
        visits: 25,
      },
    ]);
    expect(JSON.stringify(row!.figures)).not.toMatch(/ph-visitor|distinct/);
    expect(postHogWindow(SUNDAY_EVENING)).toEqual({ startDate: '2026-11-15', endDate: '2026-12-12' });
  });

  it('is not read again for a week already on the record', async () => {
    const posthog = fakePostHog({});
    const run = await runPostHogRead(t.db, seeded.first, {
      client: clientOn(posthog),
      now: MONDAY,
      runOn: '2026-12-14',
    });
    expect(run).toEqual({ outcome: 'done' });
    expect(posthog.requests).toEqual([]);
    expect(await figuresOf(seeded.second, '2026-12-14')).toEqual([]);
  });

  /** The state the week's durable `posthog.read` event records, null when the week has no such event. */
  const eventState = async (business: SeededBusinesses['first'], runOn: string) =>
    (
      await t.admin<{ state: string }>(
        `select payload->>'state' as state from events where business_id = $1 and type = 'posthog.read' and idempotency_key = $2`,
        [business.businessId, `posthog.read:${runOn}`],
      )
    )[0]?.state ?? null;

  it.each([
    [401, 'first'],
    [403, 'second'],
  ] as const)(
    'keeps a key PostHog refuses with %i and does not throw, and records it as a durable event',
    async (status, which) => {
      const business = seeded[which];
      const run = await runPostHogRead(t.db, business, {
        client: clientOn(fakePostHog({ status })),
        now: new Date('2026-12-20T18:00:00Z'),
        runOn: '2026-12-21',
      });
      expect(run).toEqual({ outcome: 'refused' });
      expect(await figuresOf(business, '2026-12-21')).toMatchObject([{ state: 'refused', figures: [] }]);
      expect(await eventState(business, '2026-12-21')).toBe('refused');
      // Only that week: a good read the week before says nothing of a refusal.
      expect(await eventState(business, '2026-12-14')).not.toBe('refused');
    },
  );

  it('keeps a refusal to the business whose key was refused', async () => {
    await runPostHogRead(t.db, seeded.second, {
      client: clientOn(fakePostHog({ status: 403 })),
      now: new Date('2026-12-27T18:00:00Z'),
      runOn: '2026-12-28',
    });
    expect(await eventState(seeded.second, '2026-12-28')).toBe('refused');
    expect(await eventState(seeded.first, '2026-12-28')).toBeNull();
  });

  it('throws on a failure that is not a refusal, so the queue tries again, and keeps nothing', async () => {
    await expect(
      runPostHogRead(t.db, seeded.first, {
        client: clientOn(fakePostHog({ status: 503 })),
        now: new Date('2027-01-10T18:00:00Z'),
        runOn: '2027-01-11',
      }),
    ).rejects.toThrow(/503/);
    expect(await figuresOf(seeded.first, '2027-01-11')).toEqual([]);
  });
});

describe('the PostHog client', () => {
  it('is off without a key or a project', () => {
    expect(postHogFromEnv({})).toBeNull();
    expect(postHogFromEnv({ POSTHOG_PERSONAL_API_KEY: 'phx_x' })).toBeNull();
    expect(postHogFromEnv({ POSTHOG_PROJECT_ID: '1' })).toBeNull();
    expect(postHogFromEnv({ POSTHOG_PERSONAL_API_KEY: 'phx_x', POSTHOG_PROJECT_ID: '../x' })).toBeNull();
  });

  it('does not call a missing saved Endpoint a refused key: it fails, so nobody is told a key was refused', async () => {
    const error = await postHogFromEnv(env, fakePostHog({ status: 404 }).fetchImpl)!
      .visits({ startDate: '2026-11-15', endDate: '2026-12-12' })
      .catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toMatchObject({ name: 'PostHogRefusedError' });
    expect(String((error as Error).message)).toMatch(/404/);
  });

  it('sends the key to the EU cloud’s host only: any other configured host turns the read off', () => {
    for (const host of [
      'https://us.posthog.com',
      'https://attacker.example.invalid',
      'http://eu.posthog.com',
    ])
      expect(postHogFromEnv({ ...env, POSTHOG_APP_HOST: host })).toBeNull();
    expect(postHogFromEnv({ ...env, POSTHOG_APP_HOST: 'https://eu.posthog.com/' })).not.toBeNull();
    const noHost: Record<string, string | undefined> = { ...env };
    delete noHost.POSTHOG_APP_HOST;
    expect(postHogFromEnv(noHost)).not.toBeNull();
  });

  it('gives up on a call that does not answer in time, so a hung connection is a failure the queue retries', async () => {
    const hung: typeof fetch = (_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason));
      });
    const client = postHogFromEnv(env, hung, 20)!;
    await expect(client.visits({ startDate: '2026-11-15', endDate: '2026-12-12' })).rejects.toThrow();
  });

  it('refuses to follow a redirect, so the key is never forwarded', async () => {
    let init: RequestInit | undefined;
    const client = postHogFromEnv(env, async (_url, options) => {
      init = options;
      return Response.json({ columns: [], results: [] });
    })!;
    await client.visits({ startDate: '2026-11-15', endDate: '2026-12-12' }).catch(() => undefined);
    expect(init?.redirect).toBe('error');
  });

  it('never puts the key in an error', async () => {
    const error = await postHogFromEnv(env, fakePostHog({ status: 503 }).fetchImpl)!
      .visits({ startDate: '2026-11-15', endDate: '2026-12-12' })
      .catch((e: Error) => e);
    expect(String((error as Error).message)).not.toContain('phx_test_key_not_real');
  });
});
