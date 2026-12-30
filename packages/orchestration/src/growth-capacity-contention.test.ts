/**
 * Intent: HAO-1300's captain-chosen "require room when the draft is saved". A booking, a blocked date, a
 * diary setting or a change to who may take work that is still uncommitted when the weekly run starts to
 * save holds the draft back until it commits, and the draft is then judged against the diary as it stands
 * then, at the time the locks were got: a last opening taken in that gap, or a day gone by, means nothing
 * is saved. A run with nothing to save waits for none of them. A real PostgreSQL, since PGlite has one
 * connection and cannot make two sessions wait.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { partyActor, systemActor, type GrowthDrafter } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { setOffers } from '@handy-os/quoting';
import {
  addDays,
  blockDate,
  bookDueHomeVisits,
  bookHomeVisit,
  planHomeVisits,
  lockDiary,
  recordImportedBooking,
  setAvailabilitySetting,
  setStandingDay,
  ukDay,
  unblockDate,
  weekdayOf,
} from '@handy-os/scheduling';
import {
  correctLetRooms,
  lapseGrowthDrafts,
  readGrowth,
  runGrowthWeek,
  setContractorProfile,
  setHomeFacts,
  setGrowthDrafting,
  vetHandyman,
} from './index';
import { addTestHandyman, addTestJob, TEST_CENTRE } from './testing';

const MONDAY = new Date('2026-12-14T07:00:00Z');
const by = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await realPostgres('growth_capacity');
  seeded = await seedTestBusinesses(t.db);
}, 300_000);
afterAll(async () => t?.close());
// Each case starts with no draft waiting and a run of its own, so none leans on what an earlier one saved.
beforeEach(async () => {
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, (scope) =>
      lapseGrowthDrafts(scope, new Date(MONDAY.getTime() + 900 * 86_400_000)),
    );
});
const vouchedBefore = new Set<string>();
let wakes = 0;
const nextRun = () => `${ukDay(MONDAY)}#${++wakes}`;

const drafter: GrowthDrafter = {
  draftPage: async (brief) => ({ lead: [brief.jobs[0]!] }),
  draftOffer: async () => null,
};
const nothing: GrowthDrafter = { draftPage: async () => null, draftOffer: async () => null };

/** A diary with one open day, `offset` days after the Monday (a weekday), and growth drafting on. Returns that day. */
async function oneOpenDay(business: SeededBusinesses['first'], offset: number): Promise<string> {
  const open = addDays(ukDay(MONDAY), offset);
  await withBusiness(t.db, business, async (scope) => {
    // A weekday is vouched once at an instant: the same instant again is the same event.
    for (const dayOfWeek of vouchedBefore.has(business.businessId) ? [] : [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        {
          partyId: business.parties.contractor,
          dayOfWeek,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          by: partyActor(business.parties.owner),
        },
        MONDAY,
      );
    await setOffers(scope, { offers: [] }, by);
    await setGrowthDrafting(scope, true, partyActor(business.parties.owner), MONDAY);
    vouchedBefore.add(business.businessId);
    // An earlier case may have shut this day.
    await unblockDate(scope, { day: open, by }, MONDAY);
    for (let n = 0; n < 28; n++) {
      const day = addDays(ukDay(MONDAY), n);
      if (day !== open) await blockDate(scope, { day, by }, MONDAY);
    }
  });
  const { room } = await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY));
  expect(room.some((row) => row.freeDays > 0)).toBe(true);
  return open;
}

const WAIT_MS = 20_000;

/** The backend of the transaction a test leaves open, so the run is seen waiting on that one and no other. */
async function holdUncommitted(
  business: SeededBusinesses['first'],
  capacityWrite: (scope: BusinessScope) => Promise<void>,
  afterRelease?: (scope: BusinessScope) => Promise<void>,
) {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  let written!: (pid: number) => void;
  const ready = new Promise<number>((resolve) => (written = resolve));
  const writer = withBusiness(t.db, business, async (scope) => {
    await capacityWrite(scope);
    const result = (await scope.tx.execute(sql`select pg_backend_pid() as pid`)) as unknown as {
      rows: { pid: number }[];
    };
    const [row] = result.rows;
    written(row!.pid);
    await hold;
    await afterRelease?.(scope);
  });
  // A writer that fails before it is ready settles `ready` through the race, and the test sees its error.
  const writerPid = await Promise.race([ready, writer.then(() => Promise.reject(new Error('writer ended')))]);
  return { writerPid, release, writer };
}

