/**
 * Intent (HAO-876 Part 4, narrowed to a foundation): `twoVisitCandidates` lists the halves two visits could
 * take for a job no single handyman can do and no team day serves, read from each handyman's real hours,
 * the tenant's recorded halves and a late hand-back's bar, and certifies none of them. It is switched off
 * until the captain turns it on, and nothing books, quotes or offers it. Invented handymen, jobs and
 * places; a tiler and an electrician.
 * Dates: Tuesday 6 October 2026 is today; Thursday 8 October is the day the customer buys.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemActor, type DiarySlot } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeModel, draftEstimateUnsent, draftTestQuote } from '@handy-os/quoting/testing';
import { overrideInstantPrice } from '@handy-os/quoting';
import { holdSlot, setStandingDay, setTypedDay } from '@handy-os/scheduling';
import { eq } from 'drizzle-orm';
import { startInstantBooking, vetHandyman } from './picks';
import { leadHalvesFor, twoVisitCandidates, twoVisitsSold } from './two-visits';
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

const setting = (
  key: 'allocation.team_days' | 'allocation.two_visits' | 'allocation.strategy',
  value: string,
) => inFirst((scope) => setAllocationSetting(scope, key, value, BY));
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

const place = (jobId: string, at: { day?: string; sold?: DiarySlot; minutes?: number } = {}) =>
  inFirst((scope) =>
    twoVisitCandidates(scope, jobId, { day: THURSDAY, sold: 'full_day', minutes: 360, ...at }, NOW),
  );

const refused = (refusal: string) => ({ certified: false, refusal });

/** The candidates of a day that has some, with the partner halves of the lead's first half as `day slot`. */
const found = async (jobId: string, at?: Parameters<typeof place>[1]) => {
  const candidates = await place(jobId, at);
  if (candidates.refusal !== null) throw new Error(`no candidates: ${candidates.refusal}`);
  const [first] = candidates.leads;
  return {
    ...candidates,
    lead: first!.lead,
    partners: first!.partners,
    partnerHalves: first!.partners.map(({ partner }) => `${partner.day} ${partner.slot}`),
  };
};

/** The hours a handyman works on a weekday, in place of the standing 09:00 to 18:00. */
const worksHours = (partyId: string, dayOfWeek: number, startTime: string, endTime: string) =>
  inFirst((scope) =>
    setStandingDay(
      scope,
      { partyId, dayOfWeek, startTime, endTime, isActive: true, by: BY },
      new Date(NOW.getTime() - 60_000),
    ),
  );

/** The days, and part of each, a tenant gave for their repair. */
const tenantGave = (jobId: string, days: Array<{ day: string; slot: 'am' | 'pm' | null }>) =>
  inFirst(async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ tenantPartyId: seeded.first.parties.customer, tenantDays: days })
      .where(eq(schema.jobs.id, jobId));
    await appendEvent(scope, {
      type: 'job.customer_timeframe_recorded',
      actor: BY,
      subjectId: jobId,
      payload: {},
      idempotencyKey: `test:tenant-days:${jobId}:${JSON.stringify(days)}`,
    });
  });

/** A late hand-back: a dropped claim that bars the handyman from new holds for seven days. */
const barred = async (partyId: string) => {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: [],
    minutes: 60,
  });
  await inFirst(async (scope) => {
    const id = randomUUID();
    const held = await holdSlot(
      scope,
      { jobId, contractorPartyId: partyId, day: '2026-11-26', slot: 'am', minutes: 60, by: BY },
      NOW,
    );
    await scope.tx.insert(schema.jobClaims).values({
      id,
      businessId: scope.businessId,
      jobId,
      status: 'dropped',
      day: '2026-11-26',
      slot: 'am',
      minutes: 60,
      contractorPartyId: partyId,
      claimedAt: NOW,
      bookingId: held.bookingId,
      openedAt: NOW,
      droppedAt: NOW,
      closedAt: NOW,
      barsUntil: new Date(NOW.getTime() + 7 * 86_400_000),
    });
    await appendEvent(scope, {
      type: 'job_claim.opened',
      actor: BY,
      subjectId: id,
      payload: { jobId, urgent: false, status: 'dropped' },
      idempotencyKey: `two-visits-test:late:${id}`,
    });
  });
};

