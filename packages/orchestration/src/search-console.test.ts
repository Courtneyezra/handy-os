/**
 * Intent: HAO-1300's growth-search-console part. A weekly read asks Google's Search Console API once per
 * week with a read-only key and keeps figures by page and query for the business; a key Google refuses is
 * kept and told to the founder once, not retried; `read_growth` returns the figures; and one business's
 * figures never reach another's. Google is played by a recorded answer: no live call is made.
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
import {
  latestSearchConsole,
  readGrowth,
  runSearchConsoleRead,
  searchConsoleFromEnv,
  searchConsoleWindow,
  takeSearchConsoleRefusal,
} from './index';
import { fakeGoogle, testServiceAccount } from './testing';

const MONDAY = new Date('2026-12-14T06:00:00Z');
const SUNDAY_EVENING = new Date('2026-12-13T18:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
const account = testServiceAccount();

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const clientOn = (google: ReturnType<typeof fakeGoogle>) =>
  searchConsoleFromEnv(
    { SEARCH_CONSOLE_SERVICE_ACCOUNT: account, SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid' },
    google.fetchImpl,
    () => SUNDAY_EVENING,
  )!;
const founder = (business: SeededBusinesses['first']) => partyActor(business.parties.owner);

describe('the weekly Search Console read', () => {
  it('asks for the last 28 days ending three days back, read-only, and keeps the recorded answer by page and query', async () => {
    const google = fakeGoogle({});
    const run = await runSearchConsoleRead(t.db, seeded.first, {
      client: clientOn(google),
      now: SUNDAY_EVENING,
      runOn: '2026-12-14',
    });
    expect(run).toEqual({ outcome: 'read', rows: 4 });
    expect(searchConsoleWindow(SUNDAY_EVENING)).toEqual({ startDate: '2026-11-13', endDate: '2026-12-10' });
    const analytics = google.requests.find((r) => r.url.includes('/searchAnalytics/query'))!;
    expect(analytics.url).toBe(
      `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent('sc-domain:handy.example.invalid')}/searchAnalytics/query`,
    );
    expect(analytics.authorization).toBe('Bearer test-access-token');
    expect(JSON.parse(analytics.body)).toMatchObject({
      startDate: '2026-11-13',
      endDate: '2026-12-10',
      dimensions: ['page', 'query'],
    });
    const token = google.requests.find((r) => r.url.endsWith('/token'))!;
    const assertion = new URLSearchParams(token.body).get('assertion')!;
    expect(JSON.parse(Buffer.from(assertion.split('.')[1]!, 'base64url').toString())).toMatchObject({
      scope: 'https://www.googleapis.com/auth/webmasters.readonly',
      iss: 'reader@handy-test.iam.gserviceaccount.invalid',
    });
    const [row] = await t.admin<{ state: string; figures: unknown[]; window_end: string }>(
      `select state, figures, window_end::text from search_console_reads where business_id = $1 and run_on = '2026-12-14'`,
      [seeded.first.businessId],
    );
    expect(row!.state).toBe('read');
    // The two addresses of the Nottingham page merge: 120 impressions at 14.1 and 80 at 9.2 average 12.1.
    expect(row!.figures).toEqual([
      {
        page: 'nottingham/painter-decorator',
        query: 'painter decorator nottingham',
        clicks: 14,
        impressions: 420,
        position: 4.2,
      },
      { page: 'home', query: 'painting nottingham', clicks: 2, impressions: 380, position: 11.6 },
      { page: 'nottingham', query: 'painting nottingham', clicks: 1, impressions: 200, position: 12.1 },
      { page: 'nottingham/fencing', query: 'fence panels', clicks: 1, impressions: 60, position: 7 },
    ]);
  });

  it('is not read again for a week already on the record', async () => {
    const google = fakeGoogle({});
    const run = await runSearchConsoleRead(t.db, seeded.first, {
      client: clientOn(google),
      now: MONDAY,
      runOn: '2026-12-14',
    });
    expect(run).toEqual({ outcome: 'done' });
    expect(google.requests).toEqual([]);
  });

  it('is returned by read_growth for this business only', async () => {
    const mine = await withBusiness(t.db, seeded.first, (scope) => readGrowth(scope, MONDAY));
    expect(mine.searchConsole).toMatchObject({ windowStart: '2026-11-13', windowEnd: '2026-12-10' });
    expect(mine.searchConsole!.rows).toHaveLength(4);
    const theirs = await withBusiness(t.db, seeded.second, (scope) => latestSearchConsole(scope));
    // The seed's own invented read is the second business's only one.
    expect(theirs?.rows.map((row) => row.query)).toEqual(['handyman near me']);
  });

  it('keeps a key Google refuses, does not throw, and tells the founder once', async () => {
    const refused = fakeGoogle({ token: 400 });
    const run = await runSearchConsoleRead(t.db, seeded.first, {
      client: clientOn(refused),
      now: new Date('2026-12-20T18:00:00Z'),
      runOn: '2026-12-21',
    });
    expect(run).toEqual({ outcome: 'refused' });
    expect(refused.requests.some((r) => r.url.includes('/searchAnalytics/'))).toBe(false);
    const told = await withBusiness(t.db, seeded.first, (scope) =>
      takeSearchConsoleRefusal(scope, founder(seeded.first), MONDAY),
    );
    expect(told).toEqual({ at: expect.any(String) });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        takeSearchConsoleRefusal(scope, founder(seeded.first), MONDAY),
      ),
    ).toBeNull();
    // Another business was never refused, so its panel has nothing to say.
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        takeSearchConsoleRefusal(scope, founder(seeded.second), MONDAY),
      ),
    ).toBeNull();
    // A refusal on the next week's read follows one already told: it is not told again.
    await runSearchConsoleRead(t.db, seeded.first, {
      client: clientOn(refused),
      now: new Date('2026-12-27T18:00:00Z'),
      runOn: '2026-12-28',
    });
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        takeSearchConsoleRefusal(scope, founder(seeded.first), MONDAY),
      ),
    ).toBeNull();
  });

  it('reads Google refusing the analytics call, or a revoked access, the same way', async () => {
    const google = fakeGoogle({ analytics: 403 });
    const run = await runSearchConsoleRead(t.db, seeded.second, {
      client: clientOn(google),
      now: SUNDAY_EVENING,
      runOn: '2026-12-14',
    });
    expect(run).toEqual({ outcome: 'refused' });
  });

  it('throws on a failure that is not a refusal, so the queue tries again, and keeps nothing', async () => {
    const google = fakeGoogle({ analytics: 503 });
    await expect(
      runSearchConsoleRead(t.db, seeded.first, {
        client: clientOn(google),
        now: new Date('2027-01-03T18:00:00Z'),
        runOn: '2027-01-04',
      }),
    ).rejects.toThrow(/503/);
    expect(
      await t.admin(`select 1 from search_console_reads where business_id = $1 and run_on = '2027-01-04'`, [
        seeded.first.businessId,
      ]),
    ).toEqual([]);
  });
});

describe('the Search Console client', () => {
  it('is off without a key or a property', () => {
    expect(searchConsoleFromEnv({})).toBeNull();
    expect(searchConsoleFromEnv({ SEARCH_CONSOLE_SERVICE_ACCOUNT: account })).toBeNull();
    expect(searchConsoleFromEnv({ SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid' })).toBeNull();
  });

  it('treats a key that is not a service account as refused, and never puts it in the error', async () => {
    const client = searchConsoleFromEnv(
      {
        SEARCH_CONSOLE_SERVICE_ACCOUNT: 'not-json-secret-material',
        SEARCH_CONSOLE_SITE: 'sc-domain:x.invalid',
      },
      fakeGoogle({}).fetchImpl,
    )!;
    const error = await client
      .query({ startDate: '2026-11-13', endDate: '2026-12-10' })
      .catch((e: Error) => e);
    expect(error).toMatchObject({ name: 'SearchConsoleRefusedError' });
    expect(String((error as Error).message)).not.toContain('secret-material');
  });
});
