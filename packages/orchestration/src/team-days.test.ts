/**
 * Intent (HAO-876 Part 3, the captain's Approve and build): book two handymen on one day only when no
 * single handyman can do the job in the customer's time frame, with the switch off until the captain
 * turns it on. Invented handymen, jobs and places; a tiler and a plumber, and a job that needs both.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  answerAbility,
  dayCapacity,
  heldTeamParts,
  holdSlot,
  loadJobBooking,
  releaseBooking,
  setTypedDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import {
  attachClaimCheckout,
  holdClaimDay,
  instantBookingPaid,
  picksDiary,
  startInstantBooking,
  vetHandyman,
} from './picks';
import { suggestTeamTierDays } from './quote-visit';
import { setAllocationSetting } from './settings';
import { addTestHandyman, addTestJob } from './testing';

// Every diary lock this package takes, in order, so a test can read the order they were taken in.
const locked = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('@handy-os/scheduling', async (original) => {
  const real = await original<
    Record<string, unknown> & { lockDiary: (scope: never, partyId: string) => Promise<void> }
  >();
  return {
    ...real,
    lockDiary: async (scope: never, partyId: string) => {
      locked.calls.push(partyId);
      return real.lockDiary(scope, partyId);
    },
  };
});

let t: TestDatabase;
let seeded: SeededBusinesses;
// A database for each test: the handymen one test vets must not be candidates in the next.
beforeEach(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 300_000);
afterEach(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. The days below fall in the week after. */
const NOW = new Date('2026-10-06T09:00:00Z');
const THURSDAY = '2026-10-08';
const FRIDAY = '2026-10-09';
const BY = systemActor('team-days-test');
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

const turnOn = () =>
  inFirst((scope) => setAllocationSetting(scope, 'allocation.team_days', 'only_when_needed', BY));
const turnOff = () => inFirst((scope) => setAllocationSetting(scope, 'allocation.team_days', 'off', BY));

async function vetted(skills: string[]): Promise<string> {
  const partyId = await addTestHandyman(t.db, seeded.first, { skills, now: NOW });
  await inFirst((scope) =>
    vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
  );
  return partyId;
}

/** A job with two lines: five hours of tiling and one hour of small plumbing, so neither trade can do it alone. */
async function tileAndPlumbJob(
  second: 'plumbing_minor' | 'other' = 'plumbing_minor',
): Promise<{ jobId: string; plumbingLineId: string }> {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: [],
    minutes: 60,
  });
  const line = (lineId: string, category: 'tiling' | 'plumbing_minor' | 'other', minutes: number) => ({
    lineId,
    title: `Invented ${category}`,
    category,
    subcategories: [],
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
        lines: [line('tile', 'tiling', 300), line('plumb', second, 60)],
      },
    },
    { llm: createFakeModel(), retryDelayMs: 0 },
  );
  const lines = await inFirst((scope) =>
    scope.tx
      .select({ id: schema.quoteLines.id, category: schema.quoteLines.category })
      .from(schema.quoteLines)
      .innerJoin(
        schema.quoteVersions,
        and(
          eq(schema.quoteVersions.businessId, schema.quoteLines.businessId),
          eq(schema.quoteVersions.id, schema.quoteLines.quoteVersionId),
        ),
      )
      .innerJoin(
        schema.quotes,
        and(
          eq(schema.quotes.businessId, schema.quoteVersions.businessId),
          eq(schema.quotes.id, schema.quoteVersions.quoteId),
        ),
      )
      .where(eq(schema.quotes.jobId, jobId)),
  );
  return { jobId, plumbingLineId: lines.find((l) => l.category === second)!.id };
}

/** The customer's own booking of the day she bought, the one route a team day may be held through. */
const hold = (jobId: string, day = THURSDAY, team = true) =>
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
      team,
    ),
  );
const partRows = (jobId: string) =>
  inFirst((scope) => scope.tx.select().from(schema.jobParts).where(eq(schema.jobParts.jobId, jobId)));

