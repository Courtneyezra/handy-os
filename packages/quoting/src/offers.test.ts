/**
 * The Offers setting (HAO-723 piece 1): which offer is live comes from the clock on every read with
 * no write, the setter keeps history and refuses overlap, and a job is tagged once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHRISTMAS_OFFER, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import {
  endOfferNow,
  loadLiveOffer,
  loadOffers,
  OffersSettingError,
  offerKeyOfJob,
  setOffers,
  tagJobWithOffer,
} from './offers';

const BY = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const first = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);
const second = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.second, work);
const at = (iso: string) => new Date(iso);

describe('a business that has set no offers', () => {
  it('holds the Christmas offer, live from 1 to 20 December and by the clock alone', async () => {
    const live = (iso: string) => second(async (scope) => (await loadLiveOffer(scope, at(iso)))?.key ?? null);
    expect(await live('2026-11-30T12:00:00Z')).toBeNull();
    expect(await live('2026-12-10T12:00:00Z')).toBe('christmas-2026');
    expect(await live('2026-12-21T00:00:00Z')).toBeNull();
    // Nothing was written to make it switch on or off.
    const rows = await t.admin(`select 1 from settings where key = 'marketing.offers'`);
    expect(rows).toEqual([]);
  });
});

describe('setting offers', () => {
  const spring = {
    ...CHRISTMAS_OFFER,
    key: 'spring-2027',
    name: 'Spring offer',
    snow: false,
    start: '2027-03-01T00:00:00.000Z',
    end: '2027-03-31T23:59:59.999Z',
  };

  it('writes through the one writer and keeps its history', async () => {
    const value = { offers: [CHRISTMAS_OFFER, spring] };
    expect(await first((scope) => setOffers(scope, value, BY, 'add spring'))).toEqual({ changed: true });
    const versions = await t.admin(
      `select v.version from setting_versions v join settings s on s.id = v.setting_id where s.key = 'marketing.offers' and s.business_id = $1`,
      [seeded.first.businessId],
    );
    expect(versions).toHaveLength(1);
    expect((await first((scope) => loadOffers(scope))).offers.map((o) => o.key)).toEqual([
      'christmas-2026',
      'spring-2027',
    ]);
  });

  it('refuses an overlap with the reason in plain words and keeps what was set', async () => {
    const clash = {
      ...spring,
      key: 'early-spring',
      name: 'Early spring offer',
      start: '2026-12-15T00:00:00.000Z',
    };
    await expect(
      first((scope) => setOffers(scope, { offers: [CHRISTMAS_OFFER, clash] }, BY)),
    ).rejects.toThrow(/Christmas offer and Early spring offer overlap: only one offer can be on at a time/);
    expect((await first((scope) => loadOffers(scope))).offers).toHaveLength(2);
  });

  it('ends an offer now: not live at once, the advertised close kept, refused once ended', async () => {
    const now = at('2026-12-12T10:00:00Z');
    expect(await first((scope) => endOfferNow(scope, 'christmas-2026', BY, now))).toEqual({ changed: true });
    expect(
      await first(async (scope) => (await loadLiveOffer(scope, at('2026-12-12T10:00:01Z')))?.key ?? null),
    ).toBeNull();
    const kept = (await first((scope) => loadOffers(scope))).offers.find((o) => o.key === 'christmas-2026')!;
    expect(kept.end).toBe(CHRISTMAS_OFFER.end);
    expect(kept.endedAt).toBe(now.toISOString());
    await expect(first((scope) => endOfferNow(scope, 'no-such-offer', BY, now))).rejects.toBeInstanceOf(
      OffersSettingError,
    );
  });
});

describe('the job tag', () => {
  const tag = (offerKey: string, whileLive: boolean, iso = '2026-12-10T10:00:00Z') =>
    second((scope) =>
      tagJobWithOffer(scope, {
        jobId: seeded.second.jobId,
        offerKey,
        source: 'form',
        by: BY,
        at: at(iso),
        whileLive,
      }),
    );

  it('is set once, with one event, and a replay or another offer changes nothing', async () => {
    expect((await tag('christmas-2026', true)).tagged).toBe(true);
    expect((await tag('christmas-2026', true)).tagged).toBe(false);
    expect(await second((scope) => offerKeyOfJob(scope, seeded.second.jobId))).toBe('christmas-2026');
    const events = await second((scope) =>
      scope.tx
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.type, 'job.offer_tagged'),
            eq(schema.events.subjectId, seeded.second.jobId),
          ),
        ),
    );
    expect(events).toHaveLength(1);
  });

  it('refuses a key no offer holds, and, when asked to, an offer outside its dates', async () => {
    expect((await tag('no-such-offer', false)).tagged).toBe(false);
    const other = seeded.first.jobId;
    const result = await first((scope) =>
      tagJobWithOffer(scope, {
        jobId: other,
        offerKey: 'spring-2027',
        source: 'lead',
        by: BY,
        at: at('2026-12-10T10:00:00Z'),
        whileLive: true,
      }),
    );
    expect(result.tagged).toBe(false);
    expect(await first((scope) => offerKeyOfJob(scope, other))).toBeNull();
  });
});