const waitingOn = async (pid: number) => {
  const [row] = await t.admin<{ n: number }>(
    'select count(*)::integer as n from pg_stat_activity where datname = current_database() and $1 = any(pg_blocking_pids(pid))',
    [pid],
  );
  return row!.n;
};

/**
 * Runs `capacityWrite` in a transaction left open, starts the week's run, waits (bounded) until a session
 * is blocked by that very transaction, then lets it commit. Both are always settled, whatever fails.
 */
async function runWhileUncommitted(
  business: SeededBusinesses['first'],
  capacityWrite: (scope: BusinessScope) => Promise<void>,
  clock?: () => Date,
  beforeRelease?: () => void,
  afterRelease?: (scope: BusinessScope) => Promise<void>,
) {
  const runOn = nextRun();
  const { writerPid, release, writer } = await holdUncommitted(business, capacityWrite, afterRelease);
  let asked = 0;
  const week = runGrowthWeek(t.db, business, {
    now: MONDAY,
    runOn,
    clock,
    drafter: {
      ...drafter,
      draftPage: async (brief) => {
        asked += 1;
        return drafter.draftPage(brief);
      },
    },
  });
  try {
    await expect.poll(() => waitingOn(writerPid), { timeout: WAIT_MS, interval: 100 }).toBeGreaterThan(0);
  } finally {
    beforeRelease?.();
    release();
    await Promise.allSettled([writer, week]);
  }
  await writer;
  return { report: await week, asked };
}

/** A run that must finish while a capacity write stays uncommitted: it takes none of the locks that write holds. */
async function runBesideUncommitted(
  business: SeededBusinesses['first'],
  capacityWrite: (scope: BusinessScope) => Promise<void>,
  using: GrowthDrafter,
  runOn: string,
) {
  const { release, writer } = await holdUncommitted(business, capacityWrite);
  const week = runGrowthWeek(t.db, business, { now: MONDAY, runOn, drafter: using });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      week,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the run waited on a capacity lock')), WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    // Whatever the outcome, the writer commits and both transactions end before the next case begins.
    release();
    await Promise.allSettled([writer, week]);
  }
}

const waitingDrafts = async (business: SeededBusinesses['first']) =>
  (
    await t.admin<{ n: number }>(
      `select count(*)::int as n from growth_drafts where business_id = $1 and state = 'waiting'`,
      [business.businessId],
    )
  )[0]!.n;