describe('team days', () => {
  it('books nothing to a team while the switch is off, as today', async () => {
    await turnOff();
    await vetted(['tiling']);
    await vetted(['plumbing']);
    const { jobId } = await tileAndPlumbJob();
    expect(await hold(jobId)).toBeNull();
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
  });

  it('books the lead and the partner on the same day when no single handyman can do the job', async () => {
    await turnOn();
    const tiler = await vetted(['tiling']);
    const plumber = await vetted(['plumbing']);
    const { jobId, plumbingLineId } = await tileAndPlumbJob();
    const before = await inFirst((scope) =>
      dayCapacity(scope, { contractorPartyId: plumber, day: THURSDAY }, NOW),
    );

    const held = await hold(jobId);

    expect(held).toMatchObject({ days: [THURSDAY], slot: 'full_day' });
    const booking = await inFirst((scope) => loadJobBooking(scope, jobId));
    // The lead's booking is the lead's own lines (five hours of tiling), not the whole job's six.
    expect(booking).toMatchObject({ contractorPartyId: tiler, firstDay: THURSDAY, minutes: 300 });
    expect(await partRows(jobId)).toMatchObject([
      {
        leadPartyId: tiler,
        partnerPartyId: plumber,
        day: THURSDAY,
        slot: 'am',
        minutes: 60,
        lineIds: [plumbingLineId],
      },
    ]);
    const counted = await inFirst((scope) => heldTeamParts(scope, plumber, NOW));
    expect(counted).toMatchObject([{ day: THURSDAY, slot: 'am', minutes: 60 }]);
    const after = await inFirst((scope) =>
      dayCapacity(scope, { contractorPartyId: plumber, day: THURSDAY }, NOW),
    );
    expect(after.freeMinutes.am).toBeLessThan(before.freeMinutes.am);
    expect(after.freeMinutes.pm).toBe(before.freeMinutes.pm);
  });

  it('frees the partner with nothing else written when the lead’s booking is released', async () => {
    await turnOn();
    const tiler = await vetted(['tiling']);
    const plumber = await vetted(['plumbing']);
    const { jobId } = await tileAndPlumbJob();
    await hold(jobId);
    expect(await inFirst((scope) => heldTeamParts(scope, plumber, NOW))).toHaveLength(1);

    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect(booking.contractorPartyId).toBe(tiler);
    await inFirst((scope) => releaseBooking(scope, booking, 'replaced', BY, NOW));

    expect(await inFirst((scope) => heldTeamParts(scope, plumber, NOW))).toEqual([]);
  });

  it('writes neither hold when the partner cannot take their part that day', async () => {
    await turnOn();
    await vetted(['tiling']);
    const plumber = await vetted(['plumbing']);
    await inFirst((scope) =>
      setTypedDay(scope, { partyId: plumber, day: THURSDAY, isAvailable: false, by: BY }, NOW),
    );
    const { jobId } = await tileAndPlumbJob();

    expect(await hold(jobId)).toBeNull();
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
    expect(await hold(jobId, FRIDAY)).not.toBeNull();
  });

  it('books no team where one handyman can do the whole job in the customer’s time frame', async () => {
    await turnOn();
    await vetted(['tiling']);
    await vetted(['plumbing']);
    const both = await vetted(['tiling', 'plumbing']);
    const { jobId } = await tileAndPlumbJob();

    expect(await hold(jobId)).not.toBeNull();
    expect((await inFirst((scope) => loadJobBooking(scope, jobId)))?.contractorPartyId).toBe(both);
    expect(await partRows(jobId)).toEqual([]);
  });

  it('books no team for a day one handyman cannot take while that handyman has another day in the time frame', async () => {
    await turnOn();
    await vetted(['tiling']);
    await vetted(['plumbing']);
    const both = await vetted(['tiling', 'plumbing']);
    await inFirst((scope) =>
      setTypedDay(scope, { partyId: both, day: THURSDAY, isAvailable: false, by: BY }, NOW),
    );
    const { jobId } = await tileAndPlumbJob();

    expect(await hold(jobId, THURSDAY)).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
    expect(await hold(jobId, FRIDAY)).not.toBeNull();
    expect((await inFirst((scope) => loadJobBooking(scope, jobId)))?.contractorPartyId).toBe(both);
  });

  it('holds a team day only for the customer’s own booking of the day, never for a move or a re-pack', async () => {
    await turnOn();
    await vetted(['tiling']);
    await vetted(['plumbing']);
    const { jobId } = await tileAndPlumbJob();

    expect(await hold(jobId, THURSDAY, false)).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
  });

  it('counts the partner only while the booking the part was placed with stands', async () => {
    await turnOn();
    const tiler = await vetted(['tiling']);
    const plumber = await vetted(['plumbing']);
    const { jobId } = await tileAndPlumbJob();
    await hold(jobId);
    expect(await inFirst((scope) => heldTeamParts(scope, plumber, NOW))).toHaveLength(1);

    // The same lead takes the same day again as another booking, for the whole job: a new booking, so the
    // part left behind belongs to one that no longer stands.
    await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId, contractorPartyId: tiler, day: THURSDAY, slot: 'full_day', minutes: 361, by: BY },
        NOW,
      ),
    );

    expect(await inFirst((scope) => heldTeamParts(scope, plumber, NOW))).toEqual([]);
  });

  it('matches each kept line by the rule a single handyman is, a line no sub-category answers for by the tick alone', async () => {
    await turnOn();
    await vetted(['tiling']);
    // Answers a plumbing question, so is judged on answers; holds no tick for an Other line.
    const answerer = await vetted(['plumbing']);
    await inFirst((scope) =>
      answerAbility(
        scope,
        { partyId: answerer, subcategory: 'taps', answer: 'yes', by: 'handyman', actor: BY },
        NOW,
      ),
    );
    const { jobId } = await tileAndPlumbJob('other');

    expect(await hold(jobId)).toBeNull();
    expect(await partRows(jobId)).toEqual([]);
  });

  // Intent: HAO-913 review: every diary a flexible booking may write is locked once, sorted, at the start.
  it('locks every diary a flexible team booking may write once and in sorted order, before any is read', async () => {
    await turnOn();
    const tiler = await vetted(['tiling']);
    const plumber = await vetted(['plumbing']);
    // A handyman with both trades whose id sorts last, and who has no day at all, so no single can do the
    // job but his diary is still one the booking looks at first.
    let both: string;
    do {
      both = await addTestHandyman(t.db, seeded.first, { skills: ['tiling', 'plumbing'], now: NOW });
    } while (both < tiler || both < plumber);
    await inFirst((scope) =>
      vetHandyman(scope, { partyId: both, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    for (let day = 0; day < 120; day++) {
      const date = new Date(Date.UTC(2026, 9, 7 + day)).toISOString().slice(0, 10);
      await inFirst((scope) =>
        setTypedDay(scope, { partyId: both, day: date, isAvailable: false, by: BY }, NOW),
      );
    }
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
          { title: 'Swap a tap', category: 'plumbing_minor', pricePence: 9_000, minutes: 60 },
        ],
        NOW,
      ),
    );
    await inFirst((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));

    locked.calls.length = 0;
    await inFirst((scope) =>
      startInstantBooking(
        scope,
        {
          jobId,
          flexible: { notDays: [] },
          by: BY,
          minutes: 360,
          holdMinutes: 60,
          quoteVersionId: quote.versionId,
        },
        NOW,
      ),
    );

    const firstSeen = [...new Set(locked.calls)];
    expect(firstSeen).toEqual([...firstSeen].sort());
    expect(firstSeen).toEqual(expect.arrayContaining([tiler, plumber, both]));
  });

  // Intent: the engineering call on HAO-913: with team days off, or never set, a fresh and a paid flexible
  // booking run main's code exactly. Main's locks: the eligible handymen's diaries once in the single
  // search and once more in the day's hold, and nothing of a team's (the tiler and the plumber are no
  // eligible handyman for a job needing both trades). Expected counts were read by running this test on main's picks.ts.
  it.each([['off'], ['unset']])(
    'books a fresh and a paid flexible day as main does, locking only the eligible diaries, when team days are %s',
    async (mode) => {
      if (mode === 'off') await turnOff();
      const rows = await t.db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, 'allocation.team_days'));
      expect(rows.length).toBe(mode === 'off' ? 1 : 0);
      const tiler = await vetted(['tiling']);
      const plumber = await vetted(['plumbing']);
      const both = await vetted(['tiling', 'plumbing']);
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
            { title: 'Swap a tap', category: 'plumbing_minor', pricePence: 9_000, minutes: 60 },
          ],
          NOW,
        ),
      );
      await inFirst((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));

      locked.calls.length = 0;
      const { claimId } = await inFirst((scope) =>
        startInstantBooking(
          scope,
          {
            jobId,
            flexible: { notDays: [] },
            by: BY,
            minutes: 360,
            holdMinutes: 60,
            quoteVersionId: quote.versionId,
          },
          NOW,
        ),
      );
      const fresh = [...locked.calls];
      const { checkout } = await inFirst((scope) =>
        openCheckout(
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
        ),
      );
      await inFirst((scope) => attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: BY }, NOW));
      locked.calls.length = 0;
      await inFirst((scope) => instantBookingPaid(scope, { jobId, checkoutId: checkout.id }, NOW));
      const paid = [...locked.calls];

      expect(fresh.length).toBeGreaterThan(0);
      for (const partyId of [...fresh, ...paid]) expect(partyId).toBe(both);
      expect(fresh).toEqual([both, both]);
      expect(paid).toEqual([both]);
      expect(await t.db.select().from(schema.jobParts).where(eq(schema.jobParts.jobId, jobId))).toEqual([]);
      expect([tiler, plumber]).not.toContain(
        (await inFirst((scope) => loadJobBooking(scope, jobId)))!.contractorPartyId,
      );
    },
  );

  it('takes a team day from the page’s dates through payment to a confirmed booking', async () => {
    await turnOn();
    const tiler = await vetted(['tiling']);
    const plumber = await vetted(['plumbing']);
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
          { title: 'Swap a tap', category: 'plumbing_minor', pricePence: 9_000, minutes: 60 },
        ],
        NOW,
      ),
    );
    await inFirst((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));

    // Her page lists the team's day only where the booking route for it is open, and a lone day is not offered.
    const without = await inFirst((scope) => picksDiary(scope, jobId, 360, NOW));
    const offered = await inFirst((scope) => picksDiary(scope, jobId, 360, NOW, false, false, true));
    expect(without.dates).toEqual([]);
    expect(offered.dates.map((date) => date.day)).toContain(FRIDAY);

    const claimed = await inFirst(async (scope) => {
      const { claimId } = await startInstantBooking(
        scope,
        {
          jobId,
          day: FRIDAY,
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
      return checkout;
    });

    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect(booking).toMatchObject({ status: 'confirmed', contractorPartyId: tiler, firstDay: FRIDAY });
    expect(booking.minutes).toBeLessThan(360);
    const [part] = await partRows(jobId);
    expect(part).toMatchObject({ bookingId: booking.id, partnerPartyId: plumber, day: FRIDAY });
    expect(await inFirst((scope) => heldTeamParts(scope, plumber, NOW, true))).toHaveLength(1);
    // What she paid is what the checkout took for the lines she bought: one charge for the one visit (the test lines' £101.00, less the 5% pay-in-full discount the terms give).
    expect(claimed.amountPence).toBe(9_595);
  });

  it('offers a team’s days on the lead’s empty days where the partner is free, and none where they are not', async () => {
    await turnOn();
    const tiler = await vetted(['tiling']);
    const plumber = await vetted(['plumbing']);
    const { jobId } = await tileAndPlumbJob();
    await inFirst((scope) =>
      setTypedDay(scope, { partyId: plumber, day: THURSDAY, isAvailable: false, by: BY }, NOW),
    );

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

    expect(days).not.toBeNull();
    expect(days!.map((day) => day.date)).not.toContain(THURSDAY);
    expect(days!.map((day) => day.date)).toContain(FRIDAY);
    // Each day is a lead's own empty day, priced as one, and named to whoever leads it so checkout books it.
    expect(days!.every((day) => day.jobsThatDay === 0 && !!day.handyman)).toBe(true);
    expect(days!.find((day) => day.date === FRIDAY && day.slot === 'full_day')?.handyman).toBe(tiler);
  });
});

