/**
 * Intent: HAO-2130's ad-scan-brief part, acceptance 1 and 5. Once a month `growth.ad_scan` asks, through the
 * one treg caller, Meta's Ad Library (free) for UK ads matching handyman and property-maintenance words and
 * Google's Ads Transparency Center ($0.004 a call) for the Maps rivals' websites, and keeps each ad's
 * advertiser, words, first and last day seen, platforms and library link, and no picture. If Meta returns no
 * UK ads the scan keeps Google's alone and the growth panel says so once. A month's scan costs about $0.04,
 * inside the cap, and the cap still stops it. treg is a fake that answers in each provider's own shape and
 * bills as treg does: no live call is made.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { latestAdScan, runAdScan, setTregCapUsd, takeAdScanMetaEmpty, tregFromEnv } from './index';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

type Business = SeededBusinesses['first'];
const GOOGLE_CALL_MICRO = 4_000;
let clockNow = new Date('2027-02-01T08:00:00Z');

/** Meta's Ad Library answer for `handyman`: two ads, one stopped and one still running, with Meta's own keys. */
const META_HANDYMAN = {
  data: [
    {
      id: '1029384756102938',
      page_name: 'Castle Handyman Services',
      ad_creative_bodies: ['Odd jobs sorted this week. Message us for a quote.'],
      ad_creative_link_titles: ['Handyman in Nottingham'],
      ad_snapshot_url:
        'https://www.facebook.com/ads/archive/render_ad/?id=1029384756102938&access_token=SECRET',
      ad_delivery_start_time: '2026-11-03',
      ad_delivery_stop_time: '2026-12-01',
      publisher_platforms: ['FACEBOOK', 'INSTAGRAM'],
    },
    {
      id: '5647382910',
      page_name: 'Trent Property Care',
      ad_creative_bodies: ['Gutters, fences and fixes.'],
      ad_delivery_start_time: '2027-01-10T00:00:00+0000',
      publisher_platforms: ['FACEBOOK'],
    },
  ],
};
/** Google's Ads Transparency Center answer (SearchApi's shape): no ad text, a format, and first and last shown. */
const googleAnswer = (domain: string, name: string) => ({
  ad_creatives: [
    {
      id: `CR-${domain}`,
      target_domain: domain,
      advertiser: { id: 'AR00000000000000000001', name },
      first_shown_datetime: '2026-10-05T10:00:00Z',
      last_shown_datetime: '2027-01-31T10:00:00Z',
      format: 'text',
      details_link: `https://adstransparency.google.com/advertiser/AR00000000000000000001/creative/${domain}?region=GB`,
      details_script_link: 'https://displayads-formats.googleusercontent.com/ads/preview/content.js?sig=abc',
    },
  ],
});

/** A treg that answers Meta's library and Google's center by the tool in the path, and bills Google as treg does. */
function fakeTreg(options: { meta?: (term: string) => unknown } = {}) {
  const sent: { url: URL; maxCost: string; key: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    sent.push({
      url,
      maxCost: headers.get('x-treg-route-max-cost') ?? '',
      key: headers.get('idempotency-key') ?? '',
    });
    const isMeta = url.pathname.includes('meta-ad-library');
    const body = isMeta
      ? (options.meta ?? ((term) => (term === 'handyman' ? META_HANDYMAN : { data: [] })))(
          url.searchParams.get('search_terms') ?? '',
        )
      : googleAnswer(url.searchParams.get('domain') ?? '', `Advertiser of ${url.searchParams.get('domain')}`);
    return Response.json(body, {
      headers: {
        'x-treg-call-id': `call-${sent.length}`,
        'x-treg-cost-micro': String(isMeta ? 0 : GOOGLE_CALL_MICRO),
      },
    });
  };
  return { fetchImpl, sent, caller: tregFromEnv({ TREG_KEY: 'test-treg-key' }, fetchImpl, () => clockNow)! };
}

