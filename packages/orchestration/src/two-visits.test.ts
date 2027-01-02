/**
 * Intent (HAO-876 Part 4, the captain's Approve and build): when no team day fits, book the job as two
 * visits on two days with two handymen, the second the partner's first free half within a week of the
 * lead's run, after a drying wait where the lead's work needs one. Switched off until the captain turns
 * it on. Invented handymen, jobs and places; a tiler or plasterer and a electrician, and a job that needs both.
 * Dates: Tuesday 6 October 2026 is today; Thursday 8 October is the day the customer buys.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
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
import { setAllocationSetting } from './settings';
import { twoVisitPlansFor } from './team-days';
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
const FRIDAY = '2026-10-09';
const MONDAY = '2026-10-12';
const BY = systemActor('two-visits-test');
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

const setting = (key: 'allocation.team_days' | 'allocation.two_visits', value: string) =>
  inFirst((scope) => setAllocationSetting(scope, key, value, BY));
const twoVisitsOn = async () => {
  await setting('allocation.team_days', 'only_when_needed');
  await setting('allocation.two_visits', 'when_no_team_day');
};

async function vetted(skills: string[]): Promise<string> {
  const partyId = await addTestHandyman(t.db, seeded.first, { skills, now: NOW });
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
async function twoLineJob(first: { category: Category; subcategories: string[] }): Promise<string> {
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
          line('first', first.category, first.subcategories, 300),
          line('elec', 'electrical_minor', [], 60),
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
    await vetted(['tiling']);
    const electrician = await vetted(['electrical']);
    await closed(electrician, [THURSDAY]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await dates(jobId)).not.toContain(THURSDAY);
    expect(await hold(jobId)).toBeNull();
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
  });

  it('books the lead on the day bought and the partner on their first free half after it when the partner is busy that day', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling']);
    const electrician = await vetted(['electrical']);
    await closed(electrician, [THURSDAY]);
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
    expect(await inFirst((scope) => heldTeamParts(scope, electrician, NOW))).toMatchObject([
      { day: FRIDAY, slot: 'am', minutes: 60 },
    ]);
    const friday = await inFirst((scope) =>
      dayCapacity(scope, { contractorPartyId: electrician, day: FRIDAY }, NOW),
    );
    expect(friday.freeMinutes.am).toBeLessThan(friday.freeMinutes.pm);
  });

  it('takes a team day, not two visits, when the partner is free on the day', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    await vetted(['electrical']);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await hold(jobId)).not.toBeNull();
    expect(await partRows(jobId)).toMatchObject([{ day: THURSDAY, partnerDay: THURSDAY }]);
  });

  it('frees the partner’s later day when the lead’s booking is released', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    const electrician = await vetted(['electrical']);
    await closed(electrician, [THURSDAY]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });
    await hold(jobId);
    expect(await inFirst((scope) => heldTeamParts(scope, electrician, NOW))).toHaveLength(1);

    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    await inFirst((scope) => releaseBooking(scope, booking, 'replaced', BY, NOW));

    expect(await inFirst((scope) => heldTeamParts(scope, electrician, NOW))).toEqual([]);
  });

  it('takes the partner’s first free half later in the week when the days after the lead’s are shut', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    const electrician = await vetted(['electrical']);
    await closed(electrician, [THURSDAY, FRIDAY, MONDAY]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    await hold(jobId);

    expect(await partRows(jobId)).toMatchObject([{ partnerDay: '2026-10-13', slot: 'am' }]);
  });

  it('offers and books nothing when the partner has no free half in the week after the lead’s day', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    const electrician = await vetted(['electrical']);
    // Thursday, and every working day of the week after it, is shut.
    await closed(electrician, [THURSDAY, FRIDAY, '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15']);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await dates(jobId)).not.toContain(THURSDAY);
    expect(await hold(jobId)).toBeNull();
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
  });

  it('waits the days a skim coat needs to dry before the partner’s visit', async () => {
    await twoVisitsOn();
    const plasterer = await vetted(['plastering']);
    const electrician = await vetted(['electrical']);
    await closed(electrician, [THURSDAY]);
    const jobId = await twoLineJob({ category: 'plastering', subcategories: ['plaster_skim'] });

    await hold(jobId);

    // A skim coat dries three days: Friday, Saturday and Sunday are out, so the partner comes on Monday.
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toMatchObject({
      contractorPartyId: plasterer,
    });
    expect(await partRows(jobId)).toMatchObject([{ partnerDay: MONDAY }]);
  });

  it('leaves out a split whose partner’s work must dry first, and keeps the one where the lead’s does', async () => {
    await twoVisitsOn();
    const plasterer = await vetted(['plastering']);
    const electrician = await vetted(['electrical']);
    const jobId = await twoLineJob({ category: 'plastering', subcategories: ['plaster_skim'] });

    // The electrician could lead, with the plasterer's skim as a partner's part that would have to go first.
    const plans = await inFirst((scope) => twoVisitPlansFor(scope, jobId, NOW));

    expect(plans?.map((plan) => plan.partnerPartyId)).toContain(electrician);
    expect(plans?.every((plan) => plan.leadPartyId === plasterer && plan.leadDryingDays === 3)).toBe(true);
  });

  it('keeps the partner’s later visit when the customer pays, and confirms the lead on the day she bought', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling']);
    const electrician = await vetted(['electrical']);
    await closed(electrician, [THURSDAY]);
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

    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect(booking).toMatchObject({ status: 'confirmed', contractorPartyId: tiler, firstDay: THURSDAY });
    expect(await partRows(jobId)).toMatchObject([
      { bookingId: booking.id, partnerPartyId: electrician, day: THURSDAY, partnerDay: FRIDAY },
    ]);
    expect(await inFirst((scope) => heldTeamParts(scope, electrician, NOW, true))).toMatchObject([
      { day: FRIDAY },
    ]);
  });
});
