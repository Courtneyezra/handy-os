/**
 * Website page tests (HAO-1294, part website-page-tests): the founder starts, stops and locks a test
 * through the one settings writer, and the public read the web service uses says which tests run, for
 * one business only. The real route over an embedded Postgres, with the two seeded test businesses.
 */
import {
  PUBLIC_WEBSITE_TESTS_CACHE_SECONDS,
  publicWebsiteTestsPath,
  PublicWebsiteTestsView,
  systemActor,
  type WebsiteTestEntry,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { previewSettingEdit, saveSettingEdit, SettingEditRefused } from './founder-setting-edits';
import { founderSetting } from './views/founder-settings';

const ORIGIN = 'https://api.handy-os.example.invalid';
const BY = systemActor('test');
const OFF: WebsiteTestEntry = { state: 'off', share: 50, lockedTo: 'standard' };

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const read = (businessId: string) =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => new Date('2026-12-10T10:00:00Z'),
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
  }).request(`${ORIGIN}${publicWebsiteTestsPath(businessId)}`);

const change = (business: typeof seeded.first, edit: Record<'home' | 'city' | 'service', WebsiteTestEntry>) =>
  withBusiness(t.db, business, async (scope) => {
    const preview = await previewSettingEdit(scope, 'website_page_tests', edit);
    await saveSettingEdit(scope, 'website_page_tests', { edit, previewKey: preview.previewKey, by: BY });
    return preview;
  });

describe('the founder starts, stops and locks a website page test', () => {
  it('shows no test running until the founder starts one, with nothing cached past a minute', async () => {
    const response = await read(seeded.first.businessId);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      `public, max-age=${PUBLIC_WEBSITE_TESTS_CACHE_SECONDS}`,
    );
    expect(PublicWebsiteTestsView.parse(await response.json())).toEqual({ tests: {} });
  });

  it('starts the home test at a share, previewing it first, and the public read says so', async () => {
    const preview = await change(seeded.first, {
      home: { state: 'running', share: 30, lockedTo: 'standard' },
      city: OFF,
      service: OFF,
    });
    expect(preview.changes).toEqual([
      {
        label: 'Home page: price-first opening against the standard',
        before: 'off',
        after: 'running, 30% see the price-first page',
      },
    ]);
    expect(preview.notes.join(' ')).toContain('No price changes');
    expect(await (await read(seeded.first.businessId)).json()).toEqual({
      tests: { home: { state: 'running', share: 30, lockedTo: 'standard' } },
    });
  });

  it('keeps the other business apart: its read still shows nothing', async () => {
    expect(await (await read(seeded.second.businessId)).json()).toEqual({ tests: {} });
    await change(seeded.second, {
      home: OFF,
      city: { state: 'running', share: 50, lockedTo: 'standard' },
      service: OFF,
    });
    expect(await (await read(seeded.first.businessId)).json()).toEqual({
      tests: { home: { state: 'running', share: 30, lockedTo: 'standard' } },
    });
    expect(await (await read(seeded.second.businessId)).json()).toEqual({
      tests: { city: { state: 'running', share: 50, lockedTo: 'standard' } },
    });
  });

  it('locks a test to the winner, then stops it, and every change is in the setting’s history', async () => {
    await change(seeded.first, {
      home: { state: 'locked', share: 30, lockedTo: 'price-first' },
      city: OFF,
      service: OFF,
    });
    expect(await (await read(seeded.first.businessId)).json()).toEqual({
      tests: { home: { state: 'locked', share: 30, lockedTo: 'price-first' } },
    });
    await change(seeded.first, { home: OFF, city: OFF, service: OFF });
    expect(await (await read(seeded.first.businessId)).json()).toEqual({ tests: {} });
    const history = await t.admin<{ version: number }>(
      `select version from setting_versions where key = 'quoting.website_tests' and business_id = $1 order by version`,
      [seeded.first.businessId],
    );
    expect(history).toHaveLength(3);
  });

  it('refuses a lock to the standard page and a share past a hundred', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await expect(
        previewSettingEdit(scope, 'website_page_tests', {
          home: { state: 'locked', share: 50, lockedTo: 'standard' },
          city: OFF,
          service: OFF,
        }),
      ).rejects.toBeInstanceOf(SettingEditRefused);
      await expect(
        previewSettingEdit(scope, 'website_page_tests', {
          home: { state: 'running', share: 101, lockedTo: 'standard' },
          city: OFF,
          service: OFF,
        }),
      ).rejects.toBeInstanceOf(SettingEditRefused);
    });
  });

  it('shows on the founder’s settings page what runs, and the value the editor starts from', async () => {
    const viewer = { actor: 'system:test', mayCosign: () => false, may: () => false };
    const setting = await withBusiness(t.db, seeded.second, (scope) =>
      founderSetting(scope, 'website_page_tests', viewer),
    );
    expect(setting).toMatchObject({
      label: 'Website page tests',
      summary: 'Live: City pages: price-first opening against the standard',
      edit: { home: OFF, city: { state: 'running', share: 50, lockedTo: 'standard' }, service: OFF },
    });
    expect(setting?.facts).toContainEqual({
      label: 'City pages: price-first opening against the standard',
      value: 'running, 50% see the price-first page',
    });
  });

  it('answers not found for a business that does not exist or an address that is not an id', async () => {
    expect((await read(randomUUID())).status).toBe(404);
    expect((await read('not-an-id')).status).toBe(404);
  });
});
