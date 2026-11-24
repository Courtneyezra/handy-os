/**
 * The Feed's send (the founder's flow of 24 Nov 2026): a handyman sets his own time for each part of
 * a job and sends a price with them. His times go on his own quote version's lines and size the day
 * his diary holds; his price is checked against the band alone; his pay is the pay his price showed
 * him, whatever his times. An offer with no times is written exactly as it always was. Invented
 * people and jobs; an embedded Postgres; no model.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { suggestOwnLabourPence } from '@handy-os/domain';
import {
  DEFAULT_FREE_EXTRAS,
  feedPicksOf,
  jobNeeds,
  makeOffer,
  pickOffer,
  PicksRefusal,
  setHandymanFreeExtra,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import {
  guideRangeOf,
  loadQuoteForJob,
  loadQuoteVersion,
  onSiteMinutes,
  ownPriceOf,
  ownPricePayByPound,
  payOf,
} from '@handy-os/quoting';
import { addDays, ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { seedQuoteFixture } from './quote-fixtures';

const NOW = new Date('2026-10-06T10:00:00Z');
const BY = systemActor('feed-send-test');
const EXTRA = 'Bleed the radiators';
let t: TestDatabase;
let business: SeededBusiness;
let dev: string;
let joel: string;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  const [property] = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, business.propertyId),
        ),
      ),
  );
  const handyman = async (displayName: string) => {
    const partyId = await addTestHandyman(t.db, business, {
      displayName,
      skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'general'],
      base:
        property?.latitude != null && property.longitude != null
          ? { latitude: property.latitude, longitude: property.longitude }
          : null,
      now: NOW,
    });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    return partyId;
  };
  dev = await handyman('Dev Patel');
  joel = await handyman('Joel Marsh');
}, 120_000);
afterAll(() => t.close());

const at = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

/** A job open for offers: a dripping tap and three shelves, sold as two parts, discounted for one visit. */
async function openJob() {
  const fixture = await seedQuoteFixture(t.db, business, { handyman: dev, lead: false });
  const guide = (await at((scope) => guideRangeOf(scope, fixture.jobId)))!;
  const handy = (await at((scope) => loadQuoteVersion(scope, guide.versionId)))!;
  return { ...fixture, guide, handy };
}

const offerRow = async (offerId: string) => {
  const [row] = await t.admin<{
    pay_pence: number;
    price_pence: number;
    slot: string;
    quote_version_id: string;
    minutes: number;
  }>(
    `select o.pay_pence, o.price_pence, o.slot, o.quote_version_id, b.minutes
       from job_offers o join bookings b on b.business_id = o.business_id and b.id = o.booking_id
      where o.business_id = $1 and o.id = $2`,
    [business.businessId, offerId],
  );
  return row!;
};

const adjustmentsOn = async (versionId: string) =>
  t.admin<{ line_key: string; ai_minutes: number; minutes: number }>(
    `select line_key, ai_minutes, minutes from estimate_adjustments
      where business_id = $1 and quote_version_id = $2 order by line_key`,
    [business.businessId, versionId],
  );

describe('an offer sent with no times', () => {
  it('is written exactly as it was: Handy’s time on his lines, the job’s time held, the pay he was shown', async () => {
    const job = await openJob();
    const jobMinutes = (await at((scope) => jobNeeds(scope, job.jobId))).minutes;
    const shown = (await at((scope) =>
      ownPricePayByPound(scope, { jobId: job.jobId, handymanPartyId: dev }),
    ))!;
    const { offerId } = await at((scope) =>
      makeOffer(
        scope,
        {
          jobId: job.jobId,
          contractorPartyId: dev,
          pricePence: job.guide.highPence,
          day: addDays(ukDay(NOW), 2),
          slot: 'am',
          extra: EXTRA,
        },
        NOW,
      ),
    );
    const offer = await offerRow(offerId);
    const his = (await at((scope) => loadQuoteVersion(scope, offer.quote_version_id)))!;
    expect(his.lines.map((l) => [l.lineKey, l.minutes, l.timeSource])).toEqual(
      job.handy.lines.map((l) => [l.lineKey, l.minutes, l.timeSource]),
    );
    expect(ownPriceOf(his.pricing)?.handyMinutes).toBeUndefined();
    expect(await adjustmentsOn(his.id)).toEqual([]);
    expect({ minutes: Number(offer.minutes), slot: offer.slot }).toEqual({ minutes: jobMinutes, slot: 'am' });
    expect(Number(offer.pay_pence)).toBe(shown.payByPound.at(-1));
  }, 120_000);
});