describe('a draft is saved only for room that stands when it is saved', () => {
  it('saves the draft when nothing changes', async () => {
    const business = seeded.first;
    await oneOpenDay(business, 2);
    const before = await waitingDrafts(business);
    const report = await runGrowthWeek(t.db, business, { now: MONDAY, runOn: nextRun(), drafter });
    expect(report.drafted.map((d) => d.kind)).toEqual(['page']);
    expect(await waitingDrafts(business)).toBe(before + 1);
  });

  it('saves nothing when the last open day is blocked while the run waits to save', async () => {
    const business = seeded.second;
    const open = await oneOpenDay(business, 3);
    // The seed's own draft already waits; the run must add none.
    const before = await waitingDrafts(business);
    const { report, asked } = await runWhileUncommitted(business, async (scope) => {
      await blockDate(scope, { day: open, by }, MONDAY);
    });
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });

  it('saves nothing when the last open day is booked while the run waits to save', async () => {
    const business = seeded.first;
    const open = await oneOpenDay(business, 4);
    const before = await waitingDrafts(business);
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['plumbing'],
    });
    const { report, asked } = await runWhileUncommitted(business, async (scope) => {
      await recordImportedBooking(
        scope,
        {
          jobId,
          contractorPartyId: business.parties.contractor,
          days: [open],
          slot: 'full_day',
          minutes: 480,
          by,
        },
        MONDAY,
      );
    });
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });

  it('saves nothing when a diary setting that takes the last room away is changed while the run waits to save', async () => {
    const business = seeded.second;
    const open = await oneOpenDay(business, 8);
    // Each half keeps 135 minutes booked and the 45-minute gap: 60 minutes free, exactly a visit.
    for (const slot of ['am', 'pm'] as const) {
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        skills: ['plumbing'],
      });
      await withBusiness(t.db, business, (scope) =>
        recordImportedBooking(
          scope,
          { jobId, contractorPartyId: business.parties.contractor, days: [open], slot, minutes: 135, by },
          MONDAY,
        ),
      );
    }
    const standing = (await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY))).room;
    expect(standing.some((row) => row.freeDays === 1)).toBe(true);
    const before = await waitingDrafts(business);
    const { report, asked } = await runWhileUncommitted(business, async (scope) => {
      await setAvailabilitySetting(scope, 'scheduling.between_jobs_minutes', 60, by);
    });
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });

  it('saves nothing when the trade is taken off the only handyman while the run waits to save', async () => {
    const business = seeded.first;
    await oneOpenDay(business, 9);
    const before = await waitingDrafts(business);
    const { report, asked } = await runWhileUncommitted(business, async (scope) => {
      await setContractorProfile(
        scope,
        {
          partyId: business.parties.contractor,
          skills: ['painting'],
          base: TEST_CENTRE,
          radiusMiles: 10,
          by,
        },
        MONDAY,
      );
    });
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });

  it('saves nothing when a booked home visit is made longer by its home’s let-room count while the run waits to save', async () => {
    const business = seeded.first;
    const open = await oneOpenDay(business, 17);
    const writing = { by, createdFrom: 'staff' as const };
    const propertyId = await withBusiness(t.db, business, async (scope) => {
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: '+447700900971',
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '971 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
      await correctLetRooms(scope, { propertyId: home.propertyId, letRooms: 1, by }, MONDAY);
      const visitId = randomUUID();
      await scope.tx.insert(schema.homeVisits).values({
        id: visitId,
        businessId: scope.businessId,
        landlordId: landlord.landlordId,
        propertyId: home.propertyId,
        status: 'booked',
        dueOn: open,
        day: open,
        slot: 'am',
        contractorPartyId: business.parties.contractor,
        bookedBy: by,
        bookedAt: MONDAY,
        bookingNo: 1,
      });
      await appendEvent(scope, {
        type: 'home_visit.booked',
        actor: by,
        subjectId: visitId,
        payload: { contractorPartyId: business.parties.contractor, day: open, slot: 'am', bookingNo: 1 },
        idempotencyKey: `contention-visit:${visitId}`,
        occurredAt: MONDAY,
      });
      return home.propertyId;
    });
    // The afternoon is full, and the booked 120-minute visit leaves the morning 75 free minutes after its gap.
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['plumbing'],
    });
    await withBusiness(t.db, business, (scope) =>
      recordImportedBooking(
        scope,
        { jobId, contractorPartyId: business.parties.contractor, days: [open], slot: 'pm', minutes: 195, by },
        MONDAY,
      ),
    );
    const standing = (await withBusiness(t.db, business, (scope) => readGrowth(scope, MONDAY))).room;
    expect(standing.some((row) => row.freeDays === 1)).toBe(true);
    const before = await waitingDrafts(business);
    const { report, asked } = await runWhileUncommitted(business, async (scope) => {
      // Three let rooms make the visit 140 minutes: the morning keeps 55 free, short of a half-day's 60.
      await correctLetRooms(scope, { propertyId, letRooms: 3, by }, MONDAY);
    });
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });

  it('holds the diary of a handyman who is cleared between the plan and the save, not only those cleared at the plan', async () => {
    const business = seeded.second;
    await oneOpenDay(business, 22);
    const clearedAt = new Date(MONDAY.getTime() + 3600_000);
    const newcomer = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      base: TEST_CENTRE,
      now: clearedAt,
    });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(scope, { partyId: newcomer, approved: true, insuredUntil: '2027-12-31', by }, clearedAt),
    );
    const before = await waitingDrafts(business);
    try {
      // The newcomer is not cleared at the instant the run was planned, and is by the time the locks are held.
      const { asked, report } = await runWhileUncommitted(
        business,
        (scope) => lockDiary(scope, newcomer),
        () => clearedAt,
      );
      expect(asked).toBe(1);
      expect(report.drafted.map((d) => d.kind)).toEqual(['page']);
      expect(await waitingDrafts(business)).toBe(before + 1);
    } finally {
      await withBusiness(t.db, business, (scope) =>
        vetHandyman(
          scope,
          { partyId: newcomer, approved: false, insuredUntil: null, by },
          new Date(clearedAt.getTime() + 60_000),
        ),
      );
    }
  });

  it('takes diaries in id order beside a writer that holds a lower one and then wants a higher one, when the clock admits the lower after the plan', async () => {
    const business = seeded.second;
    await oneOpenDay(business, 22);
    const clearedAt = new Date(MONDAY.getTime() + 3600_000);
    const first = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      base: TEST_CENTRE,
      now: clearedAt,
    });
    const second = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      base: TEST_CENTRE,
      now: clearedAt,
    });
    const [low, high] = [first, second].sort() as [string, string];
    const added = [low, high];
    // The higher diary is cleared at the plan's own clock; the lower one only by the time the locks are held.
    await withBusiness(t.db, business, async (scope) => {
      await vetHandyman(scope, { partyId: high, approved: true, insuredUntil: '2027-12-31', by }, MONDAY);
      await vetHandyman(scope, { partyId: low, approved: true, insuredUntil: '2027-12-31', by }, clearedAt);
    });
    const before = await waitingDrafts(business);
    try {
      let reads = 0;
      const { asked, report } = await runWhileUncommitted(
        business,
        (scope) => lockDiary(scope, low),
        () => (reads++ === 0 ? MONDAY : clearedAt),
        undefined,
        (scope) => lockDiary(scope, high),
      );
      expect(asked).toBe(1);
      expect(report.drafted.map((d) => d.kind)).toEqual(['page']);
      expect(await waitingDrafts(business)).toBe(before + 1);
    } finally {
      await withBusiness(t.db, business, async (scope) => {
        for (const partyId of added)
          await vetHandyman(
            scope,
            { partyId, approved: false, insuredUntil: null, by },
            new Date(clearedAt.getTime() + 60_000),
          );
      });
    }
  });

  it('books a due home visit beside the growth save and a direct booking of the same visit, with no deadlock and the last visitor still preferred', async () => {
    const business = seeded.second;
    const open = await oneOpenDay(business, 4);
    const now = MONDAY;
    const first = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      base: TEST_CENTRE,
      now: MONDAY,
      days: [],
    });
    const second = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      base: TEST_CENTRE,
      now: MONDAY,
      days: [],
    });
    const [low, high] = [first, second].sort() as [string, string];
    const added = [low, high];
    await withBusiness(t.db, business, async (scope) => {
      for (const partyId of added)
        await vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-12-31', by }, MONDAY);
      // The lower one has days to give; the higher one is the last visitor, so it is tried first and has none.
      await setStandingDay(
        scope,
        {
          partyId: low,
          dayOfWeek: weekdayOf(open),
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          by,
        },
        MONDAY,
      );
    });
    const writing = { by, createdFrom: 'staff' as const };
    const { landlordId, propertyId } = await withBusiness(t.db, business, async (scope) => {
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: '+447700900973',
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '973 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
      const doneId = randomUUID();
      await scope.tx.insert(schema.homeVisits).values({
        id: doneId,
        businessId: scope.businessId,
        landlordId: landlord.landlordId,
        propertyId: home.propertyId,
        status: 'done',
        dueOn: ukDay(MONDAY),
        day: ukDay(MONDAY),
        slot: 'am',
        contractorPartyId: high,
        bookedBy: by,
        bookedAt: MONDAY,
        bookingNo: 1,
        startedAt: MONDAY,
        finishedAt: new Date(MONDAY.getTime() + 3600_000),
        finishedBy: high,
      });
      await appendEvent(scope, {
        type: 'home_visit.booked',
        actor: by,
        subjectId: doneId,
        payload: { contractorPartyId: high, day: ukDay(MONDAY), slot: 'am', bookingNo: 1 },
        idempotencyKey: `contention-visit:${doneId}`,
        occurredAt: MONDAY,
      });
      return { landlordId: landlord.landlordId, propertyId: home.propertyId };
    });
    const plan = createFakePaymentProvider({ now: () => MONDAY });
    await joinedPlan(t.db, business, { landlordId, propertyIds: [propertyId], at: MONDAY, provider: plan });
    await withBusiness(t.db, business, (scope) => planHomeVisits(scope, by, now));
    const [planned] = await t.admin<{ id: string }>(
      "select id from home_visits where business_id = $1 and property_id = $2 and status = 'planned'",
      [business.businessId, propertyId],
    );
    const before = await waitingDrafts(business);
    // An uncommitted writer holds the preferred visitor's diary, so the visit waits on it.
    const { writerPid, release, writer } = await holdUncommitted(business, (scope) => lockDiary(scope, high));
    const batch = withBusiness(t.db, business, (scope) => bookDueHomeVisits(scope, now));
    let week: ReturnType<typeof runGrowthWeek> | undefined;
    let direct: Promise<void> | undefined;
    try {
      await expect.poll(() => waitingOn(writerPid), { timeout: WAIT_MS, interval: 100 }).toBeGreaterThan(0);
      week = runGrowthWeek(t.db, business, { now: MONDAY, runOn: nextRun(), drafter });
      direct = withBusiness(t.db, business, (scope) =>
        bookHomeVisit(scope, { visitId: planned!.id, day: open, slot: 'am', by }, now),
      );
      // The week and the direct booking wait behind the batch, which holds the business lock and the visit's turn.
      await expect
        .poll(
          async () =>
            (
              await t.admin<{ n: number }>(
                "select count(*)::integer as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
              )
            )[0]!.n,
          { timeout: WAIT_MS, interval: 100 },
        )
        .toBeGreaterThanOrEqual(3);
    } finally {
      release();
      await Promise.allSettled([writer, batch, week, direct]);
    }
    // None was chosen as a deadlock victim: each ended without an error.
    await writer;
    expect(await batch).toBe(1);
    await direct;
    const done = await week!;
    expect(done.drafted.map((d) => d.kind)).toEqual(['page']);
    expect(await waitingDrafts(business)).toBe(before + 1);
    const visits = await t.admin<{ contractor_party_id: string; day: string; booking_no: number }>(
      "select contractor_party_id, day::text as day, booking_no from home_visits where business_id = $1 and property_id = $2 and status = 'booked'",
      [business.businessId, propertyId],
    );
    // The last visitor has no day to give, so the visit goes to another handyman with room, once.
    expect(visits).toEqual([{ contractor_party_id: expect.any(String), day: open, booking_no: 1 }]);
    expect(visits[0]!.contractor_party_id).not.toBe(high);
    await withBusiness(t.db, business, async (scope) => {
      for (const partyId of added)
        await vetHandyman(
          scope,
          { partyId, approved: false, insuredUntil: null, by },
          new Date(MONDAY.getTime() + 60_000),
        );
    });
  });

  it('judges the booking cutoff at the time the waited-for locks are held, not before the wait', async () => {
    const business = seeded.first;
    await oneOpenDay(business, 0);
    const before = await waitingDrafts(business);
    // The clock reads the morning while the run waits on a diary lock, and after the cutoff once it is released.
    const early = new Date(`${ukDay(MONDAY)}T09:00:00Z`);
    const late = new Date(`${ukDay(MONDAY)}T16:00:00Z`);
    let released = false;
    const { report, asked } = await runWhileUncommitted(
      business,
      (scope) => lockDiary(scope, business.parties.contractor),
      () => (released ? late : early),
      () => {
        released = true;
      },
    );
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });

  it('keeps a let-room correction a stale full-form home edit would write back over', async () => {
    const business = seeded.second;
    await oneOpenDay(business, 23);
    const writing = { by, createdFrom: 'staff' as const };
    const { landlordId, propertyId } = await withBusiness(t.db, business, async (scope) => {
      const landlord = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: '+447700900972',
        kind: 'landlord',
      });
      const home = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '972 Test Road, Beeston, NG9 2AB',
        tenants: [],
      });
      await correctLetRooms(scope, { propertyId: home.propertyId, letRooms: 3, by }, MONDAY);
      return { landlordId: landlord.landlordId, propertyId: home.propertyId };
    });
    const plan = createFakePaymentProvider({ now: () => MONDAY });
    await joinedPlan(t.db, business, { landlordId, propertyIds: [propertyId], at: MONDAY, provider: plan });
    // Another transaction corrects the count to one while a stale full-form save is in hand: the save must
    // not write three back over it, so the correction survives.
    const { writerPid, release, writer } = await holdUncommitted(business, (scope) =>
      correctLetRooms(scope, { propertyId, letRooms: 1, by }, new Date(MONDAY.getTime() + 1000)),
    );
    const stale = withBusiness(t.db, business, (scope) =>
      setHomeFacts(
        scope,
        { landlordId, propertyId, bedrooms: 2, letRooms: 3, noGas: false, dwellingType: null, by },
        MONDAY,
      ),
    );
    try {
      await expect.poll(() => waitingOn(writerPid), { timeout: WAIT_MS, interval: 100 }).toBeGreaterThan(0);
    } finally {
      release();
      await Promise.allSettled([writer, stale]);
    }
    // Both writes completed: a form that failed to save cannot pass for one that did not overwrite.
    await expect(writer).resolves.toBeUndefined();
    await stale;
    const [row] = await t.admin<{ let_rooms: number | null; bedrooms: number | null }>(
      'select let_rooms, bedrooms from properties where business_id = $1 and id = $2',
      [business.businessId, propertyId],
    );
    expect(row).toEqual({ let_rooms: 1, bedrooms: 2 });
  });

  it('judges the booking cutoff at the time it holds the locks, not at the time it started', async () => {
    const business = seeded.second;
    await oneOpenDay(business, 0);
    const before = await waitingDrafts(business);
    // The morning is open when the run begins and its half-day is closed to booking once the locks are held.
    const later = new Date(`${ukDay(MONDAY)}T16:00:00Z`);
    const report = await runGrowthWeek(t.db, business, {
      now: MONDAY,
      runOn: nextRun(),
      drafter,
      clock: () => later,
    });
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });
});

