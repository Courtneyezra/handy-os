/**
 * Intent (HAO-876 Part 4, the captain's Approve and build; the review's reduced scope): `placeTwoVisits`
 * answers whether a job no single handyman can do, and no team day serves, is bookable as two visits on
 * two days in the part of the day the customer agreed, and how: the lead's half, the partner's day and
 * half, the order, and a drying wait of at least the time the work needs, all read from each handyman's
 * real hours. Nothing books, quotes or offers it yet, and it is switched off until the captain turns it
 * on. Invented handymen, jobs and places; a tiler or plasterer and an electrician.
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
import { confirmBooking, holdSlot, setStandingDay, setTypedDay } from '@handy-os/scheduling';
import { eq } from 'drizzle-orm';
import { startInstantBooking, vetHandyman } from './picks';
import { leadHalvesFor, placeTwoVisits, twoVisitsSold } from './two-visits';
import { setAllocationSetting } from './settings';
import { addTestHandyman, addTestJob, milesNorth } from './testing';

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
    placeTwoVisits(scope, jobId, { day: THURSDAY, sold: 'full_day', minutes: 360, ...at }, NOW),
  );

const booked = async (jobId: string, at?: Parameters<typeof place>[1]) => {
  const placed = await place(jobId, at);
  if (!placed.bookable) throw new Error(`not bookable: ${placed.reason}`);
  return placed;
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

/** A recorded task of the job, for a trade. */
const taskOf = (jobId: string, trade: string) =>
  inFirst(async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.tasks).values({
      id,
      businessId: scope.businessId,
      jobId,
      title: `Invented ${trade} task`,
      trade,
      requiredSkills: [],
      capability: 'human',
      estimatedMinutes: 60,
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor: BY,
      subjectId: id,
      payload: { jobId },
      idempotencyKey: `two-visits-test:task:${id}`,
      jobId,
    });
    return id;
  });

/** `taskId` cannot start until `dependsOnTaskId` is done. */
const dependsOn = (jobId: string, taskId: string, dependsOnTaskId: string) =>
  inFirst(async (scope) => {
    const id = randomUUID();
    await scope.tx
      .insert(schema.taskDependencies)
      .values({ id, businessId: scope.businessId, taskId, dependsOnTaskId });
    await appendEvent(scope, {
      type: 'task.dependency_added',
      actor: BY,
      subjectId: id,
      payload: { taskId, dependsOnTaskId },
      idempotencyKey: `two-visits-test:dependency:${id}`,
      jobId,
    });
  });