describe('an offer sent with his own times', () => {
  it('refuses times that are not one for each part, and writes nothing', async () => {
    const job = await openJob();
    expect(job.handy.lines).toHaveLength(2);
    for (const partMinutes of [[60], [60, 60, 60], []]) {
      const refused = await at((scope) =>
        makeOffer(
          scope,
          {
            jobId: job.jobId,
            contractorPartyId: dev,
            pricePence: job.guide.handyPricePence,
            day: addDays(ukDay(NOW), 3),
            slot: 'am',
            extra: EXTRA,
            partMinutes,
          },
          NOW,
        ),
      ).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(PicksRefusal);
      expect((refused as PicksRefusal).refusal).toBe('part_times_mismatch');
    }
    const written = await t.admin(`select id from job_offers where business_id = $1 and job_id = $2`, [
      business.businessId,
      job.jobId,
    ]);
    expect(written).toEqual([]);
  }, 120_000);

  it('still holds his price to the band, whatever his times say', async () => {
    const job = await openJob();
    const refused = await at((scope) =>
      makeOffer(
        scope,
        {
          jobId: job.jobId,
          contractorPartyId: dev,
          pricePence: job.guide.highPence + 100,
          day: addDays(ukDay(NOW), 3),
          slot: 'am',
          extra: EXTRA,
          // Ten hours a part: a price to match would be far above the band.
          partMinutes: [600, 600],
        },
        NOW,
      ),
    ).catch((error: unknown) => error);
    expect((refused as PicksRefusal).refusal).toBe('outside_band');
  }, 120_000);

  it('puts his times on his own lines, holds his own total, and pays what his price showed him', async () => {
    const job = await openJob();
    const jobMinutes = (await at((scope) => jobNeeds(scope, job.jobId))).minutes;
    const shown = (await at((scope) =>
      ownPricePayByPound(scope, { jobId: job.jobId, handymanPartyId: dev }),
    ))!;
    // He is quicker on the tap and much slower on the shelves: more than a half day in all.
    const partMinutes = [45, 240];
    const { offerId } = await at((scope) =>
      makeOffer(
        scope,
        {
          jobId: job.jobId,
          contractorPartyId: dev,
          pricePence: job.guide.highPence,
          day: addDays(ukDay(NOW), 6),
          slot: 'am',
          extra: EXTRA,
          partMinutes,
        },
        NOW,
      ),
    );
    const offer = await offerRow(offerId);
    const his = (await at((scope) => loadQuoteVersion(scope, offer.quote_version_id)))!;

    // His lines carry his times, marked as his; Handy's estimate stays beside them.
    expect(his.lines.map((l) => l.minutes)).toEqual(partMinutes);
    expect(his.lines.map((l) => l.timeSource)).toEqual(['handyman', 'handyman']);
    expect(his.lines.map((l) => l.aiMinutes)).toEqual(job.handy.lines.map((l) => l.aiMinutes));
    expect(ownPriceOf(his.pricing)?.handyMinutes).toEqual(
      Object.fromEntries(job.handy.lines.map((l) => [l.lineKey, l.minutes])),
    );
    // Each time that differs from Handy's estimate is kept for calibration, where an edit's is.
    expect(await adjustmentsOn(his.id)).toEqual(
      job.handy.lines
        .map((l, i) => ({ line_key: l.lineKey, ai_minutes: l.aiMinutes, minutes: partMinutes[i] }))
        .filter((row) => row.ai_minutes != null && row.ai_minutes !== row.minutes)
        .sort((a, b) => a.line_key.localeCompare(b.line_key)),
    );

    // His price and his pay are what they would be with no times.
    expect(Number(offer.price_pence)).toBe(job.guide.highPence);
    expect(his.totalPence).toBe(job.guide.highPence);
    expect(his.lines.reduce((sum, l) => sum + l.linePence, 0)).toBe(job.guide.highPence);
    expect(Number(offer.pay_pence)).toBe(shown.payByPound.at(-1));

    // His diary holds his own total, with the job's setup and cleanup: past a half day, whole days.
    const hisOnSite = onSiteMinutes(his.lines);
    expect(hisOnSite).toBe(
      285 + onSiteMinutes(job.handy.lines) - job.handy.lines.reduce((s, l) => s + l.minutes, 0),
    );
    expect(hisOnSite).toBeGreaterThan(jobMinutes);
    expect({ minutes: Number(offer.minutes), slot: offer.slot }).toEqual({
      minutes: hisOnSite,
      slot: 'full_day',
    });

    // While his offer only stands, the job's own time is still Handy's: another handyman's hold is.
    expect((await at((scope) => jobNeeds(scope, job.jobId))).minutes).toBe(jobMinutes);
    const other = await at((scope) =>
      makeOffer(
        scope,
        {
          jobId: job.jobId,
          contractorPartyId: joel,
          pricePence: job.guide.handyPricePence,
          day: addDays(ukDay(NOW), 6),
          slot: 'pm',
          extra: EXTRA,
        },
        NOW,
      ),
    );
    expect(await offerRow(other.offerId)).toMatchObject({ minutes: jobMinutes, slot: 'pm' });

    // She picks him: his version stands with his times, his day is the job's, and his pay has not moved.
    const picked = await at((scope) =>
      pickOffer(
        scope,
        {
          jobId: job.jobId,
          offerId,
          by: partyActor(business.parties.customer),
          holdUntil: new Date(NOW.getTime() + 15 * 60_000),
        },
        NOW,
      ),
    );
    expect(picked).toMatchObject({ contractorPartyId: dev, slot: 'full_day' });
    const standing = (await at((scope) => loadQuoteForJob(scope, job.jobId)))!.current!;
    expect(standing.id).toBe(his.id);
    expect(standing.lines.map((l) => l.minutes)).toEqual(partMinutes);
    expect(payOf(standing, 0)).toBe(Number(offer.pay_pence));
    expect((await at((scope) => jobNeeds(scope, job.jobId))).minutes).toBe(hisOnSite);
  }, 120_000);
});