describe('a run with nothing to save takes no diary lock', () => {
  const hold = async (scope: BusinessScope) => {
    await blockDate(scope, { day: addDays(ukDay(MONDAY), 16), by }, MONDAY);
  };

  it('ends beside an uncommitted block when the drafter wrote nothing', async () => {
    const business = seeded.second;
    await oneOpenDay(business, 15);
    const report = await runBesideUncommitted(business, hold, nothing, nextRun());
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: the drafter wrote nothing/);
  });

  it('ends beside an uncommitted block when the week’s drafts are already won', async () => {
    const business = seeded.first;
    await oneOpenDay(business, 10);
    const runOn = nextRun();
    const first = await runGrowthWeek(t.db, business, { now: MONDAY, runOn, drafter });
    expect(first.drafted.map((d) => d.kind)).toEqual(['page']);
    const report = await runBesideUncommitted(business, hold, drafter, runOn);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: already drafted this week/);
  });

  it('saves nothing when the only handyman’s vetting is withdrawn while the run waits to save', async () => {
    const business = seeded.second;
    await oneOpenDay(business, 16);
    const before = await waitingDrafts(business);
    const { report, asked } = await runWhileUncommitted(business, async (scope) => {
      await vetHandyman(
        scope,
        { partyId: business.parties.contractor, approved: false, insuredUntil: null, by },
        MONDAY,
      );
    });
    expect(asked).toBe(1);
    expect(report.drafted).toEqual([]);
    expect(report.skipped.join(' ')).toMatch(/page: no longer eligible when the words came back/);
    expect(await waitingDrafts(business)).toBe(before);
  });
});
