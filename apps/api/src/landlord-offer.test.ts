/**
 * The landlord offer's public form (HAO-568 piece 1): it makes a landlord from a name and a mobile and
 * texts their own link; a number that is a landlord already never makes a second person; a bot's post
 * keeps nothing; "call me first" texts nothing; and the count of founding homes left is the plans' own.
 * The real routes over an embedded Postgres with fake providers; everyone here is invented, on Ofcom's
 * drama numbers.
 */
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { FOUNDING_OFFER, landlordOfferPath, systemActor, type LandlordOfferView } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { addHome, addLandlord, createStubAuthProvider } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { count, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const ORIGIN = 'https://api.handy-os.example.invalid';
const APP_ORIGIN = 'https://app.handy-os.example.invalid';
let clock = new Date('2026-12-07T10:00:00Z');

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let providers: FakeProviders;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
});
afterAll(() => t.close());

const app = () =>
  createApp({
    photos: memoryObjectStore(),
    providers,
    delivery: { providers, publicSiteOrigin: APP_ORIGIN },
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
  });

const business = () => seeded.first.businessId;
const post = (body: unknown, businessId = business()) =>
  app().request(`${ORIGIN}${landlordOfferPath(businessId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const form = (over: Record<string, unknown> = {}) => ({
  submissionId: randomUUID(),
  name: 'Pat Example',
  mobile: '07700 900301',
  kind: 'landlord',
  homes: 3,
  callFirst: false,
  elapsedMs: 9000,
  ...over,
});

const landlords = () =>
  withBusiness(
    t.db,
    seeded.first,
    async (scope) =>
      (
        await scope.tx
          .select({ n: count() })
          .from(schema.landlords)
          .where(eq(schema.landlords.businessId, scope.businessId))
      )[0]!.n,
  );
const texts = (to: string) => providers.messaging.sent.filter((message) => message.to === to);

describe('the landlord offer form', () => {
  it('makes the landlord, texts their own link and leaves a note for Ben', async () => {
    const before = await landlords();
    const answered = await post(form());

    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({ ok: true, callFirst: false });
    expect(await landlords()).toBe(before + 1);
    const sent = texts('+447700900301');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain(`${APP_ORIGIN}`);
    const notes = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx.select({ body: schema.landlordNotes.body }).from(schema.landlordNotes),
    );
    expect(notes.some((note) => note.body.includes('Joined from the offer page'))).toBe(true);
  });

  it('never makes a second person of a known number, in any spelling, and does not text it again within the hour', async () => {
    const before = await landlords();
    const again = await post(form({ mobile: '+44 7700 900301', name: 'Patricia Example' }));

    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, callFirst: false });
    expect(await landlords()).toBe(before);
    expect(texts('+447700900301')).toHaveLength(1);

    clock = new Date(clock.getTime() + 2 * 60 * 60_000);
    await post(form({ mobile: '07700900301' }));
    expect(await landlords()).toBe(before);
    expect(texts('+447700900301')).toHaveLength(2);
  });

  it('keeps nothing from a post with the hidden field filled, or one sent too fast', async () => {
    const before = await landlords();
    const trapped = await post(form({ mobile: '07700 900302', honeypot: 'http://spam.invalid' }));
    const fast = await post(form({ mobile: '07700 900303', elapsedMs: 200 }));
    const unmeasured = await post(form({ mobile: '07700 900304', elapsedMs: undefined }));

    for (const response of [trapped, fast, unmeasured]) expect(response.status).toBe(200);
    expect(await landlords()).toBe(before);
    expect(texts('+447700900302')).toHaveLength(0);
  });

  it('with call me first makes the landlord and texts nothing', async () => {
    const before = await landlords();
    const answered = await post(form({ mobile: '07700 900305', callFirst: true }));

    expect(await answered.json()).toEqual({ ok: true, callFirst: true });
    expect(await landlords()).toBe(before + 1);
    expect(texts('+447700900305')).toHaveLength(0);
  });

  it('refuses what is not a phone number, and a business that does not exist', async () => {
    const bad = await post(form({ mobile: 'not a number' }));
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ error: 'phone_invalid' });
    expect((await post(form(), randomUUID())).status).toBe(404);
    expect((await post({ name: 'x' })).status).toBe(400);
  });
});

describe('the count of founding homes', () => {
  it('starts with every founding home left', async () => {
    const view = (await (
      await app().request(`${ORIGIN}${landlordOfferPath(business())}`)
    ).json()) as LandlordOfferView;

    expect(view).toEqual({
      foundingTotal: FOUNDING_OFFER.homes,
      foundingTaken: 0,
      foundingLeft: FOUNDING_OFFER.homes,
    });
  });

  it('drops by the homes of a landlord who joined with a free first month', async () => {
    const context = { businessId: business() };
    const { landlordId, propertyIds } = await withBusiness(t.db, context, async (scope) => {
      const writing = { by: systemActor('test'), createdFrom: 'staff' as const };
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Sam Example',
        phone: '+447700900321',
        kind: 'landlord',
      });
      const homes = [];
      for (const address of ['1 Test Road, Beeston, NG9 2AB', '2 Test Road, Beeston, NG9 2AB'])
        homes.push(
          (await addHome(scope, { ...writing, landlordId: landlord.landlordId, address, tenants: [] }))
            .propertyId,
        );
      return { landlordId: landlord.landlordId, propertyIds: homes };
    });
    await joinedPlan(t.db, context, {
      landlordId,
      propertyIds,
      at: clock,
      foundingHomes: FOUNDING_OFFER.homes,
    });

    const view = (await (
      await app().request(`${ORIGIN}${landlordOfferPath(business())}`)
    ).json()) as LandlordOfferView;

    expect(view).toEqual({
      foundingTotal: FOUNDING_OFFER.homes,
      foundingTaken: 2,
      foundingLeft: FOUNDING_OFFER.homes - 2,
    });
  });
});
