/**
 * The one resolver, on a database: what the writers record is what the resolver reads, for the
 * business that wrote it and no other.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor, systemActor, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignRole, revokeRole } from '@handy-os/identity';
import { blockDate, setStandingDay, setTypedDay, setTypedEvening, unblockDate } from './availability';
import { setAvailabilitySetting } from './availability-settings';
import { quoteDiary } from './quote-diary';
import { capacityOverDays, dayCapacity, isEngaged, standingWeek } from './resolver';

let t: TestDatabase;
let seeded: SeededBusinesses;
let by: Actor;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  by = partyActor(seeded.first.parties.operator);
});
afterAll(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. */
const NOW = new Date('2026-10-06T09:00:00Z');
const TEST = systemActor('test');

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

/** A new handyman in a business, with nothing in his diary. */
async function newHandyman(business: SeededBusiness = seeded.first): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.parties).values({
      id,
      businessId: scope.businessId,
      kind: 'person',
      displayName: 'Test Handyman',
      createdFrom: 'staff',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: TEST,
      subjectId: id,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `test:party.created:${id}`,
    });
    await assignRole(scope, { partyId: id, role: 'contractor', by: TEST });
    return id;
  });
}
const weekdays = (partyId: string, days: number[] = [1, 2, 3, 4, 5], at: Date = NOW) =>
  inFirst(async (scope) => {
    for (const dayOfWeek of days)
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: true, by },
        at,
      );
  });
const on = (partyId: string, day: string, now: Date = NOW) =>
  inFirst((scope) => dayCapacity(scope, { contractorPartyId: partyId, day }, now));

