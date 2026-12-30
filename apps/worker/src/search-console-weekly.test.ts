/**
 * Intent: HAO-1300's growth-search-console part, run as the production worker composes it. With the key set
 * the queue's `growth.search_console` reads Google once and keeps the figures for that business alone;
 * staging reads nothing, key or no key; with no key nothing is read. Google is a recorded answer behind a fake
 * `fetch`: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProductionConfig } from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { fakeGoogle, testServiceAccount } from '@handy-os/orchestration/testing';
import { workerComposition } from './production';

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

  it('reads nothing on staging, with the key set', async () => {
    const google = fakeGoogle({});
    const parts = workerComposition(t.db, config(seeded.second.businessId, true), google.fetchImpl, env);
    expect(await run(parts, seeded.second, '2026-12-14')).toEqual({ outcome: 'skipped' });
    expect(google.requests).toEqual([]);
    expect(await reads(seeded.second)).toEqual([]);
  });

  it('reads nothing with no key', async () => {
    const google = fakeGoogle({});
    const parts = workerComposition(t.db, config(seeded.second.businessId, false), google.fetchImpl, {});
    expect(await run(parts, seeded.second, '2026-12-14')).toEqual({ outcome: 'skipped' });
    expect(google.requests).toEqual([]);
  });
});