describe('the price his times suggest', () => {
  it('is on the picks block once he has timed the job and can offer, and gives Handy’s price for Handy’s times', async () => {
    const job = await openJob();
    const post = { jobId: job.jobId, postedAt: NOW };
    // Before he has timed every part there is nothing to work Handy's time back from.
    const blind = (await at((scope) => feedPicksOf(scope, post, { partyId: dev, plays: true }, NOW)))!;
    expect(blind.action).toBe('offer');
    expect(blind.suggest).toBeNull();
    const reader = { partyId: dev, plays: true, timed: true };
    const picks = (await at((scope) => feedPicksOf(scope, post, reader, NOW)))!;
    expect(picks.action).toBe('offer');
    const suggest = picks.suggest!;
    const handyTimes = job.handy.lines.map((l) => l.minutes);
    const handyMinutes = handyTimes.reduce((sum, m) => sum + m, 0);
    expect(suggest.parts).toBe(job.handy.lines.length);
    // Handy's labour is everything in Handy's price that is not materials: what the band moves.
    expect(suggest.handyLabourPence).toBe(job.handy.totalPence - job.handy.materialsPence);
    // Times equal to Handy's suggest Handy's labour price, so Handy's price: on the server's sum
    // and on the per-minute figure the screen multiplies by.
    expect(suggestOwnLabourPence(handyTimes, suggest.handyLabourPence, handyMinutes)).toBe(
      suggest.handyLabourPence,
    );
    expect(Math.round(handyMinutes * suggest.labourPencePerMinute!)).toBe(suggest.handyLabourPence);
    const suggestedPrice =
      picks.handyPricePence! -
      suggest.handyLabourPence +
      Math.round(handyMinutes * suggest.labourPencePerMinute!);
    expect(suggestedPrice).toBe(job.guide.handyPricePence);
    expect(suggestedPrice).toBeGreaterThanOrEqual(picks.band.minPence);
    expect(suggestedPrice).toBeLessThanOrEqual(picks.band.maxPence);
    // The fixture is discounted for one visit: the figure is the labour as sold, not the card's rate.
    expect(job.handy.discountPence).toBeGreaterThan(0);
    expect(suggest.handyLabourPence).toBeLessThan(job.handy.lines.reduce((sum, l) => sum + l.labourPence, 0));

    // Nobody who cannot put himself forward is given it: the desk reading, or him once his offer stands.
    const desk = (await at((scope) =>
      feedPicksOf(scope, post, { partyId: dev, plays: false, timed: true }, NOW),
    ))!;
    expect(desk.suggest).toBeNull();
    await at((scope) =>
      makeOffer(
        scope,
        {
          jobId: job.jobId,
          contractorPartyId: dev,
          pricePence: suggestedPrice,
          day: addDays(ukDay(NOW), 8),
          slot: 'am',
          extra: EXTRA,
          partMinutes: [90, 120],
        },
        NOW,
      ),
    );
    const after = (await at((scope) => feedPicksOf(scope, post, reader, NOW)))!;
    expect(after.state).toBe('put_forward');
    expect(after.suggest).toBeNull();
  }, 120_000);
});

