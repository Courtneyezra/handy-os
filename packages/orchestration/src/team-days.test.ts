/**
 * Intent (HAO-876 Part 3, the captain's Approve and build): book two handymen on one day only when no
 * single handyman can do the job in the customer's time frame, with the switch off until the captain
 * turns it on. Invented handymen, jobs and places; a tiler and a plumber, and a job that needs both.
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
import { createFakeModel } from '@handy-os/quoting/testing';
import { draftEstimateUnsent } from '@handy-os/quoting/testing';
import {
  dayCapacity,
  heldTeamParts,
  loadJobBooking,
  releaseBooking,
  setTypedDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { holdClaimDay, vetHandyman } from './picks';
import { suggestTeamTierDays } from './quote-visit';
import { setAllocationSetting } from './settings';
import { addTestHandyman, addTestJob } from './testing';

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
async function tileAndPlumbJob(): Promise<{ jobId: string; plumbingLineId: string }> {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: [],
    minutes: 60,
  });
  const line = (lineId: string, category: 'tiling' | 'plumbing_minor', minutes: number) => ({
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
        lines: [line('tile', 'tiling', 300), line('plumb', 'plumbing_minor', 60)],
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
  return { jobId, plumbingLineId: lines.find((l) => l.category === 'plumbing_minor')!.id };
}

const hold = (jobId: string, day = THURSDAY) =>
  inFirst((scope) =>
    holdClaimDay(
      scope,
      { jobId, day, slot: 'full_day', minutes: 360, earlyStartRequest: null },
      BY,
      new Date(NOW.getTime() + 20 * 60_000),
      NOW,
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
    expect(booking).toMatchObject({ contractorPartyId: tiler, firstDay: THURSDAY, minutes: 360 });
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
    // Each day is the lead's own empty day, priced as one, and named to the lead so checkout books it.
    expect(days!.every((day) => day.jobsThatDay === 0 && day.handyman === tiler)).toBe(true);
  });
});

it('refuses a value the team switch does not take', async () => {
  await expect(
    inFirst((scope) => setAllocationSetting(scope, 'allocation.team_days', 'yes', BY)),
  ).rejects.toThrow(/allocation.team_days/);
});