/** The rivals a weekly Maps read kept: each list of websites is one search's top places, best first. */
async function keepRivals(business: Business, runOn: string, ...searches: string[][]) {
  const rivals = searches.map((domains, s) => ({
    search: ['handyman', 'odd jobs'][s]!,
    top: domains.map((domain, i) => ({
      placeId: `ChIJ-rival-${s}-${i}`,
      name: `Rival ${s}-${i}`,
      rating: 4.2,
      reviewCount: 30,
      domain,
    })),
    own: null,
  }));
  await withBusiness(t.db, business, async (scope) => {
    const [run] = await scope.tx
      .insert(schema.mapsRankRuns)
      .values({ businessId: business.businessId, runOn, state: 'read', searches: 150, rivals })
      .returning({ id: schema.mapsRankRuns.id });
    await appendEvent(scope, {
      type: 'maps_rank.run',
      actor: systemActor('maps_rank'),
      subjectId: run!.id,
      payload: { state: 'read', searches: 150, points: 0 },
      idempotencyKey: `maps_rank.run:${runOn}`,
      occurredAt: new Date(`${runOn}T06:00:00Z`),
    });
  });
}
const domainsOf = (n: number) =>
  Array.from({ length: n }, (_, i) => `rival-${String(i).padStart(2, '0')}.example.invalid`);
const founder = (business: Business) => partyActor(business.parties.owner);
const monthMicro = async (business: Business, month: string) =>
  Number(
    (
      await t.admin<{ micro: string }>(
        `select coalesce(sum(charge_micro), 0)::text micro from treg_calls
          where business_id = $1 and job = 'growth.ad_scan' and to_char(created_at at time zone 'UTC', 'YYYY-MM') = $2`,
        [business.businessId, month],
      )
    )[0]!.micro,
  );
const scan = (business: Business, fake: ReturnType<typeof fakeTreg>, runOn: string) => {
  clockNow = new Date(`${runOn}T08:00:00Z`);
  return runAdScan(t.db, business, {
    treg: fake.caller,
    now: clockNow,
    runOn,
    ownSites: ['handy.example.invalid'],
  });
};