describe('two visits', () => {
  it('places nothing while the switch is off, as team days alone do', async () => {
    await setting('allocation.team_days', 'only_when_needed');
    await vetted(['tiling'], LEAD_DAYS);
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId)).toEqual({ bookable: false, reason: 'switch_off' });
  });

  it('puts the lead on the day and the partner on a half of their own when they share no day', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling'], LEAD_DAYS);
    const electrician = await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    const placed = await booked(jobId);

    expect(placed.plan).toMatchObject({ leadPartyId: tiler, partnerPartyId: electrician });
    expect(placed).toMatchObject({
      first: 'lead',
      lead: { day: THURSDAY, slot: 'full_day' },
      partner: { day: FRIDAY, slot: 'am' },
    });
  });

  it('puts the partner on the day before when nothing needs to dry and that is the only day they have', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [3]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await booked(jobId)).toMatchObject({ first: 'partner', partner: { day: WEDNESDAY } });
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

    expect(await booked(jobId)).toMatchObject({ partner: { day: TUESDAY_AFTER } });
  });

  it('leaves the job to a team day while the partner is free on a day the lead is', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    await vetted(['electrical']);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId)).toEqual({ bookable: false, reason: 'team_day_open' });
  });

  it('is ruled out by a team day anywhere in the customer’s window, not only on the same day', async () => {
    await twoVisitsOn();
    await vetted(['tiling']);
    // Free on Fridays only, which the lead, free every weekday, shares: Friday is a team day.
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId, { day: THURSDAY })).toEqual({ bookable: false, reason: 'team_day_open' });
  });

  it('counts a team day only on the days the tenant gave, and places two visits on those', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [3, 4]);
    await vetted(['electrical'], [3, 5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    // Both share Wednesday, a team day, so with no days given Thursday is not two visits'.
    expect(await place(jobId)).toEqual({ bookable: false, reason: 'team_day_open' });

    await tenantGave(jobId, [
      { day: THURSDAY, slot: null },
      { day: FRIDAY, slot: null },
    ]);

    // The tenant did not give Wednesday, so it is no team day of hers.
    expect(await booked(jobId)).toMatchObject({ lead: { day: THURSDAY }, partner: { day: FRIDAY } });
    // A day the tenant did not give is not bookable, whatever the diaries hold.
    expect(await place(jobId, { day: WEDNESDAY })).toEqual({ bookable: false, reason: 'not_offered' });
  });

  it('takes the partner’s first free half later in the week when the days between are not theirs', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [2]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await booked(jobId)).toMatchObject({ partner: { day: TUESDAY_AFTER, slot: 'am' } });
  });

  it('places nothing when the partner has no free half within a week of the lead’s day', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    const electrician = await vetted(['electrical'], [2]);
    // Their Tuesday the 13th is shut, and the next is 20 October, twelve days after Thursday the 8th.
    await closed(electrician, [TUESDAY_AFTER]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId)).toEqual({ bookable: false, reason: 'no_partner_half' });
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
    expect(await place(jobId)).toEqual({ bookable: false, reason: 'no_partner_half' });

    // Wednesday is earlier than the window's two-day minimum reaches; the deadline ends it, Thursday is after.
    await timeframe({ urgency: 'by_date', byDate: WEDNESDAY, label: 'invented deadline' });
    expect(await place(jobId)).toEqual({ bookable: false, reason: 'outside_window' });

    await timeframe(null);
    expect(await booked(jobId)).toMatchObject({ partner: { day: MONDAY } });
  });

  it('waits the hours a skim coat needs to dry from the lead’s finish before the partner’s visit', async () => {
    await twoVisitsOn();
    await vetted(['plastering'], [4]);
    await vetted(['electrical'], [1, 5]);
    const jobId = await twoLineJob({ category: 'plastering', subcategories: ['plaster_skim'] });

    // A skim dries 72 hours: Thursday's five hours end at 15:00, so Friday is too soon and Monday 09:00 is 90 hours on.
    const placed = await booked(jobId);

    expect(placed).toMatchObject({ first: 'lead', partner: { day: MONDAY, slot: 'am' } });
    expect(placed.waitHours).toBeGreaterThanOrEqual(72);
  });

  it('counts the drying wait from where the lead’s work really ends, lunch hour and all', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5, 1]);
    // Tile adhesive dries 24 hours. Thursday's five hours from 09:00 end at 15:00, after the 13:00 to 14:00
    // lunch gap, so Friday's 14:00 afternoon is only 23 hours on and Monday is the first half that waits enough.
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_floors'] });

    const placed = await booked(jobId);

    expect(placed).toMatchObject({ partner: { day: MONDAY, slot: 'am' } });
    expect(placed.waitHours).toBeGreaterThanOrEqual(24);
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

    const placed = await booked(jobId);

    expect(placed).toMatchObject({ partner: { day: FRIDAY, slot: 'pm' } });
    expect(placed.waitHours).toBeCloseTo(25, 5);
  });

  it('reads each handyman’s real hours, not the standard day, for the finish and the start', async () => {
    await twoVisitsOn();
    const tiler = await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5]);
    // An 08:00 to 17:00 Thursday is a morning from 08:00 and an afternoon from 12:00, so five hours of tiling
    // end at 13:00, not the standard 15:00: Friday's 14:00 afternoon is 25 hours on and is taken.
    await worksHours(tiler, 4, '08:00', '17:00');
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_floors'] });

    const placed = await booked(jobId);

    expect(placed.lead.start.toISOString()).toBe('2026-10-08T07:00:00.000Z');
    expect(placed.lead.finish.toISOString()).toBe('2026-10-08T12:00:00.000Z');
    expect(placed).toMatchObject({ partner: { day: FRIDAY, slot: 'pm' } });
  });

  it('sends the partner first when their work must dry before the lead’s, done by the lead’s start', async () => {
    await twoVisitsOn();
    const electrician = await vetted(['electrical'], [4]);
    await vetted(['plastering'], [5]);
    const jobId = await twoLineJob(
      { category: 'electrical_minor', subcategories: [] },
      { category: 'plastering', subcategories: ['plaster_skim'] },
    );

    // A skim needs 72 hours before the electrician's 09:00 Thursday: the partner's Friday 9 October morning
    // ends in time for Thursday the 15th, and Friday 16 October is after the lead's day.
    const placed = await booked(jobId, { day: '2026-10-15' });

    expect(placed.plan.leadPartyId).toBe(electrician);
    expect(placed).toMatchObject({ first: 'partner', partner: { day: FRIDAY, slot: 'am' } });
    expect(placed.waitHours).toBeGreaterThanOrEqual(72);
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

    expect(await booked(jobId)).toMatchObject({ lead: { day: THURSDAY, slot: 'pm' } });
    // A morning the customer agreed is not one the lead has.
    expect(await place(jobId, { sold: 'am', minutes: 240 })).toEqual({
      bookable: false,
      reason: 'no_lead_half',
    });
  });

  it('tries the next lead when the first is barred after a late hand-back, and refuses when every lead is', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    const first = (await booked(jobId)).plan.leadPartyId;
    await barred(first);
    const next = await booked(jobId);

    expect(next.plan.leadPartyId).not.toBe(first);
    await barred(next.plan.leadPartyId);
    // The electrician could lead on a day of their own, but not on the Thursday the customer bought.
    expect(await place(jobId)).toMatchObject({ bookable: false });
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
    expect(await booked(jobId)).toMatchObject({
      lead: { day: THURSDAY, slot: 'am' },
      partner: { day: FRIDAY, slot: 'am' },
    });
    // Thursday afternoon alone: the lead's work is a half, so it takes that half, not the morning.
    await tenantGave(jobId, [
      { day: THURSDAY, slot: 'pm' },
      { day: FRIDAY, slot: null },
    ]);
    expect(await booked(jobId)).toMatchObject({ lead: { day: THURSDAY, slot: 'pm' } });
    // Thursday morning alone but more than a half's work: the whole day is not the tenant's to give.
    const long = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });
    await tenantGave(long, [
      { day: THURSDAY, slot: 'am' },
      { day: FRIDAY, slot: null },
    ]);
    expect(await place(long)).toEqual({ bookable: false, reason: 'not_offered' });
  });

  it('keeps a recorded task order between the visits, and refuses one it cannot place', async () => {
    await twoVisitsOn();
    await vetted(['tiling'], [4]);
    await vetted(['electrical'], [3, 5]);
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    // Nothing recorded: the partner's earlier day, Wednesday, goes first, the nearer-and-earlier of two.
    expect(await booked(jobId)).toMatchObject({ first: 'partner', partner: { day: WEDNESDAY } });

    // The wiring cannot be done until the tiling is: the partner comes after the lead.
    const tiling = await taskOf(jobId, 'tiling');
    const wiring = await taskOf(jobId, 'electrical');
    await dependsOn(jobId, wiring, tiling);
    expect(await booked(jobId)).toMatchObject({ first: 'lead', partner: { day: FRIDAY } });

    // And the tiling cannot start until the wiring is done: both ways, so no order can be kept.
    await dependsOn(jobId, tiling, wiring);
    expect(await place(jobId)).toEqual({ bookable: false, reason: 'dependency_unclear' });
  });

  it('offers the partner only halves the packer accepts: a day of work far away is no place for the visit', async () => {
    await twoVisitsOn();
    await setting('allocation.strategy', 'full_days');
    await vetted(['tiling'], [4]);
    const electrician = await vetted(['electrical'], [5]);
    // Friday holds two hours a morning and an afternoon, forty miles north: too far to drive between.
    for (const slot of ['am', 'pm'] as const) {
      const far = await addTestJob(t.db, seeded.first, {
        customerPartyId: seeded.first.parties.customer,
        skills: [],
        minutes: 120,
        location: milesNorth(40),
        postcode: 'S1 1AA',
      });
      await inFirst(async (scope) => {
        const id = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id,
          businessId: scope.businessId,
          jobId: far,
          contractorPartyId: electrician,
          offerId: null,
          role: 'lead',
          assignedAt: NOW,
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: BY,
          subjectId: id,
          payload: { jobId: far, contractorPartyId: electrician, role: 'lead' },
          idempotencyKey: `two-visits-test:assignment:${id}`,
          occurredAt: NOW,
          jobId: far,
          partyId: electrician,
        });
        const held = await holdSlot(
          scope,
          { jobId: far, contractorPartyId: electrician, day: FRIDAY, slot, minutes: 120, by: BY },
          NOW,
        );
        await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
      });
    }
    const jobId = await twoLineJob({ category: 'tiling', subcategories: ['tile_repairs'] });

    expect(await place(jobId)).toEqual({ bookable: false, reason: 'no_partner_half' });
  });

  it('never states a drying wait longer than the gap, when the partner’s half already holds work', async () => {
    await twoVisitsOn();
    const electrician = await vetted(['electrical'], [4]);
    await worksHours(electrician, 4, '10:00', '18:00');
    const plasterer = await vetted(['plastering'], [1]);
    const lead = '2026-10-15';
    const jobId = await twoLineJob(
      { category: 'electrical_minor', subcategories: [] },
      { category: 'plastering', subcategories: ['plaster_skim'] },
    );

    // A skim dries 72 hours: an empty Monday morning ends at 10:00 and the lead starts at 10:00 on Thursday.
    const empty = await booked(jobId, { day: lead });
    expect(empty).toMatchObject({ first: 'partner', partner: { day: '2026-10-12', slot: 'am' } });
    expect(empty.dryingHours).toBe(72);
    expect(empty.waitHours).toBe(72);

    // An hour of other work that morning can push the skim to 11:00: the gap would be 71 hours, so no.
    const other = await twoLineJob({ category: 'plastering', subcategories: ['plaster_patch'] });
    await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId: other, contractorPartyId: plasterer, day: '2026-10-12', slot: 'am', minutes: 60, by: BY },
        NOW,
      ),
    );
    expect(await place(jobId, { day: lead })).toEqual({ bookable: false, reason: 'no_partner_half' });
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