describe('two visits', () => {
  it('offers no candidates while the switch is off, as team days alone do', async () => {
    await setting('allocation.team_days', 'only_when_needed');
    await vetted(['tiling'], LEAD_DAYS);
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId)).toEqual(refused('switch_off'));
  });

  it('offers the lead’s day and a half of the partner’s own when they share no day', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling'], LEAD_DAYS);
    const electrician = await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    const candidates = await found(jobId);

    expect(candidates.plan).toMatchObject({ leadPartyId: tiler, partnerPartyId: electrician });
    expect(candidates).toMatchObject({ certified: false, lead: { day: THURSDAY, slot: 'full_day' } });
    expect(candidates.partnerHalves).toContain(`${FRIDAY} am`);
  });

  it('offers the partner’s day before, as hours before the lead’s finish, when that is the only day they have', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [3]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    const candidates = await found(jobId);
    expect(candidates.partnerHalves.slice(0, 2)).toEqual([`${WEDNESDAY} am`, `${WEDNESDAY} pm`]);
    expect(candidates.partners[0]!.hoursFromLeadFinish).toBeLessThan(0);
  });

  it('leaves the job to a team day while the partner is free on a day the lead is', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    await vetted(['electrical']);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId)).toEqual(refused('team_day_open'));
  });

  it('is ruled out by a team day anywhere in the customer’s window, not only on the same day', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    // Free on Fridays only, which the lead, free every weekday, shares: Friday is a team day.
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId, { day: THURSDAY })).toEqual(refused('team_day_open'));
  });

  it('counts a team day only on the days the tenant gave, and places two visits on those', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [3, 4]);
    await vetted(['electrical'], [3, 5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    // Both share Wednesday, a team day, so with no days given Thursday is not two visits'.
    expect(await place(jobId)).toEqual(refused('team_day_open'));

    await tenantGave(jobId, [
      { day: THURSDAY, slot: null },
      { day: FRIDAY, slot: null },
    ]);

    // The tenant did not give Wednesday, so it is no team day of hers.
    expect((await found(jobId)).partnerHalves).toContain(`${FRIDAY} am`);
    // A day the tenant did not give is not bookable, whatever the diaries hold.
    expect(await place(jobId, { day: WEDNESDAY })).toEqual(refused('not_offered'));
  });

  it('offers the partner’s free half later in the week when the days between are not theirs', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [2]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect((await found(jobId)).partnerHalves[0]).toBe(`${TUESDAY_AFTER} am`);
  });

  it('offers nothing when the partner has no free half within a week of the lead’s day', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    const electrician = await vetted(['electrical'], [2]);
    // Their Tuesday the 13th is shut, and the next is 20 October, twelve days after Thursday the 8th.
    await closed(electrician, [TUESDAY_AFTER]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId)).toEqual(refused('no_partner_half'));
  });

  it('ends at the customer’s done-by date for both visits, the window’s two-day minimum included', async () => {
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

    // The partner's first day is Monday the 12th, after the Friday the customer asked for.
    await timeframe({ urgency: 'by_date', byDate: FRIDAY, label: 'invented deadline' });
    expect(await place(jobId)).toEqual(refused('no_partner_half'));

    // Wednesday is earlier than the window's two-day minimum reaches; the deadline ends it, Thursday is after.
    await timeframe({ urgency: 'by_date', byDate: WEDNESDAY, label: 'invented deadline' });
    expect(await place(jobId)).toEqual(refused('outside_window'));

    await timeframe(null);
    expect((await found(jobId)).partnerHalves[0]).toBe(`${MONDAY} am`);
  });

  it('reads each handyman’s real hours, not the standard day, for the finish and the start', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling'], [4]);
    const electrician = await vetted(['electrical'], [5]);
    // An 08:00 to 17:00 Thursday is a morning from 08:00 and an afternoon from 12:00, so five hours of tiling
    // end at 13:00, not the standard 15:00: Friday's 14:00 afternoon is 25 hours on and is taken.
    await worksHours(tiler, 4, '08:00', '17:00');
    await worksHours(electrician, 5, '12:00', '16:00');
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_floors'] });

    const placed = await found(jobId);

    expect(placed.lead.start.toISOString()).toBe('2026-10-08T07:00:00.000Z');
    expect(placed.lead.finish.toISOString()).toBe('2026-10-08T12:00:00.000Z');
    expect(placed.partnerHalves).toContain(`${FRIDAY} pm`);
    // The partner works Friday from 12:00 to 16:00 local, so their hour's work opens at 12:00 local (11:00Z),
    // not the standard 14:00: 23 hours after the lead's 12:00Z finish.
    const friday = placed.partners.find(({ partner }) => partner.slot === 'pm' && partner.day === FRIDAY)!;
    expect(friday.partner.start.toISOString()).toBe('2026-10-09T11:00:00.000Z');
    expect(friday.partner.finish.toISOString()).toBe('2026-10-09T12:00:00.000Z');
    expect(friday.hoursFromLeadFinish).toBe(23);
  });

  it('tries every part of the day the lead may take for the part sold, and none for a part it has not', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5]);
    // A lead who works Thursday afternoons only: the customer's whole day holds the lead's afternoon.
    await worksHours(tiler, 4, '14:00', '18:00');
    const jobId = await twoLineJob(
      { category: 'tiling', subcategories: ['tile_repairs'] },
      { category: 'electrical_minor', subcategories: [] },
      180,
    );

    expect((await found(jobId)).lead).toMatchObject({ day: THURSDAY, slot: 'pm' });
    // A morning the customer agreed is not one the lead has.
    expect(await place(jobId, { sold: 'am', minutes: 240 })).toEqual(refused('no_lead_half'));
  });

  it('offers no half of a lead barred after a late hand-back', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });
    expect((await found(jobId)).lead).toMatchObject({ day: THURSDAY });

    await barred(tiler);

    expect(await place(jobId)).toEqual(refused('no_lead_half'));
  });

  it('reads the tenant’s recorded halves as they are: a morning given is a morning taken, never the day', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob(
      { category: 'tiling', subcategories: ['tile_repairs'] },
      { category: 'electrical_minor', subcategories: [] },
      180,
    );

    // Two separate mornings for a whole-day sale: both visits fit them, so they are booked.
    await tenantGave(jobId, [
      { day: THURSDAY, slot: 'am' },
      { day: FRIDAY, slot: 'am' },
    ]);
    const mornings = await found(jobId);
    expect(mornings.lead).toMatchObject({ day: THURSDAY, slot: 'am' });
    expect(mornings.partnerHalves).toEqual([`${FRIDAY} am`]);
    // Thursday afternoon alone: the lead's work is a half, so it takes that half, not the morning.
    await tenantGave(jobId, [
      { day: THURSDAY, slot: 'pm' },
      { day: FRIDAY, slot: null },
    ]);
    expect((await found(jobId)).lead).toMatchObject({ day: THURSDAY, slot: 'pm' });
    // Thursday morning alone but more than a half's work: the whole day is not the tenant's to give.
    const long = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });
    await tenantGave(long, [
      { day: THURSDAY, slot: 'am' },
      { day: FRIDAY, slot: null },
    ]);
    expect(await place(long)).toEqual(refused('not_offered'));
  });

  it('gives the lead the half the customer agreed and only whole or half parts the lead has open', () => {
    expect(leadHalvesFor('full_day', 180, ['pm'])).toEqual(['pm']);
    expect(leadHalvesFor('full_day', 180, ['am', 'pm'])).toEqual(['am', 'pm']);
    expect(leadHalvesFor('full_day', 180, [])).toEqual([]);
    expect(leadHalvesFor('pm', 120, ['am'])).toEqual([]);
    expect(leadHalvesFor('pm', 120, ['am', 'pm'])).toEqual(['pm']);
    expect(leadHalvesFor('full_day', 300, ['am', 'pm'])).toEqual([]);
    expect(leadHalvesFor('full_day', 300, ['full_day'])).toEqual(['full_day']);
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

  it('keeps on the claim the eligibility it started with: Pick a Day yes, an emergency’s any-day booking no', async () => {
    await vetted(['tiling'], [4]);
    const claimOf = async (anyDay: boolean) => {
      const jobId = await addTestJob(t.db, seeded.first, {
        customerPartyId: seeded.first.parties.customer,
        skills: [],
        minutes: 60,
        postcode: 'NG1 1AA',
      });
      await inFirst((scope) =>
        draftTestQuote(
          scope,
          jobId,
          [{ title: 'Tile a splashback', category: 'tiling', pricePence: 20_000, minutes: 60 }],
          NOW,
        ),
      );
      await inFirst((scope) => overrideInstantPrice(scope, { jobId, instant: true, by: BY }, NOW));
      const { claimId } = await inFirst((scope) =>
        startInstantBooking(
          scope,
          { jobId, day: THURSDAY, slot: 'am', by: BY, minutes: 60, holdMinutes: 60, anyDay },
          NOW,
        ),
      );
      const [claim] = await inFirst((scope) =>
        scope.tx.select().from(schema.jobClaims).where(eq(schema.jobClaims.id, claimId)),
      );
      return claim!;
    };

    expect(await claimOf(false)).toMatchObject({ twoVisitsSold: true });
    expect(await claimOf(true)).toMatchObject({ twoVisitsSold: false });
  });
});