describe('a handyman’s diary', () => {
  it('uses tomorrow and four weeks of duration-aware picker availability', async () => {
    const handyman = await newHandyman();
    const read = (minutes: number) => inFirst((scope) => quoteDiary(scope, handyman, minutes, NOW));
    expect((await read(120)).dates).toEqual([]);
    await inFirst((scope) =>
      setTypedDay(
        scope,
        {
          partyId: handyman,
          day: '2026-10-23',
          isAvailable: true,
          startTime: '09:00',
          endTime: '18:00',
          by,
        },
        NOW,
      ),
    );
    expect((await read(120)).dates.map((day) => day.day)).toEqual(['2026-10-23']);
    await inFirst(async (scope) => {
      await setTypedDay(
        scope,
        { partyId: handyman, day: '2026-10-23', isAvailable: false, by },
        new Date(NOW.getTime() + 1),
      );
      await setTypedDay(
        scope,
        { partyId: handyman, day: '2026-10-07', isAvailable: true, startTime: '09:00', endTime: '10:00', by },
        NOW,
      );
    });
    expect((await read(120)).dates).toEqual([]);
    expect((await read(30)).dates).toHaveLength(1);
  });

  it('offers nothing until somebody says when he works, then the days of his standing week', async () => {
    const handyman = await newHandyman();
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: false, basis: 'nothing' });

    await weekdays(handyman);
    const week = await inFirst((scope) =>
      capacityOverDays(scope, { contractorPartyId: handyman, from: '2026-10-05', days: 8 }, NOW),
    );
    expect(week.map((d) => `${d.day} ${d.basis} ${d.freeMinutes.am + d.freeMinutes.pm}`)).toEqual([
      '2026-10-05 past 0',
      '2026-10-06 standing_pattern 480',
      '2026-10-07 standing_pattern 480',
      '2026-10-08 standing_pattern 480',
      '2026-10-09 standing_pattern 480',
      '2026-10-10 nothing 0',
      '2026-10-11 nothing 0',
      '2026-10-12 standing_pattern 480',
    ]);
  });

  it('a typed day wins over the standing week both ways, and the last word on a day is the one read', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman);
    await inFirst(async (scope) => {
      await setTypedDay(scope, { partyId: handyman, day: '2026-10-08', isAvailable: false, by }, NOW);
      await setTypedDay(
        scope,
        { partyId: handyman, day: '2026-10-10', isAvailable: true, startTime: '09:00', endTime: '13:00', by },
        NOW,
      );
    });
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: false, basis: 'holiday' });
    expect(await on(handyman, '2026-10-10')).toMatchObject({
      offered: true,
      basis: 'typed_day',
      freeMinutes: { am: 240, pm: 0 },
    });

    // He changes his mind about the holiday.
    const later = new Date(NOW.getTime() + 60_000);
    await inFirst((scope) =>
      setTypedDay(scope, { partyId: handyman, day: '2026-10-08', isAvailable: true, by }, later),
    );
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: true, basis: 'typed_day' });
    const rows = await t.admin(
      `select 1 from availability_exceptions where party_id = $1 and day = '2026-10-08'`,
      [handyman],
    );
    expect(rows).toHaveLength(1);
  });

  it('a blocked date shuts every diary until the block is lifted', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman);
    const day = '2026-11-03';
    expect(await inFirst((scope) => blockDate(scope, { day, reason: 'Stocktake', by }, NOW))).toMatchObject({
      blocked: true,
    });
    expect(await inFirst((scope) => blockDate(scope, { day, by }, NOW))).toMatchObject({ blocked: false });
    expect(await on(handyman, day)).toMatchObject({ offered: false, basis: 'blocked' });

    expect(await inFirst((scope) => unblockDate(scope, { day, by }, NOW))).toEqual({ unblocked: true });
    expect(await inFirst((scope) => unblockDate(scope, { day, by }, NOW))).toEqual({ unblocked: false });
    expect(await on(handyman, day)).toMatchObject({ offered: true, basis: 'standing_pattern' });
  });

  it('a bank holiday shuts a standing day', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman);
    expect(await on(handyman, '2026-12-25')).toMatchObject({ offered: false, basis: 'bank_holiday' });
  });

  it('a day switched off is not offered, and the row says who switched it off', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman, [4]);
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: true });

    const later = new Date(NOW.getTime() + 60_000);
    const himself = partyActor(handyman);
    await inFirst((scope) =>
      setStandingDay(
        scope,
        {
          partyId: handyman,
          dayOfWeek: 4,
          startTime: '09:00',
          endTime: '18:00',
          isActive: false,
          by: himself,
        },
        later,
      ),
    );
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: false, basis: 'nothing' });
    expect(
      await t.admin(
        `select is_active, confirmed_by, confirmed_at from availability_patterns where party_id = $1`,
        [handyman],
      ),
    ).toEqual([{ is_active: false, confirmed_by: himself, confirmed_at: later }]);
    expect(await inFirst((scope) => standingWeek(scope, handyman, later))).toMatchObject({
      state: 'switched_off',
      lastConfirmedBy: himself,
    });
  });

  it('an active day nobody vouched for is not offered until somebody does', async () => {
    const handyman = await newHandyman();
    // A row as an import would leave it: active, with no confirmation.
    await inFirst(async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.availabilityPatterns).values({
        id,
        businessId: scope.businessId,
        partyId: handyman,
        dayOfWeek: 4,
        startTime: '09:00',
        endTime: '18:00',
        isActive: true,
      });
      await appendEvent(scope, {
        type: 'availability.pattern_set',
        actor: systemActor('import'),
        subjectId: id,
        payload: { partyId: handyman, dayOfWeek: 4, isActive: true },
        idempotencyKey: `test:import:${id}`,
      });
    });
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: false, basis: 'nothing' });
    expect(await inFirst((scope) => standingWeek(scope, handyman, NOW))).toMatchObject({
      state: 'unconfirmed',
    });

    await weekdays(handyman, [4]);
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: true, basis: 'standing_pattern' });
  });

  // The founder's ask: prices go out with nobody checking them, so only current availability is sold.
  it('a standing week confirmed more than 14 days ago offers nothing until it is confirmed again', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman, [4], new Date('2026-09-21T09:00:00Z'));
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: false, basis: 'nothing' });
    expect(await inFirst((scope) => standingWeek(scope, handyman, NOW))).toMatchObject({
      state: 'lapsed',
      lapsedDays: [4],
    });

    await weekdays(handyman, [4]);
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: true, basis: 'standing_pattern' });
  });

  it('a day he typed himself stays open when his week has lapsed', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman, [4], new Date('2026-09-01T09:00:00Z'));
    await inFirst((scope) =>
      setTypedDay(
        scope,
        { partyId: handyman, day: '2026-10-15', isAvailable: true, startTime: '09:00', endTime: '18:00', by },
        new Date('2026-09-01T09:00:00Z'),
      ),
    );
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: false });
    expect(await on(handyman, '2026-10-15')).toMatchObject({ offered: true, basis: 'typed_day' });
  });

  it('the business sets how many days a confirmation lasts', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman, [4], new Date('2026-09-21T09:00:00Z'));
    const setting = (value: unknown) =>
      inFirst((scope) => setAvailabilitySetting(scope, 'availability.vouch_days', value, TEST));
    await setting(30);
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: true });
    // Shorter than the weekly question would shut every week between two of them.
    expect(await failure(setting(3))).toMatch(/availability\.vouch_days takes a whole number of days/);
    await setting(14);
  });

  it('retiring a handyman shuts his diary, typed days and all', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman);
    await inFirst((scope) =>
      setTypedDay(scope, { partyId: handyman, day: '2026-10-10', isAvailable: true, by }, NOW),
    );
    expect(await inFirst((scope) => isEngaged(scope, handyman))).toBe(true);

    await inFirst((scope) => revokeRole(scope, { partyId: handyman, role: 'contractor', by }));
    expect(await inFirst((scope) => isEngaged(scope, handyman))).toBe(false);
    expect(await on(handyman, '2026-10-08')).toMatchObject({ offered: false, basis: 'not_engaged' });
    expect(await on(handyman, '2026-10-10')).toMatchObject({ offered: false, basis: 'not_engaged' });
    expect(await inFirst((scope) => standingWeek(scope, handyman, NOW))).toMatchObject({ state: 'retired' });
  });

  it('a customer has no diary to offer, whatever is written against them', async () => {
    const customer = seeded.first.parties.customer;
    await weekdays(customer);
    expect(await on(customer, '2026-10-08')).toMatchObject({ offered: false, basis: 'not_engaged' });
  });
});

