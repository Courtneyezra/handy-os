import { describe, expect, it } from 'vitest';
import {
  clusterByDistrict,
  DEFAULT_DAY_PLAN_SETTINGS,
  FULL_WORKING_DAY,
  estimatedPayPence,
  insertionScore,
  locationKey,
  orderSuggestedDays,
  parsePostcode,
  planDay,
  postcodeDistrict,
  rankByAim,
  type DayStop,
  type DriveTable,
} from './day-plan';

const settings = DEFAULT_DAY_PLAN_SETTINGS;

const stop = (id: string, over: Partial<DayStop> = {}): DayStop => ({
  id,
  district: null,
  durationMinutes: 60,
  payPence: 2_500,
  kept: false,
  ...over,
});

/** A fixed drive between every ordered pair. Missing pairs are unknown. */
function drives(pairs: Readonly<Record<string, number>>): DriveTable {
  return {
    minutes(fromId, toId) {
      if (fromId === toId) return 0;
      return pairs[`${fromId}>${toId}`] ?? pairs[`${toId}>${fromId}`] ?? null;
    },
  };
}

describe('postcode areas', () => {
  it('reads the district and the sector, and refuses a partial postcode', () => {
    expect(parsePostcode('ng1 1aa')).toEqual({ district: 'NG1', sector: 'NG1 1' });
    expect(parsePostcode('SW1A2HQ')).toEqual({ district: 'SW1A', sector: 'SW1A 2' });
    expect(postcodeDistrict('DE21 4AB')).toBe('DE21');
    expect(parsePostcode('NG1')).toBeNull();
    expect(parsePostcode('office')).toBeNull();
  });

  it('keys a drive by the sector, or by a coarse cell, and never by the full postcode', () => {
    expect(locationKey('NG2 1AA', { latitude: 52.95, longitude: -1.15 })).toBe('NG2 1');
    expect(locationKey(null, { latitude: 52.9548, longitude: -1.1581 })).toBe('52.95,-1.16');
    expect(locationKey('not a postcode', null)).toBeNull();
  });

  it('clusters by district, and leaves a job with no district on its own', () => {
    const groups = clusterByDistrict([
      { id: 'a', district: 'NG2' },
      { id: 'b', district: 'NG1' },
      { id: 'c', district: 'NG2' },
      { id: 'd', district: null },
    ]);
    expect(groups.map((group) => group.map((stop) => stop.id))).toEqual([['a', 'c'], ['b'], ['d']]);
  });
});

describe('the pay of a day', () => {
  it('spreads the £200 aim over a full working day', () => {
    expect(estimatedPayPence(480)).toBe(20_000);
    expect(estimatedPayPence(60)).toBe(2_500);
    expect(estimatedPayPence(0)).toBe(0);
  });
});

describe('one day', () => {
  it('puts the jobs in drive order, with lunch not worked, and the run from home left out', () => {
    const plan = planDay(
      [stop('a', { durationMinutes: 240 }), stop('b', { durationMinutes: 60 })],
      drives({ 'a>b': 10, 'b>a': 10 }),
    );
    expect(plan.stops.map((item) => item.id)).toEqual(['a', 'b']);
    expect(plan.stops[0]).toMatchObject({ startMinute: 9 * 60, endMinute: 13 * 60, driveMinutesBefore: 0 });
    expect(plan.stops[1]).toMatchObject({ startMinute: 14 * 60, endMinute: 15 * 60, driveMinutesBefore: 10 });
    expect(plan.withinDriveLimit).toBe(true);
    expect(plan.totalPayPence).toBe(5_000);
  });

  it('does not put two jobs on a day when the drive between them is over the limit', () => {
    const plan = planDay(
      [stop('near', { payPence: 2_000 }), stop('far', { payPence: 15_000 })],
      drives({ 'near>far': 40 }),
    );
    expect(plan.withinDriveLimit).toBe(false);
    expect(plan.stops.map((item) => item.id)).toEqual(['far']);
    expect(plan.omitted).toEqual(['near']);
  });

  it('keeps an accepted job even when the only order breaks the drive limit', () => {
    const plan = planDay([stop('a', { kept: true }), stop('b', { kept: true })], drives({ 'a>b': 40 }));
    expect(plan.stops.map((item) => item.id).sort()).toEqual(['a', 'b']);
    expect(plan.withinDriveLimit).toBe(false);
  });

  it('orders a longer day without giving up', () => {
    const stops = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => stop(id));
    const pairs: Record<string, number> = {};
    for (const from of stops) for (const to of stops) if (from.id < to.id) pairs[`${from.id}>${to.id}`] = 5;
    const plan = planDay(stops, drives(pairs));
    expect(plan.stops.length).toBe(7);
  });
});

