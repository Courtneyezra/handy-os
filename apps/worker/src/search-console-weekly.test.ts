/**
 * Intent: HAO-1300's growth-search-console part, run as the production worker composes it. With the key set
 * the queue's `growth.search_console` reads Google once and keeps the figures for that business alone;
 * staging reads nothing, key or no key; with no key nothing is read. Google is a recorded answer behind a fake
 * `fetch`: no live call is made.
 *
 * Also HAO-2124's maps-rank-check part: the queue's `growth.maps_rank` asks DataForSEO the same way, reads nothing
 * on staging or with no key, and neither a DataForSEO failure nor its being off touches the Search Console read.
 *
 * Also HAO-2130's treg-caller part: treg's caller is built by the worker alone, never on staging and never
 * without the token; a treg failure reaches the queue as an error, tried once more with the same key, and
 * past that the week goes on with the latest good Maps read still the one growth.weekly sees.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProductionConfig } from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  fakeDataForSeo,
  fakeGoogle,
  fakeWebsite,
  TEST_MAPS_CENTRE,
  TEST_PLACE_ID,
  testServiceAccount,
} from '@handy-os/orchestration/testing';
import { enqueueJob, withBusiness } from '@handy-os/db';
import { latestMapsRank, mapsRankFromEnv, tregFromEnv } from '@handy-os/orchestration';
import { workerComposition } from './production';
import { runDueQueue } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
const NOW = new Date('2026-12-13T18:00:00Z');
const env = {
  SEARCH_CONSOLE_SERVICE_ACCOUNT: testServiceAccount(),
  SEARCH_CONSOLE_SITE: 'sc-domain:handy.example.invalid',
};

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

const config = (businessId: string, staging: boolean): ProductionConfig =>
  ({
    databaseUrl: 'postgres://unused.invalid/handy',
    hostMarker: 'test',
    businessId,
    businessSlug: 'test',
    businessTradingName: 'Test Handy',
    siteAddress: 'https://handy.example.invalid',
    publicBaseUrl: 'https://api.handy.example.invalid',
    webBaseUrl: 'https://handy.example.invalid',
    clerkJwtKey: 'unused',
    clerkAuthorizedParties: [],
    clerkWebhookSigningSecret: 'unused',
    clerkPublishableKey: 'unused',
    stripeSecretKey: 'unused',
    stripeWebhookSecret: 'unused',
    stripePublishableKey: null,
    twilioAccountSid: 'ACtest',
    twilioAuthToken: 'test-token',
    twilioFromNumber: '+441632960000',
    resendApiKey: 'test-key',
    resendWebhookSecret: 'unused',
    resendFromEmail: 'desk@handy.example.invalid',
    deepgramApiKey: 'unused',
    openRouterApiKey: 'unused',
    objectStorage: {
      endpoint: 'https://store.example.invalid',
      bucket: 'unused',
      region: 'unused',
      accessKeyId: 'unused',
      secretAccessKey: 'unused',
    },
    port: 0,
    workerPort: 0,
    ...(staging
      ? { staging: true, stagingAllowlist: { phones: ['+447700900962'], emails: ['demo@example.invalid'] } }
      : {}),
  }) as ProductionConfig;

const run = (
  parts: ReturnType<typeof workerComposition>,
  business: SeededBusinesses['first'],
  runOn: string,
) =>
  parts.handlers['growth.search_console']!(
    { businessId: business.businessId, payload: { runOn } } as never,
    NOW,
  );
const indexing = (
  parts: ReturnType<typeof workerComposition>,
  business: SeededBusinesses['first'],
  runOn: string,
) =>
  parts.handlers['growth.page_indexing']!(
    { businessId: business.businessId, payload: { runOn } } as never,
    NOW,
  );
const reads = (business: SeededBusinesses['first']) =>
  t.admin<{ run_on: string; state: string }>(
    `select run_on::text, state from search_console_reads where business_id = $1 and run_on >= '2026-12-01' order by run_on`,
    [business.businessId],
  );

describe('the Search Console read on the worker', () => {
  it('reads Google for the business that was asked and for no other', async () => {
    const google = fakeGoogle({});
    const parts = workerComposition(t.db, config(seeded.first.businessId, false), google.fetchImpl, env);
    expect(await run(parts, seeded.first, '2026-12-14')).toEqual({ outcome: 'read', rows: 4 });
    expect(await reads(seeded.first)).toEqual([{ run_on: '2026-12-14', state: 'read' }]);
    expect(await reads(seeded.second)).toEqual([]);
  });

  it('inspects the public website’s sitemap pages, not the app’s address, beside the read, for the business asked and for no other', async () => {
    const google = fakeGoogle({});
    const website = fakeWebsite('https://site.example.invalid', { '/': {}, '/nottingham/fencing': {} });
    const both: typeof fetch = (input, init) =>
      String(input).startsWith('https://site.example.invalid')
        ? website.fetchImpl(input, init)
        : google.fetchImpl(input, init);
    const parts = workerComposition(t.db, config(seeded.first.businessId, false), both, {
      ...env,
      WEBSITE_ADDRESS: 'site.example.invalid',
    });
    expect(await run(parts, seeded.first, '2026-12-21')).toEqual({ outcome: 'read', rows: 4 });
    // The check is its own job: the read asks Google nothing about pages.
    expect(google.requests.some((r) => r.url.includes('urlInspection'))).toBe(false);
    expect(await indexing(parts, seeded.first, '2026-12-21')).toEqual({ outcome: 'kept' });
    const pages = (business: SeededBusinesses['first']) =>
      t.admin<{ host: string; path: string }>(
        `select host, path from page_indexing_reads where business_id = $1 and run_on >= '2026-12-01' order by path, host`,
        [business.businessId],
      );
    expect(await pages(seeded.first)).toEqual([
      { host: 'site', path: '/' },
      { host: 'www', path: '/' },
      { host: 'site', path: '/nottingham/fencing' },
      { host: 'www', path: '/nottingham/fencing' },
    ]);
    expect(website.requests.every((url) => url.startsWith('https://site.example.invalid/'))).toBe(true);
    expect(await pages(seeded.second)).toEqual([]);
  });

  it('checks no pages when the website’s own address is not set or is not a bare host, and still reads the figures', async () => {
    for (const [day, address] of [
      ['2026-12-28', undefined],
      ['2027-01-04', 'https://site.example.invalid/path'],
    ] as const) {
      const google = fakeGoogle({});
      const parts = workerComposition(t.db, config(seeded.first.businessId, false), google.fetchImpl, {
        ...env,
        ...(address ? { WEBSITE_ADDRESS: address } : {}),
      });
      expect(await run(parts, seeded.first, day)).toEqual({ outcome: 'read', rows: 4 });
      expect(await indexing(parts, seeded.first, day)).toEqual({ outcome: 'skipped' });
      expect(google.requests.some((r) => r.url.includes('urlInspection'))).toBe(false);
    }
    expect(
      await t.admin(`select 1 from page_indexing_reads where business_id = $1 and run_on >= '2026-12-28'`, [
        seeded.first.businessId,
      ]),
    ).toEqual([]);
  });

  it('reads nothing on staging, with the key set', async () => {
    const google = fakeGoogle({});
    const parts = workerComposition(t.db, config(seeded.second.businessId, true), google.fetchImpl, env);
    expect(await run(parts, seeded.second, '2026-12-14')).toEqual({ outcome: 'skipped' });
    expect(google.requests).toEqual([]);
    expect(await reads(seeded.second)).toEqual([]);
    expect(
      await t.admin(`select 1 from page_indexing_reads where business_id = $1 and run_on >= '2026-12-01'`, [
        seeded.second.businessId,
      ]),
    ).toEqual([]);
  });

  it('reads nothing with no key', async () => {
    const google = fakeGoogle({});
    const parts = workerComposition(t.db, config(seeded.second.businessId, false), google.fetchImpl, {});
    expect(await run(parts, seeded.second, '2026-12-14')).toEqual({ outcome: 'skipped' });
    expect(google.requests).toEqual([]);
  });
});

const mapsEnv = {
  TREG_KEY: 'test-treg-key',
  MAPS_RANK_PLACE_ID: TEST_PLACE_ID,
  MAPS_RANK_CENTRE: TEST_MAPS_CENTRE,
};
const mapsRun = (parts: ReturnType<typeof workerComposition>, business: SeededBusinesses['first']) =>
  parts.handlers['growth.maps_rank']!(
    { businessId: business.businessId, payload: { runOn: '2027-01-04' } } as never,
    NOW,
  );
const mapsRows = (business: SeededBusinesses['first']) =>
  t.admin<{ state: string }>(
    `select state from maps_rank_runs where business_id = $1 and run_on >= '2027-01-01'`,
    [business.businessId],
  );

describe('the Google Maps rank check on the worker', () => {
  it('asks DataForSEO for the business that was asked and for no other', async () => {
    const dataForSeo = fakeDataForSeo({ lists: () => ['a', TEST_PLACE_ID] });
    const parts = workerComposition(
      t.db,
      config(seeded.first.businessId, false),
      dataForSeo.fetchImpl,
      mapsEnv,
    );
    expect(await mapsRun(parts, seeded.first)).toEqual({ outcome: 'read', points: 150 });
    expect(await mapsRows(seeded.first)).toEqual([{ state: 'read' }]);
    expect(await mapsRows(seeded.second)).toEqual([]);
  });

  it('asks nothing on staging, with the key set', async () => {
    const dataForSeo = fakeDataForSeo({ lists: () => [] });
    const parts = workerComposition(
      t.db,
      config(seeded.second.businessId, true),
      dataForSeo.fetchImpl,
      mapsEnv,
    );
    expect(await mapsRun(parts, seeded.second)).toEqual({ outcome: 'skipped' });
    expect(dataForSeo.requests).toEqual([]);
  });

  it('asks nothing with no key', async () => {
    const dataForSeo = fakeDataForSeo({ lists: () => [] });
    const parts = workerComposition(t.db, config(seeded.second.businessId, false), dataForSeo.fetchImpl, {});
    expect(await mapsRun(parts, seeded.second)).toEqual({ outcome: 'skipped' });
    expect(dataForSeo.requests).toEqual([]);
  });

  it('asks nothing on staging when the treg token is set, and nothing with no token', async () => {
    const dataForSeo = fakeDataForSeo({ lists: () => [] });
    for (const [staging, tokenEnv] of [
      [true, mapsEnv],
      [false, { ...mapsEnv, TREG_KEY: undefined }],
    ] as const) {
      const parts = workerComposition(
        t.db,
        config(seeded.second.businessId, staging),
        dataForSeo.fetchImpl,
        tokenEnv,
      );
      expect(await mapsRun(parts, seeded.second)).toEqual({ outcome: 'skipped' });
    }
    expect(dataForSeo.requests).toEqual([]);
  });

  it('keeps the Search Console read running when DataForSEO answers no search', async () => {
    const google = fakeGoogle({});
    const failing = fakeDataForSeo({ lists: () => 'fail' });
    const fetchImpl: typeof fetch = (input, init) =>
      String(input).startsWith('https://treg.to/call/dataforseo')
        ? failing.fetchImpl(input, init)
        : google.fetchImpl(input, init);
    const parts = workerComposition(t.db, config(seeded.second.businessId, false), fetchImpl, {
      ...env,
      ...mapsEnv,
    });
    expect(await mapsRun(parts, seeded.second)).toEqual({ outcome: 'unavailable' });
    expect(await mapsRows(seeded.second)).toEqual([]);
    expect(await run(parts, seeded.second, '2026-12-14')).toEqual({ outcome: 'read', rows: 4 });
  });

  it('tries a failed week once more with the same key, and then lets the week go on with the last good read', async () => {
    const down = fakeDataForSeo({ lists: () => [], post: 503 });
    const mapsRank = mapsRankFromEnv(mapsEnv, tregFromEnv(mapsEnv, down.fetchImpl), {
      sleep: async () => {},
      pollMs: 0,
    });
    let clock = new Date('2027-05-10T06:00:00Z');
    await withBusiness(t.db, seeded.first, (scope) =>
      enqueueJob(
        scope,
        {
          type: 'growth.maps_rank',
          payload: { runOn: '2027-05-10' },
          dedupeKey: 'test:maps:2027-05-10',
          runAt: clock,
        },
        clock,
      ),
    );
    const job = async () =>
      (
        await t.admin<{ status: string; attempts: number }>(
          `select status, attempts from queue.jobs where business_id = $1 and dedupe_key = 'test:maps:2027-05-10'`,
          [seeded.first.businessId],
        )
      )[0]!;
    const goodBefore = await withBusiness(t.db, seeded.first, (scope) => latestMapsRank(scope));
    await runDueQueue(t.db, { clock: () => clock, mapsRank });
    expect(await job()).toMatchObject({ status: 'pending', attempts: 1 });
    clock = new Date(clock.getTime() + 86_400_000);
    await runDueQueue(t.db, { clock: () => clock, mapsRank });
    expect(await job()).toMatchObject({ status: 'dead', attempts: 2 });
    expect(down.requests.map((r) => r.idempotencyKey)).toEqual([
      'growth.maps_rank:2027-05-10:task_post:0',
      'growth.maps_rank:2027-05-10:task_post:0',
    ]);
    expect(await withBusiness(t.db, seeded.first, (scope) => latestMapsRank(scope))).toEqual(goodBefore);
    expect(goodBefore).not.toBeNull();
  });
});