// Intent (approved plan for evening work): the evening is its own saved switch on a weekday and on a
// date, set apart from the daytime, and nobody's existing hours start selling evenings.
describe('the saved evening switch', () => {
  /** Thursdays 8 and 15 October 2026. */
  const THU = '2026-10-08';
  const NEXT_THU = '2026-10-15';
  const day = { dayOfWeek: 4, startTime: '09:00', endTime: '18:00', isActive: true };
  /** A write's moment is part of its event's key, so no two writes share one. */
  let writes = 0;
  const later = () => new Date(NOW.getTime() + ++writes);
  const usually = (partyId: string, over: { isActive?: boolean; evening?: boolean }, at: Date = later()) =>
    inFirst((scope) => setStandingDay(scope, { partyId, ...day, ...over, by }, at));
  const typed = (partyId: string, on: string, over: { isAvailable: boolean; evening?: boolean }) =>
    inFirst((scope) => setTypedDay(scope, { partyId, day: on, ...over, by }, later()));
  const evening = (partyId: string, on: string, set: boolean) =>
    inFirst((scope) => setTypedEvening(scope, { partyId, day: on, evening: set, by }, later()));
  const read = async (partyId: string, date: string) => {
    const { offered, eveningMinutes } = await on(partyId, date);
    return { offered, eveningMinutes };
  };

  it('is off until switched on, then outlasts a write that does not name it', async () => {
    const handyman = await newHandyman();
    await usually(handyman, {});
    expect(await read(handyman, THU)).toEqual({ offered: true, eveningMinutes: 0 });
    await usually(handyman, { evening: true });
    await usually(handyman, { isActive: false });
    expect(await read(handyman, THU)).toEqual({ offered: false, eveningMinutes: 180 });
    expect(await inFirst((scope) => standingWeek(scope, handyman, NOW))).toMatchObject({
      state: 'published',
    });
    await usually(handyman, { evening: false });
    expect(await read(handyman, THU)).toEqual({ offered: true, eveningMinutes: 0 });
  });

  it('stays on a date typed as a working day, goes with a day off, and is set alone on one date', async () => {
    const handyman = await newHandyman();
    await usually(handyman, { evening: true });
    await typed(handyman, THU, { isAvailable: true });
    expect(await read(handyman, THU)).toEqual({ offered: true, eveningMinutes: 180 });
    await typed(handyman, THU, { isAvailable: false });
    expect(await read(handyman, THU)).toEqual({ offered: false, eveningMinutes: 0 });
    await evening(handyman, THU, true);
    expect(await read(handyman, THU)).toEqual({ offered: false, eveningMinutes: 180 });
    // Switching one date's evening off leaves that date's daytime and every other week alone.
    await evening(handyman, NEXT_THU, false);
    expect(await read(handyman, NEXT_THU)).toEqual({ offered: true, eveningMinutes: 0 });
    expect(await read(handyman, '2026-10-22')).toEqual({ offered: true, eveningMinutes: 180 });
  });

  it('lapses with the week, and setting a date’s evening does not bring the lapsed daytime back', async () => {
    const handyman = await newHandyman();
    await usually(handyman, { evening: true }, new Date('2026-09-21T09:00:00Z'));
    expect(await read(handyman, THU)).toEqual({ offered: false, eveningMinutes: 0 });
    await evening(handyman, THU, true);
    expect(await read(handyman, THU)).toEqual({ offered: false, eveningMinutes: 180 });
  });

  it('is shut by a blocked date, a bank holiday and retirement', async () => {
    const handyman = await newHandyman();
    await inFirst(async (scope) => {
      await setStandingDay(scope, { partyId: handyman, ...day, dayOfWeek: 5, evening: true, by }, NOW);
      await setStandingDay(scope, { partyId: handyman, ...day, evening: true, by }, NOW);
      await blockDate(scope, { day: NEXT_THU, reason: 'Office closed', by }, NOW);
    });
    expect(await read(handyman, THU)).toEqual({ offered: true, eveningMinutes: 180 });
    expect(await read(handyman, NEXT_THU)).toEqual({ offered: false, eveningMinutes: 0 });
    expect(await read(handyman, '2026-12-25')).toEqual({ offered: false, eveningMinutes: 0 });
    await inFirst(async (scope) => {
      await unblockDate(scope, { day: NEXT_THU, by }, NOW);
      await revokeRole(scope, { partyId: handyman, role: 'contractor', by });
    });
    expect(await read(handyman, THU)).toEqual({ offered: false, eveningMinutes: 0 });
  });

  it('is on the event record with the rest of the day', async () => {
    const handyman = await newHandyman();
    await usually(handyman, { evening: true });
    await evening(handyman, THU, false);
    const events = await t.admin<{ payload: unknown }>(
      `select payload from events where party_id = $1 and type like 'availability.%' order by seq`,
      [handyman],
    );
    expect(events.map((event) => event.payload)).toEqual([
      { partyId: handyman, dayOfWeek: 4, isActive: true, evening: true },
      { partyId: handyman, day: THU, isAvailable: true, evening: false },
    ]);
  });
});