describe('the dates a customer is offered', () => {
  // Intent: the engineering call on HAO-913: switched off or never set, a job only a team could do offers no team date.
  it.each([['on'], ['off'], ['unset']])(
    'offers a team-only job the team’s dates only with team days %s, through her page’s diary and the quote tiers',
    async (mode) => {
      if (mode === 'on') await turnOn();
      if (mode === 'off') await turnOff();
      const rows = await t.db
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(eq(schema.settings.key, 'allocation.team_days'));
      expect(rows.length).toBe(mode === 'unset' ? 0 : 1);
      const tiler = await vetted(['tiling']);
      await vetted(['plumbing']);
      const { jobId } = await tileAndPlumbJob();

      const page = await inFirst((scope) => picksDiary(scope, jobId, 360, NOW, false, false, true));
      const tiers = await inFirst((scope) =>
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

      if (mode === 'on') {
        expect(page.dates.map((d) => d.day)).toContain(FRIDAY);
        expect(tiers!.map((d) => d.date)).toContain(FRIDAY);
      } else {
        expect(page.dates).toEqual([]);
        expect(tiers ?? []).toEqual([]);
      }
    },
  );
});

it('refuses a value the team switch does not take', async () => {
  await expect(
    inFirst((scope) => setAllocationSetting(scope, 'allocation.team_days', 'yes', BY)),
  ).rejects.toThrow(/allocation.team_days/);
});
