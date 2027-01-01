/**
 * Intent: HAO-2145's growth-posthog-read part. A weekly read calls the saved PostHog Endpoint once per
 * week with a read-only key and keeps figures (no visitor id) by landing page, campaign and page-test
 * version; a key PostHog refuses is kept and told to the founder once, not retried; any other failure
 * throws so the queue retries; and one business's figures never reach another's. PostHog is a recorded
 * answer behind a fake `fetch`: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { postHogFromEnv, postHogWindow, runPostHogRead, takePostHogRefusal } from './index';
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
const founder = (business: SeededBusinesses['first']) => partyActor(business.parties.owner);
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
        taps: { whatsapp: 20, call: 5, form: 9 },
      },
      {
        page: 'nottingham/painter-decorator',
        source: 'google',
        medium: 'cpc',
        campaign: 'painter-decorator-nottingham',
        version: 'service-standard',
        visitors: 160,
        visits: 200,
        taps: { whatsapp: 13, call: 3, form: 7 },
      },
      {
        page: 'nottingham/painter-decorator',
        source: null,
        medium: null,
        campaign: null,
        version: 'service-price-first',
        visitors: 90,
        visits: 100,
        taps: { whatsapp: 4, call: 1, form: 2 },
      },
      {
        page: null,
        source: null,
        medium: null,
        campaign: null,
        version: null,
        visitors: 40,
        visits: 50,
        taps: { whatsapp: 0, call: 0, form: 0 },
      },
      {
        page: 'nottingham',
        source: null,
        medium: null,
        campaign: null,
        version: null,
        visitors: 20,
        visits: 25,
        taps: { whatsapp: 0, call: 0, form: 0 },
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

  it.each([
    [401, 'first', '2026-12-21'],
    [403, 'second', '2026-12-21'],
  ] as const)(
    'keeps a key PostHog refuses with %i, does not throw, and tells the founder once',
    async (status, which, runOn) => {
      const business = seeded[which];
      const run = await runPostHogRead(t.db, business, {
        client: clientOn(fakePostHog({ status })),
        now: new Date('2026-12-20T18:00:00Z'),
        runOn,
      });
      expect(run).toEqual({ outcome: 'refused' });
      expect(await figuresOf(business, runOn)).toMatchObject([{ state: 'refused', figures: [] }]);
      const told = await withBusiness(t.db, business, (scope) =>
        takePostHogRefusal(scope, founder(business), MONDAY),
      );
      expect(told).toEqual({ at: expect.any(String) });
      expect(
        await withBusiness(t.db, business, (scope) => takePostHogRefusal(scope, founder(business), MONDAY)),
      ).toBeNull();
    },
  );

  it('does not tell a refusal again when the next week is refused too, ', async () => {
    const refused = fakePostHog({ status: 403 });
    await runPostHogRead(t.db, seeded.first, {
      client: clientOn(refused),
      now: new Date('2026-12-27T18:00:00Z'),
      runOn: '2026-12-28',
    });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        takePostHogRefusal(scope, founder(seeded.first), MONDAY),
      ),
    ).toBeNull();
    await runPostHogRead(t.db, seeded.first, {
      client: clientOn(fakePostHog({})),
      now: new Date('2027-01-03T18:00:00Z'),
      runOn: '2027-01-04',
    });
    // A good read after a refusal means the key works: a later look has nothing to tell.
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        takePostHogRefusal(scope, founder(seeded.first), MONDAY),
      ),
    ).toBeNull();
  });

  it('clears a refusal nobody was shown once a good read follows, and tells the next refusal afresh', async () => {
    const business = seeded.second;
    const base = (runOn: string) => ({ now: new Date(`${runOn}T05:00:00Z`), runOn });
    await runPostHogRead(t.db, business, {
      client: clientOn(fakePostHog({ status: 401 })),
      ...base('2027-02-01'),
    });
    await runPostHogRead(t.db, business, { client: clientOn(fakePostHog({})), ...base('2027-02-08') });
    expect(
      await withBusiness(t.db, business, (scope) => takePostHogRefusal(scope, founder(business), MONDAY)),
    ).toBeNull();
    await runPostHogRead(t.db, business, {
      client: clientOn(fakePostHog({ status: 403 })),
      ...base('2027-02-15'),
    });
    const told = await withBusiness(t.db, business, (scope) =>
      takePostHogRefusal(scope, founder(business), MONDAY),
    );
    // Only the newest refusal is told, with its own date, not the cleared one's.
    expect(told).toEqual({ at: '2027-02-15T05:00:00.000Z' });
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