describe('the resolver and business separation', () => {
  it('reads only the business it is asked in: another business’s block and diary do not reach it', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman);
    const day = '2026-11-10';
    await withBusiness(t.db, seeded.second, (scope) =>
      blockDate(scope, { day, by: partyActor(seeded.second.parties.operator) }, NOW),
    );
    expect(await on(handyman, day)).toMatchObject({ offered: true });
    // The same handyman asked about from the other business is nobody there.
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        dayCapacity(scope, { contractorPartyId: handyman, day: '2026-10-08' }, NOW),
      ),
    ).toMatchObject({ offered: false, basis: 'not_engaged' });
  });
});

describe('what the writers and the resolver refuse', () => {
  it('a day, an hour or a weekday that is not one', async () => {
    const partyId = seeded.first.parties.contractor;
    await inFirst(async (scope) => {
      const standing = { partyId, dayOfWeek: 1, startTime: '09:00', endTime: '18:00', isActive: true, by };
      await expect(setStandingDay(scope, { ...standing, dayOfWeek: 7 })).rejects.toThrow(/dayOfWeek/);
      await expect(setStandingDay(scope, { ...standing, startTime: '9am' })).rejects.toThrow(/HH:MM/);
      await expect(
        setStandingDay(scope, { ...standing, startTime: '18:00', endTime: '09:00' }),
      ).rejects.toThrow(/end after they start/);
      await expect(setStandingDay(scope, { ...standing, partyId: 'nobody' })).rejects.toThrow(/uuid/);
      await expect(setTypedDay(scope, { partyId, day: '2026-02-30', isAvailable: true, by })).rejects.toThrow(
        /YYYY-MM-DD/,
      );
      await expect(
        setTypedDay(scope, {
          partyId,
          day: '2026-10-08',
          isAvailable: false,
          startTime: '09:00',
          endTime: '13:00',
          by,
        }),
      ).rejects.toThrow(/has no hours/);
      await expect(
        setTypedDay(scope, { partyId, day: '2026-10-08', isAvailable: true, startTime: '09:00', by }),
      ).rejects.toThrow(/HH:MM/);
      await expect(blockDate(scope, { day: 'tomorrow', by })).rejects.toThrow(/YYYY-MM-DD/);
      await expect(
        capacityOverDays(scope, { contractorPartyId: partyId, from: '2026-10-08', days: 0 }),
      ).rejects.toThrow(/days must be/);
      await expect(
        capacityOverDays(scope, { contractorPartyId: partyId, from: 'soon', days: 1 }),
      ).rejects.toThrow(/YYYY-MM-DD/);
    });
  });

  it('availability for a party the business does not hold', async () => {
    const stranger = seeded.second.parties.contractor;
    const reason = await failure(
      inFirst((scope) =>
        setStandingDay(scope, {
          partyId: stranger,
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          by,
        }),
      ),
    );
    expect(reason).toMatch(/availability_patterns_party_fk/);
  });

  it('every write is on the event record, naming who made it', async () => {
    const handyman = await newHandyman();
    await weekdays(handyman, [2]);
    await inFirst((scope) =>
      setTypedDay(scope, { partyId: handyman, day: '2026-10-09', isAvailable: false, by }, NOW),
    );
    const events = await t.admin<{ type: string; actor: string; payload: unknown }>(
      `select type, actor, payload from events where party_id = $1 and type like 'availability.%' order by seq`,
      [handyman],
    );
    expect(events).toEqual([
      {
        type: 'availability.pattern_set',
        actor: by,
        payload: { partyId: handyman, dayOfWeek: 2, isActive: true, evening: false },
      },
      {
        type: 'availability.exception_set',
        actor: by,
        payload: { partyId: handyman, day: '2026-10-09', isAvailable: false, evening: false },
      },
    ]);
  });
});