describe('which day, and who', () => {
  it('fits a nearby job onto the day he already has, and refuses one that is too far', () => {
    const existing = [stop('booked', { kept: true, payPence: 15_000, durationMinutes: 360 })];
    const near = insertionScore(existing, stop('new'), drives({ 'booked>new': 12 }), settings);
    expect(near.fits).toBe(true);
    expect(near.grouped).toBe(true);
    expect(near.plan.totalPayPence).toBe(17_500);
    expect(near.aimGapPence).toBe(2_500);

    const far = insertionScore(existing, stop('new'), drives({ 'booked>new': 40 }), settings);
    expect(far.fits).toBe(false);
    expect(far.grouped).toBe(false);
  });

  it('offers a grouped day before a closer-to-the-aim day, then the closer aim, then the sooner day', () => {
    const ordered = orderSuggestedDays([
      { day: '2026-10-06', grouped: false, aimGapPence: 100 },
      { day: '2026-10-08', grouped: true, aimGapPence: 4_000 },
      { day: '2026-10-07', grouped: true, aimGapPence: 1_000 },
    ]);
    expect(ordered.map((day) => day.day)).toEqual(['2026-10-07', '2026-10-08', '2026-10-06']);
  });

  it('gives the job to the handyman it brings closest to the aim, and keeps a tie in the matcher’s order', () => {
    const ranked = rankByAim([
      { id: 'near', aimGapPence: 17_500, addedDriveMinutes: 0, matcherRank: 0 },
      { id: 'fuller', aimGapPence: 2_500, addedDriveMinutes: 12, matcherRank: 1 },
      { id: 'same', aimGapPence: 2_500, addedDriveMinutes: 12, matcherRank: 2 },
    ]);
    expect(ranked.map((fit) => fit.id)).toEqual(['fuller', 'same', 'near']);
  });
});

describe('a booked half of the day', () => {
  const near = drives({ 'booked>free': 10 });

  it('starts an afternoon booking after lunch, and keeps other work in the morning', () => {
    const plan = planDay(
      [
        stop('booked', { half: 'pm', kept: true, durationMinutes: 120 }),
        stop('free', { durationMinutes: 120 }),
      ],
      near,
      settings,
    );
    expect(plan.withinDriveLimit).toBe(true);
    expect(plan.stops.map(({ id, startMinute, endMinute }) => ({ id, startMinute, endMinute }))).toEqual([
      { id: 'free', startMinute: 9 * 60, endMinute: 11 * 60 },
      { id: 'booked', startMinute: 14 * 60, endMinute: 16 * 60 },
    ]);
  });

  it('keeps other work out of a booked morning', () => {
    const plan = planDay(
      [
        stop('booked', { half: 'am', kept: true, durationMinutes: 60 }),
        stop('free', { durationMinutes: 60 }),
      ],
      near,
      settings,
    );
    expect(plan.stops.map(({ id, startMinute }) => ({ id, startMinute }))).toEqual([
      { id: 'booked', startMinute: 9 * 60 },
      { id: 'free', startMinute: 14 * 60 },
    ]);
  });

  it('leaves out work that only fits inside the booked half', () => {
    const plan = planDay(
      [
        stop('booked', { half: 'pm', kept: true, durationMinutes: 60 }),
        stop('free', { durationMinutes: 300 }),
      ],
      near,
      settings,
    );
    expect(plan.stops.map((placed) => placed.id)).toEqual(['booked']);
    expect(plan.omitted).toEqual(['free']);
  });
});