describe('the free extra he chose on his Me page', () => {
  it('comes first in the list his quote is sent from, for him alone, and an offer of it is taken', async () => {
    const job = await openJob();
    const post = { jobId: job.jobId, postedAt: NOW };
    const list = [...DEFAULT_FREE_EXTRAS];
    const extrasFor = async (partyId: string) =>
      (await at((scope) => feedPicksOf(scope, post, { partyId, plays: true }, NOW)))!.extras;
    // Nothing chosen: Handy's list in its own order, so the first on it goes.
    expect(await extrasFor(joel)).toEqual(list);
    await at((scope) =>
      setHandymanFreeExtra(scope, { partyId: joel, extra: list[2]!, by: partyActor(joel) }, NOW),
    );
    expect(await extrasFor(joel)).toEqual([list[2], list[0], list[1]]);
    expect(await extrasFor(dev)).toEqual(list);

    // The Feed sends the first of his list: the offer carries the line he chose.
    const picks = (await at((scope) => feedPicksOf(scope, post, { partyId: joel, plays: true }, NOW)))!;
    await at((scope) =>
      makeOffer(
        scope,
        {
          jobId: job.jobId,
          contractorPartyId: joel,
          pricePence: picks.band.minPence,
          day: picks.soonest!.day,
          slot: picks.soonest!.slot,
          extra: picks.extras[0]!,
        },
        NOW,
      ),
    );
    const [offer] = await t.admin<{ extra: string }>(
      `select extra from job_offers where business_id = $1 and job_id = $2 and contractor_party_id = $3`,
      [business.businessId, job.jobId, joel],
    );
    expect(offer!.extra).toBe(list[2]);
  }, 120_000);
});

// Found 24 Nov 2026: a handyman nobody had approved was told his Feed was up to date.
describe('why a job is not his to take', () => {
  it('says what is in his way: not approved, no insurance on record, then the trades he lacks', async () => {
    const job = await openJob();
    const post = { jobId: job.jobId, postedAt: NOW };
    const base = await at((scope) =>
      scope.tx
        .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.businessId, scope.businessId),
            eq(schema.properties.id, business.propertyId),
          ),
        ),
    );
    const sam = await addTestHandyman(t.db, business, {
      displayName: 'Sam Okoro',
      skills: ['general'],
      base:
        base[0]?.latitude != null && base[0].longitude != null
          ? { latitude: base[0].latitude, longitude: base[0].longitude }
          : null,
      now: NOW,
    });
    const reason = async () => {
      const picks = (await at((scope) => feedPicksOf(scope, post, { partyId: sam, plays: true }, NOW)))!;
      expect(picks.why).toBe('not_eligible');
      expect(picks.action).toBe('none');
      return picks.notEligible;
    };
    expect(await reason()).toEqual({ reason: 'not_approved', trades: [] });
    await at((scope) =>
      vetHandyman(scope, { partyId: sam, approved: true, insuredUntil: null, by: BY }, NOW),
    );
    expect(await reason()).toEqual({ reason: 'not_insured', trades: [] });
    await at((scope) =>
      vetHandyman(
        scope,
        { partyId: sam, approved: true, insuredUntil: '2027-11-01', by: BY },
        // A second vetting is a second event: a minute on.
        new Date(NOW.getTime() + 60_000),
      ),
    );
    const lacking = (await reason())!;
    expect(lacking.reason).toBe('trade');
    const needs = await at((scope) => jobNeeds(scope, job.jobId));
    expect(lacking.trades).toEqual(needs.skills.filter((skill) => skill !== 'general'));
    expect(lacking.trades.length).toBeGreaterThan(0);
    // A handyman who may take it is given no reason.
    const his = (await at((scope) => feedPicksOf(scope, post, { partyId: dev, plays: true }, NOW)))!;
    expect(his.action).toBe('offer');
    expect(his.notEligible ?? null).toBeNull();
  }, 120_000);
});
