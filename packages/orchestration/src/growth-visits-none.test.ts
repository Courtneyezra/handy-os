/**
 * Intent: HAO-2145's growth-posthog-read part, acceptance 2. A business with no PostHog read has no visits in
 * `read_growth`, and a business whose only read was refused has none either, so the week plans as it did
 * before PostHog was read.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { postHogFromEnv, readGrowth, runPostHogRead } from './index';
import { fakePostHog } from './testing';

const MONDAY = new Date('2026-12-14T07:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // The seed carries a read for the demo; this file is about a business that has none.
  await t.admin(`alter table posthog_reads disable trigger all`);
  await t.admin(`delete from posthog_reads`);
}, 180_000);
afterAll(() => t.close());

describe('read_growth without a PostHog read', () => {
  it('gives no visits for a week with no read, and none when the only read was refused', async () => {
    expect((await withBusiness(t.db, seeded.first, (scope) => readGrowth(scope, MONDAY))).visits).toBeNull();
    const env = { POSTHOG_PERSONAL_API_KEY: 'phx_test_key_not_real', POSTHOG_PROJECT_ID: '424242' };
    const client = postHogFromEnv(env, fakePostHog({ status: 403 }).fetchImpl)!;
    await runPostHogRead(t.db, seeded.first, { client, now: MONDAY, runOn: '2026-12-14' });
    expect((await withBusiness(t.db, seeded.first, (scope) => readGrowth(scope, MONDAY))).visits).toBeNull();
  });
});
