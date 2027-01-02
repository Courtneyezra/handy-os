/**
 * Intent: HAO-2145's growth-posthog-read part, run as the production worker composes it. With the key set
 * the queue's `growth.posthog` reads PostHog once and keeps the figures for that business alone; staging reads
 * nothing, key or no key; with no key nothing is read; a refused key or a failing PostHog never stops the
 * Search Console read beside it. PostHog is a recorded answer behind a fake `fetch`: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProductionConfig } from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { fakeGoogle, fakePostHog, testServiceAccount } from '@handy-os/orchestration/testing';
import { workerComposition } from './production';

let t: TestDatabase;
let seeded: SeededBusinesses;
const NOW = new Date('2026-12-13T18:00:00Z');
const env = {
  POSTHOG_PERSONAL_API_KEY: 'phx_test_key_not_real',
  POSTHOG_PROJECT_ID: '424242',
  POSTHOG_APP_HOST: 'https://eu.posthog.com',
};
const bothEnv = {
  ...env,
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
) => parts.handlers['growth.posthog']!({ businessId: business.businessId, payload: { runOn } } as never, NOW);
const reads = (business: SeededBusinesses['first']) =>
  t.admin<{ run_on: string; state: string }>(
    `select run_on::text, state from posthog_reads where business_id = $1 and run_on >= '2026-12-01' order by run_on`,
    [business.businessId],
  );

describe('the PostHog read on the worker', () => {
  it('reads PostHog for the business that was asked and for no other', async () => {
    const posthog = fakePostHog({});
    const parts = workerComposition(t.db, config(seeded.first.businessId, false), posthog.fetchImpl, env);
    expect(await run(parts, seeded.first, '2026-12-14')).toEqual({ outcome: 'read', rows: 5 });
    expect(await reads(seeded.first)).toEqual([{ run_on: '2026-12-14', state: 'read' }]);
    expect(await reads(seeded.second)).toEqual([]);
    expect(posthog.requests).toHaveLength(1);
  });

  it('reads nothing for a queue job of another business than the one the key belongs to', async () => {
    const posthog = fakePostHog({});
    const parts = workerComposition(t.db, config(seeded.first.businessId, false), posthog.fetchImpl, env);
    expect(await run(parts, seeded.second, '2026-12-14')).toEqual({ outcome: 'skipped' });
    expect(posthog.requests).toEqual([]);
    expect(await reads(seeded.second)).toEqual([]);
  });

  it('reads nothing on staging, with the key set', async () => {
    const posthog = fakePostHog({});
    const parts = workerComposition(t.db, config(seeded.second.businessId, true), posthog.fetchImpl, env);
    expect(await run(parts, seeded.second, '2026-12-14')).toEqual({ outcome: 'skipped' });
    expect(posthog.requests).toEqual([]);
    expect(await reads(seeded.second)).toEqual([]);
  });

  it('reads nothing with no key', async () => {
    const posthog = fakePostHog({});
    const parts = workerComposition(t.db, config(seeded.second.businessId, false), posthog.fetchImpl, {});
    expect(await run(parts, seeded.second, '2026-12-14')).toEqual({ outcome: 'skipped' });
    expect(posthog.requests).toEqual([]);
  });

  it('keeps a refused key without throwing, and the Search Console read still runs', async () => {
    const posthog = fakePostHog({ status: 403 });
    const google = fakeGoogle({});
    // One fetch plays both services, as the worker has one.
    const fetchImpl: typeof fetch = (input, init) =>
      String(input).includes('posthog') ? posthog.fetchImpl(input, init) : google.fetchImpl(input, init);
    const parts = workerComposition(t.db, config(seeded.second.businessId, false), fetchImpl, bothEnv);
    expect(await run(parts, seeded.second, '2026-12-21')).toEqual({ outcome: 'refused' });
    const searched = await parts.handlers['growth.search_console']!(
      { businessId: seeded.second.businessId, payload: { runOn: '2026-12-21' } } as never,
      NOW,
    );
    expect(searched).toEqual({ outcome: 'read', rows: 4 });
  });

  it('throws when PostHog fails, so the queue retries, and the Search Console read still runs', async () => {
    const posthog = fakePostHog({ status: 503 });
    const google = fakeGoogle({});
    const fetchImpl: typeof fetch = (input, init) =>
      String(input).includes('posthog') ? posthog.fetchImpl(input, init) : google.fetchImpl(input, init);
    const parts = workerComposition(t.db, config(seeded.first.businessId, false), fetchImpl, bothEnv);
    await expect(run(parts, seeded.first, '2026-12-28')).rejects.toThrow(/503/);
    expect(
      await parts.handlers['growth.search_console']!(
        { businessId: seeded.first.businessId, payload: { runOn: '2026-12-28' } } as never,
        NOW,
      ),
    ).toEqual({ outcome: 'read', rows: 4 });
    // The week's growth run is its own queue job: a PostHog failure before it leaves it to run and report.
    expect(
      await parts.handlers['growth.weekly']!(
        { businessId: seeded.first.businessId, payload: { runOn: '2026-12-28' } } as never,
        NOW,
      ),
    ).toMatchObject({ outcome: 'nothing', status: 'off', drafted: [] });
  });
});
