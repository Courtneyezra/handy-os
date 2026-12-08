/**
 * The website's read of the live offer (HAO-723 piece 1): public, cached for about a minute, the
 * offer's words and dates and nothing about a person, and one business's offer only. The real route
 * over an embedded Postgres.
 */
import {
  CHRISTMAS_OFFER,
  PUBLIC_OFFER_CACHE_SECONDS,
  publicOfferPath,
  PublicOfferView,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { endOfferNow } from '@handy-os/quoting';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const ORIGIN = 'https://api.handy-os.example.invalid';
let clock = new Date('2026-12-10T10:00:00Z');
let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const read = (businessId: string) =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
  }).request(`${ORIGIN}${publicOfferPath(businessId)}`);

describe('the public offer read', () => {
  it('answers the live offer to anyone, with no sign-in, cached for a minute, and no personal data', async () => {
    const response = await read(seeded.first.businessId);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(`public, max-age=${PUBLIC_OFFER_CACHE_SECONDS}`);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    const view = PublicOfferView.parse(await response.json());
    expect(view.offer).toMatchObject({
      key: 'christmas-2026',
      name: 'Christmas offer',
      end: CHRISTMAS_OFFER.end,
      snow: true,
      minQuotePence: 10_000,
    });
  });

  it('answers none once the close has passed, and as soon as the offer is ended', async () => {
    clock = new Date('2026-12-12T10:00:00Z');
    await withBusiness(t.db, seeded.second, (scope) =>
      endOfferNow(scope, 'christmas-2026', systemActor('test'), clock),
    );
    expect(await (await read(seeded.second.businessId)).json()).toEqual({ offer: null });
    // The other business's offer is untouched.
    expect(((await (await read(seeded.first.businessId)).json()) as PublicOfferView).offer?.key).toBe(
      'christmas-2026',
    );
    clock = new Date('2026-12-21T10:00:00Z');
    expect(await (await read(seeded.first.businessId)).json()).toEqual({ offer: null });
  });

  it('is not found for a business that does not exist or an address that is not one', async () => {
    expect((await read(randomUUID())).status).toBe(404);
    expect((await read('not-a-business')).status).toBe(404);
  });
});