describe('the monthly rival-ad scan', () => {
  it('asks Meta for UK ads on four free searches and Google for ten rivals, and keeps words, dates, platforms and links only', async () => {
    const business = seeded.first;
    // The business's own site leads one search; another search has one more rival, ahead of every place in the first by rank.
    const [first, ...rest] = domainsOf(10);
    await keepRivals(
      business,
      '2027-01-25',
      ['handy.example.invalid', first!, ...rest.slice(0, 8)],
      [rest[8]!],
    );
    const fake = fakeTreg();
    const result = await scan(business, fake, '2027-02-01');

    expect(result).toEqual({ outcome: 'read', ads: 2 + 10, metaEmpty: false });
    const meta = fake.sent.filter((call) => call.url.pathname.includes('meta-ad-library'));
    expect(meta.map((call) => call.url.searchParams.get('search_terms'))).toEqual([
      'handyman',
      'property maintenance',
      'odd jobs',
      'home repairs',
    ]);
    // Free: the ceiling refuses a paid route, and the country is the UK alone.
    expect(meta.every((call) => call.maxCost === '0')).toBe(true);
    expect(meta.every((call) => call.url.searchParams.get('ad_reached_countries') === '["GB"]')).toBe(true);
    const google = fake.sent.filter((call) =>
      call.url.pathname.includes('searchapi.google.ads.transparency'),
    );
    // The ten best-placed rivals' websites, the one that leads its search first; the business's own is never looked up.
    expect(google.map((call) => call.url.searchParams.get('domain'))).toEqual([
      'rival-09.example.invalid',
      ...domainsOf(10)
        .slice(0, 9)
        .map((d) => d),
    ]);
    expect(
      google.every((call) => call.url.searchParams.get('region') === 'GB' && call.maxCost === '0.004'),
    ).toBe(true);

    const kept = await withBusiness(t.db, business, (scope) => latestAdScan(scope));
    expect(kept?.runOn).toBe('2027-02-01');
    expect(kept?.ads.slice(0, 2)).toEqual([
      {
        source: 'meta',
        advertiser: 'Castle Handyman Services',
        words: 'Handyman in Nottingham - Odd jobs sorted this week. Message us for a quote.',
        firstSeen: '2026-11-03',
        lastSeen: '2026-12-01',
        platforms: ['facebook', 'instagram'],
        // Built from the ad's id: Meta's own snapshot link carries an access token.
        link: 'https://www.facebook.com/ads/library/?id=1029384756102938',
      },
      {
        source: 'meta',
        advertiser: 'Trent Property Care',
        words: 'Gutters, fences and fixes.',
        firstSeen: '2027-01-10',
        lastSeen: null,
        platforms: ['facebook'],
        link: 'https://www.facebook.com/ads/library/?id=5647382910',
      },
    ]);
    expect(kept?.ads[2]).toMatchObject({
      source: 'google',
      advertiser: 'Advertiser of rival-09.example.invalid',
      words: 'text ad for rival-09.example.invalid',
      firstSeen: '2026-10-05',
      lastSeen: null,
      platforms: ['google'],
    });
    // No picture and no preview script is kept, and no token.
    expect(JSON.stringify(kept)).not.toMatch(/access_token|displayads|SECRET|\.(?:jpg|png|webp)/i);
    // Ten paid calls at $0.004 and four free ones: about $0.04, well inside the $5 cap.
    expect(await monthMicro(business, '2027-02')).toBe(10 * GOOGLE_CALL_MICRO);
  });

  it('keeps Google alone when Meta returns no UK ads, and the panel says so once, not again the next month', async () => {
    const business = seeded.second;
    await keepRivals(business, '2027-01-25', domainsOf(3));
    const none = fakeTreg({ meta: () => ({ data: [] }) });
    expect(await scan(business, none, '2027-02-01')).toEqual({ outcome: 'read', ads: 3, metaEmpty: true });
    expect(
      (await withBusiness(t.db, business, (scope) => latestAdScan(scope)))?.ads.map((ad) => ad.source),
    ).toEqual(['google', 'google', 'google']);

    const told = () =>
      withBusiness(t.db, business, (scope) =>
        takeAdScanMetaEmpty(scope, founder(business), new Date('2027-02-02T09:00:00Z')),
      );
    expect(await told()).toEqual({ at: expect.any(String) });
    expect(await told()).toBeNull();

    expect(await scan(business, fakeTreg({ meta: () => ({ data: [] }) }), '2027-03-01')).toMatchObject({
      metaEmpty: true,
    });
    expect(await told()).toBeNull();
  });

  it('sends nothing for a month already scanned', async () => {
    const business = seeded.first;
    const fake = fakeTreg();
    expect(await scan(business, fake, '2027-02-01')).toEqual({ outcome: 'done' });
    expect(fake.sent).toEqual([]);
  });

  it('is stopped by the monthly cap, keeping what was answered before it', async () => {
    const business = seeded.second;
    await withBusiness(t.db, business, (scope) =>
      setTregCapUsd(scope, 0.02, founder(business), new Date('2027-04-01T00:00:00Z')),
    );
    await keepRivals(business, '2027-03-25', domainsOf(10));
    const fake = fakeTreg();
    const result = await scan(business, fake, '2027-04-05');

    // $0.02 holds five $0.004 ceilings; the sixth Google call is not sent, and the free Meta ones still were.
    expect(
      fake.sent.filter((call) => call.url.pathname.includes('searchapi.google.ads.transparency')),
    ).toHaveLength(5);
    expect(result).toEqual({ outcome: 'read', ads: 2 + 5, metaEmpty: false });
    expect(await monthMicro(business, '2027-04')).toBe(5 * GOOGLE_CALL_MICRO);
  });
});
