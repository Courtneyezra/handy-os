/**
 * Intent (HAO-876 Part 4, the captain's Approve and build): when no team day fits, book the job as two
 * visits on two days with two handymen, the partner's on the half that packs best within a week either
 * side of the lead's day, inside the customer's window, with a drying wait from the first visit's finish
 * where its work needs one. Switched off until the captain turns
 * it on. Invented handymen, jobs and places; a tiler or plasterer and a electrician, and a job that needs both.
 * Dates: Tuesday 6 October 2026 is today; Thursday 8 October is the day the customer buys.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeModel, draftEstimateUnsent, draftTestQuote } from '@handy-os/quoting/testing';
import { overrideInstantPrice } from '@handy-os/quoting';
import { openCheckout, paymentTermsOf } from '@handy-os/money';
import { REPAIR_LINES } from '@handy-os/money/testing';
import {
  dayCapacity,
  heldTeamParts,
  holdSlot,
  loadJobBooking,
  releaseBooking,
  setTypedDay,
} from '@handy-os/scheduling';
import { eq } from 'drizzle-orm';
import {
  attachClaimCheckout,
  holdClaimDay,
  instantBookingPaid,
  picksDiary,
  startInstantBooking,
  vetHandyman,
} from './picks';
import { suggestTeamTierDays } from './quote-visit';
import { leadHalfFor, twoVisitsSold } from './team-days';
import { setAllocationSetting } from './settings';
import { addTestHandyman, addTestJob } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeEach(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 300_000);
afterEach(() => t.close());

const NOW = new Date('2026-10-06T09:00:00Z');
const THURSDAY = '2026-10-08';
const WEDNESDAY = '2026-10-07';
const FRIDAY = '2026-10-09';
const MONDAY = '2026-10-12';
const TUESDAY_AFTER = '2026-10-13';
// The lead works Monday to Thursday and the partner on other days, so no day is shared and no team day exists.
const LEAD_DAYS = [1, 2, 3, 4];
const BY = systemActor('two-visits-test');
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

const setting = (key: 'allocation.team_days' | 'allocation.two_visits', value: string) =>
  inFirst((scope) => setAllocationSetting(scope, key, value, BY));
const twoVisitsOn = async () => {
  await setting('allocation.team_days', 'only_when_needed');
  await setting('allocation.two_visits', 'when_no_team_day');
};

async function vetted(skills: string[], days?: number[]): Promise<string> {
  const partyId = await addTestHandyman(t.db, seeded.first, { skills, now: NOW, ...(days ? { days } : {}) });
  await inFirst((scope) =>
    vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
  );
  return partyId;
}

const closed = (partyId: string, days: string[]) =>
  inFirst(async (scope) => {
    for (const day of days) await setTypedDay(scope, { partyId, day, isAvailable: false, by: BY }, NOW);
  });

type Category = 'tiling' | 'plastering' | 'electrical_minor';

/** A job of two lines, five hours of `first` and one hour of electrics, so neither trade can do it alone. */
async function twoLineJob(
  first: { category: Category; subcategories: string[] },
  second: { category: Category; subcategories: string[] } = {
    category: 'electrical_minor',
    subcategories: [],
  },
  firstMinutes = 300,
): Promise<string> {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: [],
    minutes: 60,
  });
  const line = (lineId: string, category: Category, subcategories: string[], minutes: number) => ({
    lineId,
    title: `Invented ${category}`,
    category,
    subcategories,
    minutesLow: minutes,
    minutesHigh: minutes,
    minutesPoint: minutes,
    materials: [],
    flags: [],
    confidence: 'high' as const,
    reasoning: 'invented fixture',
    timeSource: 'model' as const,
    unresolved: null,
    procedure: [],
    assumptions: [],
    notIncluded: [],
    modelMinutes: minutes,
    addedFromThread: false,
  });
  await draftEstimateUnsent(
    t.db,
    seeded.first,
    {
      jobId,
      estimate: {
        status: 'complete',
        confidence: 'high',
        model: 'fake',
        job: { setupMinutes: 0, cleanupMinutes: 0, accessNotes: [] },
        lines: [
          line('first', first.category, first.subcategories, firstMinutes),
          line('second', second.category, second.subcategories, 60),
        ],
      },
    },
    { llm: createFakeModel(), retryDelayMs: 0 },
  );
  return jobId;
}

