/**
 * The Offers page's routes (HAO-723, piece 3): the founder and Ben alone add, change and end offers; an
 * offer that has started keeps its dates and gift; overlaps and a closing day before the opening day are
 * refused in the page's words; End now takes the offer off the live read at once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  CHRISTMAS_OFFER,
  systemActor,
  type ApiRouteKey,
  type DeskOffersView,
  type OfferSaveRequest,
} from '@handy-os/contracts';
import { readLiveOffer, readOffers } from '@handy-os/desk';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { setOffers } from '@handy-os/quoting';
import { createApp } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2026-12-08T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    // The business has saved its own list, so the tests below work on the Christmas offer alone.
    await setOffers(scope, { offers: [CHRISTMAS_OFFER] }, systemActor('test'));
    for (const [partyId, subject] of [
      [seeded.first.parties.owner, 'user_owner'],
      [seeded.first.parties.operator, 'user_ben'],
      [seeded.first.parties.admin, 'user_admin'],
      [seeded.first.parties.contractor, 'user_handy'],
    ] as const)
      await linkLogin(scope, { partyId, provider: 'clerk', subject, by: systemActor('test') });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      owner: identity('user_owner'),
      operator: identity('user_ben'),
      admin: identity('user_admin'),
      handyman: identity('user_handy'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (key: ApiRouteKey, as: string, params: Record<string, string> = {}, body?: unknown) => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return createApp({ auth }).request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post ? { body: JSON.stringify(body ?? {}) } : {}),
  });
};

const newYear: OfferSaveRequest = {
  key: null,
  name: 'New Year refresh',
  pageWords: 'Book a job over £150 and get one small job on us.',
  whatsappWords: 'Hi Handy, I’d like the New Year offer',
  startDay: '2026-12-21',
  endDay: '2027-01-10',
  snow: false,
  gift: { ...CHRISTMAS_OFFER.gift, minQuotePence: 15_000 },
};

const view = async (res: Response): Promise<DeskOffersView> => {
  expect(res.status).toBe(200);
  return API_ROUTES.deskOffers.response.parse(await res.json());
};

describe('the Offers page routes', () => {
  it('shows the founder and Ben the calendar, with the Christmas offer live today, and nobody else', async () => {
    for (const person of ['owner', 'operator']) {
      expect(await view(await ask('deskOffers', person))).toMatchObject({
        today: '2026-12-08',
        offers: [
          {
            key: 'christmas-2026',
            status: 'live',
            startDay: '2026-12-01',
            endDay: '2026-12-20',
            lastDay: '2026-12-20',
            termsFixed: true,
          },
        ],
      });
    }
    for (const person of ['admin', 'handyman'])
      expect((await ask('deskOffers', person)).status, person).toBe(403);
    expect((await ask('deskOfferSave', 'admin', {}, newYear)).status).toBe(403);
    expect((await ask('deskOfferEnd', 'handyman', { key: 'christmas-2026' })).status).toBe(403);
  });

  it('adds an offer for later days, opening on its first UK day and closing at the end of its last', async () => {
    const added = await view(await ask('deskOfferSave', 'operator', {}, newYear));
    expect(added.offers.map((o) => [o.key, o.status])).toEqual([
      ['christmas-2026', 'live'],
      ['new-year-refresh-2026-12-21', 'upcoming'],
    ]);
    const { offers } = await withBusiness(t.db, seeded.first, readOffers);
    expect(offers[1]).toMatchObject({
      start: '2026-12-21T00:00:00.000Z',
      end: '2027-01-10T23:59:59.999Z',
      snow: false,
    });
  });

  it('refuses an overlap, a closing day before the opening day and a start in the past, changing nothing', async () => {
    const before = await withBusiness(t.db, seeded.first, readOffers);
    const refused = async (over: Partial<OfferSaveRequest>) => {
      const res = await ask('deskOfferSave', 'owner', {}, { ...newYear, ...over });
      return [res.status, ((await res.json()) as { error: string }).error];
    };
    expect(await refused({ name: 'Boxing week', startDay: '2026-12-19', endDay: '2026-12-24' })).toEqual([
      409,
      'overlap',
    ]);
    expect(await refused({ name: 'Backwards', startDay: '2027-02-10', endDay: '2027-02-01' })).toEqual([
      422,
      'ends_before_start',
    ]);
    expect(await refused({ name: 'Yesterday', startDay: '2026-12-07', endDay: '2026-12-07' })).toEqual([
      422,
      'past_start',
    ]);
    expect(await withBusiness(t.db, seeded.first, readOffers)).toEqual(before);
  });

  it('changes a started offer’s words and snow but never its dates or gift, and an unstarted one wholly', async () => {
    const christmas = {
      key: 'christmas-2026',
      name: 'Christmas offer',
      pageWords: 'Book a job over £100 and get one small job on us, done on the same visit.',
      whatsappWords: CHRISTMAS_OFFER.whatsappWords,
      startDay: '2026-12-01',
      endDay: '2026-12-20',
      snow: false,
      gift: CHRISTMAS_OFFER.gift,
    };
    const changed = await view(await ask('deskOfferSave', 'owner', {}, christmas));
    expect(changed.offers[0]).toMatchObject({ snow: false, status: 'live' });
    for (const over of [
      { endDay: '2026-12-31' },
      { gift: { ...CHRISTMAS_OFFER.gift, minQuotePence: 5_000 } },
    ]) {
      const res = await ask('deskOfferSave', 'owner', {}, { ...christmas, ...over });
      expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'terms_fixed']);
    }
    const moved = await view(
      await ask(
        'deskOfferSave',
        'operator',
        {},
        { ...newYear, key: 'new-year-refresh-2026-12-21', startDay: '2026-12-22' },
      ),
    );
    expect(moved.offers[1]).toMatchObject({ startDay: '2026-12-22', endDay: '2027-01-10' });
    expect((await ask('deskOfferSave', 'owner', {}, { ...newYear, key: 'no-such-offer' })).status).toBe(404);
  });

  it('ends a live offer now: off the live read at once, and only once', async () => {
    expect(await withBusiness(t.db, seeded.first, (s) => readLiveOffer(s, NOW))).not.toBeNull();
    const ended = await view(await ask('deskOfferEnd', 'operator', { key: 'christmas-2026' }));
    expect(ended.offers[0]).toMatchObject({
      status: 'ended_early',
      lastDay: '2026-12-08',
      endDay: '2026-12-20',
      endedAt: NOW.toISOString(),
    });
    expect(await withBusiness(t.db, seeded.first, (s) => readLiveOffer(s, NOW))).toBeNull();
    const again = await ask('deskOfferEnd', 'operator', { key: 'christmas-2026' });
    expect([again.status, ((await again.json()) as { error: string }).error]).toEqual([409, 'finished']);
    const upcoming = await ask('deskOfferEnd', 'operator', { key: 'new-year-refresh-2026-12-21' });
    expect(upcoming.status).toBe(409);
    expect((await ask('deskOfferEnd', 'owner', { key: 'nope' })).status).toBe(404);
  });

  it('refuses a 25th offer as too many, not as an overlap, and keeps the list', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setOffers(
        scope,
        {
          offers: Array.from({ length: 24 }, (_, i) => ({
            ...CHRISTMAS_OFFER,
            key: `offer-${i + 1}`,
            name: `Offer ${i + 1}`,
            start: `2027-${String((i % 12) + 1).padStart(2, '0')}-${i < 12 ? '01' : '15'}T00:00:00.000Z`,
            end: `2027-${String((i % 12) + 1).padStart(2, '0')}-${i < 12 ? '05' : '20'}T23:59:59.999Z`,
          })),
        },
        systemActor('test'),
      ),
    );
    const before = await withBusiness(t.db, seeded.first, readOffers);
    const res = await ask(
      'deskOfferSave',
      'owner',
      {},
      { ...newYear, startDay: '2028-01-01', endDay: '2028-01-03' },
    );
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'too_many']);
    expect(before.offers).toHaveLength(24);
    expect(await withBusiness(t.db, seeded.first, readOffers)).toEqual(before);
  });
});