describe('the hours he works', () => {
  const near = drives({ 'a>b': 10 });
  const spans = (plan: ReturnType<typeof planDay>) =>
    plan.stops.map(({ id, startMinute, endMinute }) => ({ id, startMinute, endMinute }));

  it('starts no earlier and runs no later than his window', () => {
    const tenToFour = {
      am: { start: 10 * 60, end: 13 * 60 },
      pm: { start: 14 * 60, end: 16 * 60 },
      free: { am: true, pm: true },
    };
    const plan = planDay(
      [stop('a', { durationMinutes: 120 }), stop('b', { durationMinutes: 180 })],
      near,
      settings,
      tenToFour,
    );
    expect(plan.stops.map((placed) => placed.id).sort()).toEqual(['a', 'b']);
    for (const placed of plan.stops) {
      expect(placed.startMinute).toBeGreaterThanOrEqual(10 * 60);
      expect(placed.endMinute).toBeLessThanOrEqual(16 * 60);
    }
  });

  it('puts nothing in an afternoon that has no minutes free', () => {
    const plan = planDay(
      [stop('a', { durationMinutes: 120 }), stop('b', { durationMinutes: 120 })],
      near,
      settings,
      { ...FULL_WORKING_DAY, free: { am: true, pm: false } },
    );
    expect(spans(plan)).toEqual([{ id: 'a', startMinute: 9 * 60, endMinute: 11 * 60 }]);
    expect(plan.omitted).toEqual(['b']);
  });

  it('starts a booking when his own half starts, as the customer was told, not at the standard hour', () => {
    // 08:00 to 17:00: his morning is 08:00 to 13:00 and his afternoon 13:00 to 17:00.
    const eightToFive = {
      am: { start: 8 * 60, end: 13 * 60 },
      pm: { start: 13 * 60, end: 17 * 60 },
      free: { am: true, pm: true },
    };
    const plan = planDay(
      [
        stop('a', { half: 'am', kept: true, durationMinutes: 90 }),
        stop('b', { half: 'pm', kept: true, durationMinutes: 240 }),
      ],
      near,
      settings,
      eightToFive,
    );
    expect(plan.withinDriveLimit).toBe(true);
    expect(spans(plan)).toEqual([
      { id: 'a', startMinute: 8 * 60, endMinute: 9 * 60 + 30 },
      { id: 'b', startMinute: 13 * 60, endMinute: 17 * 60 },
    ]);
  });

  it.each([
    { half: 'am' as const, durationMinutes: 240, startMinute: 12 * 60, endMinute: 16 * 60 },
    { half: 'pm' as const, durationMinutes: 240, startMinute: 16 * 60, endMinute: 20 * 60 },
    { half: 'day' as const, durationMinutes: 480, startMinute: 12 * 60, endMinute: 20 * 60 },
  ])('keeps a shifted $half booking inside non-overlapping halves', (expected) => {
    const plan = planDay(
      [stop('a', { half: expected.half, kept: true, durationMinutes: expected.durationMinutes })],
      near,
      settings,
      {
        am: { start: 12 * 60, end: 16 * 60 },
        pm: { start: 16 * 60, end: 21 * 60 },
        free: { am: false, pm: false },
        earliestMinute: 19 * 60,
      },
    );
    expect(plan.withinDriveLimit).toBe(true);
    expect(spans(plan)).toEqual([
      { id: 'a', startMinute: expected.startMinute, endMinute: expected.endMinute },
    ]);
  });

  it('keeps the start of a partially open booked half', () => {
    const plan = planDay([stop('a', { half: 'am', kept: true, durationMinutes: 180 })], near, settings, {
      am: { start: 10 * 60, end: 13 * 60 },
      pm: { start: 14 * 60, end: 18 * 60 },
      free: { am: false, pm: true },
    });
    expect(plan.withinDriveLimit).toBe(true);
    expect(spans(plan)).toEqual([{ id: 'a', startMinute: 10 * 60, endMinute: 13 * 60 }]);
  });

  it.each([
    { half: 'am' as const, durationMinutes: 240, startMinute: 9 * 60, endMinute: 13 * 60 },
    { half: 'pm' as const, durationMinutes: 240, startMinute: 14 * 60, endMinute: 18 * 60 },
    { half: 'day' as const, durationMinutes: 480, startMinute: 9 * 60, endMinute: 18 * 60 },
  ])('keeps a booked $half visible throughout the day', (expected) => {
    for (const earliestMinute of [10 * 60, 13 * 60, 16 * 60, 19 * 60]) {
      const plan = planDay(
        [stop('a', { half: expected.half, kept: true, durationMinutes: expected.durationMinutes })],
        near,
        settings,
        { ...FULL_WORKING_DAY, earliestMinute },
      );
      expect(plan.withinDriveLimit).toBe(true);
      expect(spans(plan)).toEqual([
        { id: 'a', startMinute: expected.startMinute, endMinute: expected.endMinute },
      ]);
    }
  });

  it.each(['am', 'pm', 'day'] as const)('keeps a narrowed %s booking whole', (half) => {
    const plan = planDay(
      [stop('a', { half, kept: true, durationMinutes: half === 'day' ? 480 : 240 })],
      near,
      settings,
      {
        am: { start: 10 * 60, end: 13 * 60 },
        pm: { start: 14 * 60, end: 17 * 60 },
        free: { am: false, pm: false },
      },
    );
    expect(plan.withinDriveLimit).toBe(true);
    expect(spans(plan)).toEqual([
      {
        id: 'a',
        startMinute: half === 'pm' ? 14 * 60 : 10 * 60,
        endMinute: half === 'am' ? 14 * 60 : half === 'pm' ? 18 * 60 : 19 * 60,
      },
    ]);
  });

  it.each([
    { half: 'am' as const, start: 12 * 60 },
    { half: 'pm' as const, start: 17 * 60 },
    { half: 'day' as const, start: 12 * 60 },
  ])('keeps every booked $half after the window narrows', ({ half, start }) => {
    const plan = planDay([stop('a', { half, kept: true }), stop('b', { half, kept: true })], near, settings, {
      am: { start: 12 * 60, end: 13 * 60 },
      pm: { start: half === 'pm' ? 17 * 60 : 13 * 60, end: 18 * 60 },
      free: { am: false, pm: false },
      earliestMinute: 19 * 60,
    });
    expect(plan.omitted).toEqual([]);
    expect(plan.withinDriveLimit).toBe(true);
    expect(spans(plan)).toEqual([
      { id: 'a', startMinute: start, endMinute: start + 60 },
      { id: 'b', startMinute: start + 70, endMinute: start + 130 },
    ]);
    expect(plan.stops[1]!.driveMinutesBefore).toBe(10);
  });

  it('keeps both booked mornings when the day narrows to noon until six', () => {
    const plan = planDay(
      [stop('a', { half: 'am', kept: true }), stop('b', { half: 'am', kept: true })],
      near,
      settings,
      {
        am: { start: 12 * 60, end: 13 * 60 },
        pm: { start: 13 * 60, end: 18 * 60 },
        free: { am: false, pm: true },
      },
    );
    expect(plan.omitted).toEqual([]);
    expect(spans(plan)).toEqual([
      { id: 'a', startMinute: 12 * 60, endMinute: 13 * 60 },
      { id: 'b', startMinute: 13 * 60 + 10, endMinute: 14 * 60 + 10 },
    ]);
  });

  it('keeps bookings even when no order can meet the drive limit', () => {
    const plan = planDay(
      [stop('a', { half: 'am' }), stop('b', { half: 'pm' }), stop('c')],
      drives({ 'a>b': 40, 'a>c': 40, 'b>c': 40 }),
      settings,
    );
    expect(plan.stops.map(({ id }) => id)).toContain('a');
    expect(plan.stops.map(({ id }) => id)).toContain('b');
  });

  it('clips only unbooked work to the remaining window', () => {
    const shape = { ...FULL_WORKING_DAY, earliestMinute: 10 * 60 };
    const plan = planDay([stop('a', { durationMinutes: 60 })], near, settings, shape);
    expect(spans(plan)).toEqual([{ id: 'a', startMinute: 10 * 60, endMinute: 11 * 60 }]);
    const closed = planDay([stop('a', { durationMinutes: 60 })], near, settings, {
      ...shape,
      earliestMinute: 19 * 60,
    });
    expect(closed.stops).toEqual([]);
    expect(closed.omitted).toEqual(['a']);
  });

  it('keeps a booking in the whole slot after the window closes that half', () => {
    const plan = planDay([stop('a', { half: 'am', kept: true, durationMinutes: 240 })], near, settings, {
      am: null,
      pm: { start: 14 * 60, end: 18 * 60 },
      free: { am: false, pm: true },
    });
    expect(plan.withinDriveLimit).toBe(true);
    expect(spans(plan)).toEqual([{ id: 'a', startMinute: 9 * 60, endMinute: 13 * 60 }]);
  });

  it('starts after lunch once the morning has closed', () => {
    const plan = planDay([stop('a', { durationMinutes: 60 })], near, settings, {
      ...FULL_WORKING_DAY,
      free: { am: false, pm: true },
    });
    expect(spans(plan)).toEqual([{ id: 'a', startMinute: 14 * 60, endMinute: 15 * 60 }]);
  });
});