/** The customer's own booking of the day she bought, the one route a shared day may be held through. */
const hold = (jobId: string, day = THURSDAY) =>
  inFirst((scope) =>
    holdClaimDay(
      scope,
      { jobId, day, slot: 'full_day', minutes: 360, earlyStartRequest: null },
      BY,
      new Date(NOW.getTime() + 20 * 60_000),
      NOW,
      false,
      undefined,
      undefined,
      true,
      true,
    ),
  );
const dates = (jobId: string) =>
  inFirst((scope) => picksDiary(scope, jobId, 360, NOW, false, false, true)).then((d) =>
    d.dates.map((date) => date.day),
  );
const partRows = (jobId: string) =>
  inFirst((scope) => scope.tx.select().from(schema.jobParts).where(eq(schema.jobParts.jobId, jobId)));

describe('two visits', () => {
  it('books and offers no second visit while the switch is off, as team days alone do', async () => {
    await setting('allocation.team_days', 'only_when_needed');
    await vetted(['tiling'], LEAD_DAYS);
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await dates(jobId)).not.toContain(THURSDAY);
    expect(await hold(jobId)).toBeNull();
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
  });

  it('books the lead on the day bought and the partner on a half of their own when they share no day', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling'], LEAD_DAYS);
    const electrician = await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await dates(jobId)).toContain(THURSDAY);
    const held = await hold(jobId);

    expect(held).toMatchObject({ days: [THURSDAY] });
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toMatchObject({
      contractorPartyId: tiler,
      firstDay: THURSDAY,
      minutes: 300,
    });
    expect(await partRows(jobId)).toMatchObject([
      {
        leadPartyId: tiler,
        partnerPartyId: electrician,
        day: THURSDAY,
        partnerDay: FRIDAY,
        slot: 'am',
        minutes: 60,
      },
    ]);
    const friday = await inFirst((scope) =>
      dayCapacity(scope, { contractorPartyId: electrician, day: FRIDAY }, NOW),
    );
    expect(friday.freeMinutes.am).toBeLessThan(friday.freeMinutes.pm);
    expect(await inFirst((scope) => heldTeamParts(scope, electrician, NOW))).toMatchObject([
      { day: FRIDAY, slot: 'am', minutes: 60 },
    ]);
  });

  it('puts the partner on the day before when nothing needs to dry and that is the only day they have', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [3]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    await hold(jobId);

    expect(await partRows(jobId)).toMatchObject([{ day: THURSDAY, partnerDay: WEDNESDAY }]);
  });

  it('takes the partner’s fuller day over the nearer one, beside the work they already have', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    const electrician = await vetted(['electrical'], [2, 5]);
    // A morning's work on Tuesday 13 October, which packs a second visit beside it; Friday 9 is nearer and empty.
    const other = await twoLineJob({ category: 'electrical_minor', subcategories: [] });
    await inFirst((scope) =>
      holdSlot(
        scope,
        {
          jobId: other,
          contractorPartyId: electrician,
          day: TUESDAY_AFTER,
          slot: 'am',
          minutes: 120,
          by: BY,
        },
        NOW,
      ),
    );
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    await hold(jobId);

    expect(await partRows(jobId)).toMatchObject([{ partnerDay: TUESDAY_AFTER }]);
  });

  it('takes a team day, not two visits, when the partner is free on the day', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    await vetted(['electrical']);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await hold(jobId)).not.toBeNull();
    expect(await partRows(jobId)).toMatchObject([{ day: THURSDAY, partnerDay: null }]);
  });

  it('offers and books no second visit while a team day is open anywhere in the customer’s window', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    // Free on Fridays only, which the lead, free every weekday, shares: Friday is a team day.
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    const offered = await dates(jobId);
    expect(offered).toContain(FRIDAY);
    expect(offered).not.toContain(THURSDAY);
    expect(await hold(jobId, THURSDAY)).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
  });

  it('frees the partner’s day when the lead’s booking is released', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], LEAD_DAYS);
    const electrician = await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });
    await hold(jobId);
    expect(await inFirst((scope) => heldTeamParts(scope, electrician, NOW))).toHaveLength(1);

    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    await inFirst((scope) => releaseBooking(scope, booking, 'replaced', BY, NOW));

    expect(await inFirst((scope) => heldTeamParts(scope, electrician, NOW))).toEqual([]);
  });

  it('takes the partner’s first free half later in the week when the days between are not theirs', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [2]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    await hold(jobId);

    expect(await partRows(jobId)).toMatchObject([{ partnerDay: TUESDAY_AFTER, slot: 'am' }]);
  });

  it('offers and books nothing when the partner has no free half within a week of the lead’s day', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    const electrician = await vetted(['electrical'], [2]);
    // Their Tuesday the 13th is shut, and the next is 20 October, twelve days after Thursday the 8th.
    await closed(electrician, [TUESDAY_AFTER]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await dates(jobId)).not.toContain(THURSDAY);
    expect(await hold(jobId)).toBeNull();
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
  });

  it('offers no second visit past the customer’s done-by date, and does once the date is lifted', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [1]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });
    let recorded = 0;
    const timeframe = (value: { urgency: 'by_date'; byDate: string; label: string } | null) =>
      inFirst(async (scope) => {
        await scope.tx.update(schema.jobs).set({ customerTimeframe: value }).where(eq(schema.jobs.id, jobId));
        await appendEvent(scope, {
          type: 'job.customer_timeframe_recorded',
          actor: BY,
          subjectId: jobId,
          payload: {},
          idempotencyKey: `test:timeframe:${jobId}:${(recorded += 1)}`,
        });
      });
    await timeframe({ urgency: 'by_date', byDate: FRIDAY, label: 'invented deadline' });

    // The partner's first day is Monday the 12th, after the Friday the customer asked for.
    expect(await dates(jobId)).not.toContain(THURSDAY);
    expect(await hold(jobId)).toBeNull();
    expect(await partRows(jobId)).toEqual([]);

    // Wednesday is earlier than the window's two-day minimum reaches; the deadline, not the minimum, ends it.
    await timeframe({ urgency: 'by_date', byDate: WEDNESDAY, label: 'invented deadline' });
    expect(await dates(jobId)).not.toContain(THURSDAY);

    await timeframe(null);
    expect(await dates(jobId)).toContain(THURSDAY);
  });

  it('counts a team day only on the days the tenant gave, and books two visits on those the tenant gave', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [3, 4]);
    await vetted(['electrical'], [3, 5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    // Both share Wednesday, a team day, so with no days given two visits are not offered on Thursday.
    expect(await dates(jobId)).toContain(WEDNESDAY);
    expect(await dates(jobId)).not.toContain(THURSDAY);

    await inFirst(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({
          tenantPartyId: seeded.first.parties.customer,
          tenantDays: [
            { day: THURSDAY, slot: null },
            { day: FRIDAY, slot: null },
          ],
        })
        .where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.customer_timeframe_recorded',
        actor: BY,
        subjectId: jobId,
        payload: {},
        idempotencyKey: `test:tenant-days:${jobId}`,
      });
    });

    // The tenant did not give Wednesday, so it is no team day of hers: Thursday, with Friday for the
    // partner, is offered (and Friday too, the electrician leading with the tiler's Thursday before it).
    expect(await dates(jobId)).toEqual([THURSDAY, FRIDAY]);
    await hold(jobId);
    expect(await partRows(jobId)).toMatchObject([{ day: THURSDAY, partnerDay: FRIDAY }]);
  });

  it('gives the lead the half of the day it really has open for the part of the day sold', () => {
    expect(leadHalfFor('full_day', 180, ['pm'])).toBe('pm');
    expect(leadHalfFor('full_day', 180, ['am', 'pm'])).toBe('am');
    expect(leadHalfFor('full_day', 180, [])).toBeNull();
    expect(leadHalfFor('pm', 120, ['am'])).toBeNull();
    expect(leadHalfFor('full_day', 300, ['am', 'pm'])).toBeNull();
    expect(leadHalfFor('full_day', 300, ['full_day'])).toBe('full_day');
  });

  it('sells two visits on Pick a Day and given days only', () => {
    expect(twoVisitsSold({ tier: 'pick_a_day' })).toBe(true);
    expect(twoVisitsSold({})).toBe(true);
    expect(twoVisitsSold({ tier: 'priority' })).toBe(false);
    expect(twoVisitsSold({ tier: 'flex' })).toBe(false);
    expect(twoVisitsSold({ priorityThrough: '2026-10-09' })).toBe(false);
    expect(twoVisitsSold({ flexThrough: '2026-10-20' })).toBe(false);
    expect(twoVisitsSold({ anyDay: true })).toBe(false);
  });

  it('waits the hours a skim coat needs to dry from the lead’s finish before the partner’s visit', async () => {
    await twoVisitsOn();
    const plasterer = await vetted(['plastering'], [4]);
    await vetted(['electrical'], [1, 5]);
    const jobId = await twoLineJob({ category: 'plastering', subcategories: ['plaster_skim'] });

    await hold(jobId);

    // Thursday's five hours end at 14:00 and 72 hours on is Sunday 14:00, so Friday is too soon and
    // Monday morning is the first half after.
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toMatchObject({
      contractorPartyId: plasterer,
    });
    expect(await partRows(jobId)).toMatchObject([{ partnerDay: MONDAY, slot: 'am' }]);
  });

  it('counts the drying wait from where the lead’s work really ends, lunch hour and all', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5, 1]);
    // Tile adhesive dries 24 hours. Thursday's five hours from 09:00 end at 15:00, after the 13:00 to 14:00
    // lunch gap, so Friday's 14:00 afternoon is only 23 hours on and Monday is the first half that waits enough.
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_floors'] });

    await hold(jobId);

    expect(await partRows(jobId)).toMatchObject([{ partnerDay: MONDAY, slot: 'am' }]);
  });

  it('takes a half that starts at or after the drying hours and passes one before them', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5]);
    // Four hours of tiling end at 13:00 on Thursday: Friday 09:00 is 20 hours on, Friday 14:00 is 25.
    const jobId = await twoLineJob(
      { category: 'tiling', subcategories: ['tile_floors'] },
      { category: 'electrical_minor', subcategories: [] },
      240,
    );

    await hold(jobId);

    expect(await partRows(jobId)).toMatchObject([{ partnerDay: FRIDAY, slot: 'pm' }]);
  });

  it('sends the partner first when their work must dry before the lead’s, done by the lead’s start', async () => {
    await twoVisitsOn();
    const electrician = await vetted(['electrical'], [4]);
    await vetted(['plastering'], [5]);
    const jobId = await twoLineJob(
      { category: 'electrical_minor', subcategories: [] },
      { category: 'plastering', subcategories: ['plaster_skim'] },
    );
    const nextThursday = '2026-10-15';

    await hold(jobId, nextThursday);

    // A skim needs 72 hours before the electrician's 09:00 Thursday: Friday 9 October's morning ends
    // in time, and Friday 16 October is after the lead's day.
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toMatchObject({
      contractorPartyId: electrician,
      firstDay: nextThursday,
    });
    expect(await partRows(jobId)).toMatchObject([{ day: nextThursday, partnerDay: FRIDAY, slot: 'am' }]);
  });

  it('offers the quote’s Pick a Day days as two visits on the lead’s empty days the partner can follow', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    const days = await inFirst((scope) =>
      suggestTeamTierDays(
        scope,
        {
          jobId,
          handyman: tiler,
          place: { postcode: 'NG1 1AA', latitude: 52.9548, longitude: -1.1581 },
          tier: 'pick_a_day',
          minutes: 360,
        },
        NOW,
        {},
      ),
    );

    // Thursday the 8th is too near for a quote's days; the next Thursday is the tiler's own empty day, with
    // the electrician's Friday before it or after it for their part. The electrician may lead on a Friday too.
    expect(days!.find((day) => day.date === '2026-10-15')).toMatchObject({ handyman: tiler, jobsThatDay: 0 });
    expect(days!.every((day) => day.jobsThatDay === 0 && !!day.handyman)).toBe(true);
    // Priority is sold no second visit.
    const priority = await inFirst((scope) =>
      suggestTeamTierDays(
        scope,
        {
          jobId,
          handyman: tiler,
          place: { postcode: 'NG1 1AA', latitude: 52.9548, longitude: -1.1581 },
          tier: 'priority',
          minutes: 360,
        },
        NOW,
        {},
      ),
    );
    expect(priority).toBeNull();
  });

  it('keeps the partner’s later visit when the customer pays, and confirms the lead on the day she bought', async () => {
    await twoVisitsOn();
    // The floor tiles dry 24 hours from Thursday's 15:00 finish, so the electrician's Friday is too soon.
    const tiler = await vetted(['tiling'], [4]);
    const electrician = await vetted(['electrical'], [5, 1]);
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      skills: [],
      minutes: 60,
      postcode: 'NG1 1AA',
    });
    const quote = await inFirst((scope) =>
      draftTestQuote(
        scope,
        jobId,
        [
          { title: 'Tile the bathroom floor', category: 'tiling', pricePence: 60_000, minutes: 300 },
          { title: 'Fit a socket', category: 'electrical_minor', pricePence: 9_000, minutes: 60 },
        ],
        NOW,
      ),
    );
    await inFirst((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));
    expect(await dates(jobId)).toContain(THURSDAY);

    await inFirst(async (scope) => {
      const { claimId } = await startInstantBooking(
        scope,
        {
          jobId,
          day: THURSDAY,
          slot: 'full_day',
          by: BY,
          minutes: 360,
          holdMinutes: 60,
          quoteVersionId: quote.versionId,
        },
        NOW,
      );
      const { checkout } = await openCheckout(
        scope,
        {
          jobId,
          quoteVersionId: quote.versionId,
          lines: REPAIR_LINES,
          bookingId: null,
          paymentOption: 'pay_in_full',
          expiresAt: new Date(NOW.getTime() + 3_600_000),
          terms: paymentTermsOf(30, 5),
          by: BY,
        },
        NOW,
      );
      await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BY }, NOW);
      await instantBookingPaid(scope, { jobId, checkoutId: checkout.id }, NOW);
    });

    // The claim keeps the eligibility it was sold with, for any paid recovery.
    const [claim] = await inFirst((scope) =>
      scope.tx.select().from(schema.jobClaims).where(eq(schema.jobClaims.jobId, jobId)),
    );
    expect(claim).toMatchObject({ twoVisitsSold: true });
    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect(booking).toMatchObject({ status: 'confirmed', contractorPartyId: tiler, firstDay: THURSDAY });
    expect(await partRows(jobId)).toMatchObject([
      { bookingId: booking.id, partnerPartyId: electrician, day: THURSDAY, partnerDay: MONDAY },
    ]);
    expect(await inFirst((scope) => heldTeamParts(scope, electrician, NOW, true))).toMatchObject([
      { day: MONDAY },
    ]);
  });
});
