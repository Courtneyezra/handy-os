/**
 * What a day can take, from the facts about it: the precedence of the one resolver, each rule with
 * the near miss that shows it is that rule deciding.
 */
import { describe, expect, it } from 'vitest';
import { withCollectionTrip } from './availability-settings';
import {
  dayFits,
  daysNeeded,
  openDays,
  resolveDay,
  sameDayHalves,
  startDays,
  type DayCapacity,
  type DayFacts,
} from './capacity';
import { dayHalves, halfCapacity, timeRangeCoversSlot } from './slot-times';
import { addDays, isDay, weekdayOf } from './uk-time';

/** Tuesday 6 October 2026, 10:00 in the UK (BST). */
const NOW = new Date('2026-10-06T09:00:00Z');
const FULL = { startTime: '09:00', endTime: '18:00' };
const facts = (over: Partial<DayFacts> = {}): DayFacts => ({
  day: '2026-10-08',
  engaged: true,
  blocked: false,
  typed: null,
  standing: FULL,
  ...over,
});

// Intent (ruled 3 Dec 2026): the materials trip is added to the minutes, and a lone four-hour job
// is still sold as a half day.
describe('the materials trip on a job’s minutes', () => {
  it.each([
    [120, 150],
    [225, 240],
    [240, 240],
    [270, 300],
    [470, 480],
    [480, 480],
    [500, 530],
    [960, 960],
  ])('%i minutes of work with a 30 minute trip take %i of the diary', (work, booked) => {
    expect(withCollectionTrip(work, 30)).toBe(booked);
  });
});

describe('one day', () => {
  it('a day the standing week opens is free in both halves', () => {
    expect(resolveDay(facts(), NOW)).toEqual({
      day: '2026-10-08',
      availableMinutes: 480,
      bookedMinutes: 0,
      offered: true,
      basis: 'standing_pattern',
      window: FULL,
      freeMinutes: { am: 240, pm: 240 },
      eveningMinutes: 0,
    });
  });

  // Keeping room in each day changes what fits, never how full he is read to be: no price moves.
  it('takes the room between jobs off what fits, and counts only the work as booked', () => {
    expect(resolveDay(facts({ taken: { am: 120, pm: 0 }, between: { am: 45, pm: 0 } }), NOW)).toMatchObject({
      freeMinutes: { am: 75, pm: 240 },
      availableMinutes: 480,
      bookedMinutes: 120,
    });
  });

  it('nothing opens a day with no typed day and no standing day', () => {
    expect(resolveDay(facts({ standing: null }), NOW)).toMatchObject({ offered: false, basis: 'nothing' });
  });

  it('a day already gone offers nothing; today still does', () => {
    expect(resolveDay(facts({ day: '2026-10-05' }), NOW)).toMatchObject({ offered: false, basis: 'past' });
    expect(resolveDay(facts({ day: '2026-10-06' }), NOW)).toMatchObject({ offered: true });
  });

  it('a handyman who no longer works with the business offers nothing, even a day he typed in', () => {
    const typed = { isAvailable: true, startTime: null, endTime: null };
    expect(resolveDay(facts({ engaged: false, typed }), NOW)).toMatchObject({
      offered: false,
      basis: 'not_engaged',
      freeMinutes: { am: 0, pm: 0 },
    });
    expect(resolveDay(facts({ typed }), NOW)).toMatchObject({ offered: true, basis: 'typed_day' });
  });

  it('a blocked date offers nothing, whatever he typed', () => {
    const typed = { isAvailable: true, startTime: null, endTime: null };
    expect(resolveDay(facts({ blocked: true, typed }), NOW)).toMatchObject({
      offered: false,
      basis: 'blocked',
    });
  });

  it('a typed day wins over the standing week, including when it says no', () => {
    expect(
      resolveDay(facts({ typed: { isAvailable: false, startTime: null, endTime: null } }), NOW),
    ).toMatchObject({ offered: false, basis: 'holiday' });
    expect(
      resolveDay(facts({ typed: { isAvailable: true, startTime: '14:00', endTime: '18:00' } }), NOW),
    ).toMatchObject({ offered: true, basis: 'typed_day', freeMinutes: { am: 0, pm: 240 } });
  });

  it('a bank holiday shuts a standing day, and he works one by typing it in', () => {
    const christmas = '2026-12-25'; // a Friday
    expect(resolveDay(facts({ day: christmas }), NOW)).toMatchObject({
      offered: false,
      basis: 'bank_holiday',
    });
    expect(
      resolveDay(
        facts({ day: christmas, typed: { isAvailable: true, startTime: null, endTime: null } }),
        NOW,
      ),
    ).toMatchObject({ offered: true, basis: 'typed_day', freeMinutes: { am: 240, pm: 240 } });
    // A bank holiday nothing would have opened is simply a day nothing opens.
    expect(resolveDay(facts({ day: christmas, standing: null }), NOW)).toMatchObject({ basis: 'nothing' });
  });

  it('his own hours are a morning and an afternoon: a normal working day sells both, and a full day', () => {
    const window = (startTime: string, endTime: string) =>
      resolveDay(facts({ standing: { startTime, endTime } }), NOW).freeMinutes;
    // Captain, 25 Oct 2026: an 08:00 to 17:00 day sells afternoons and full days.
    expect(window('08:00', '17:00')).toEqual({ am: 240, pm: 240 });
    expect(window('09:00', '17:00')).toEqual({ am: 240, pm: 240 });
    expect(window('08:00', '16:30')).toEqual({ am: 240, pm: 240 });
    expect(window('07:30', '15:30')).toEqual({ am: 240, pm: 240 });
    expect(window('10:00', '18:00')).toEqual({ am: 240, pm: 240 });
    expect(dayFits(resolveDay(facts({ standing: { startTime: '08:00', endTime: '17:00' } }), NOW), 480)).toBe(
      true,
    );
    // A day on one side of midday is a morning, or an afternoon, alone.
    expect(window('09:00', '13:00')).toEqual({ am: 240, pm: 0 });
    expect(window('13:00', '18:00')).toEqual({ am: 0, pm: 240 });
    // A short day holds what its hours allow, a whole half day kept where midday leaves one.
    // Less than two hours across midday is not sold as a half of its own (24 Nov 2026).
    expect(window('09:00', '14:00')).toEqual({ am: 240, pm: 0 });
    expect(window('12:00', '17:00')).toEqual({ am: 0, pm: 240 });
    expect(window('10:00', '17:00')).toEqual({ am: 180, pm: 240 });
    expect(window('09:00', '12:00')).toEqual({ am: 180, pm: 0 });
  });

  it('today’s halves shut at their cut-off hours, by the UK clock', () => {
    const today = (iso: string) => resolveDay(facts({ day: '2026-10-06' }), new Date(iso)).freeMinutes;
    expect(today('2026-10-06T10:59:00Z')).toEqual({ am: 240, pm: 240 }); // 11:59 in the UK
    expect(today('2026-10-06T11:00:00Z')).toEqual({ am: 0, pm: 240 }); // 12:00
    expect(today('2026-10-06T13:59:00Z')).toEqual({ am: 0, pm: 240 }); // 14:59
    expect(today('2026-10-06T14:00:00Z')).toEqual({ am: 0, pm: 0 }); // 15:00
    // Tomorrow is untouched by the hour it is today.
    expect(resolveDay(facts({ day: '2026-10-07' }), new Date('2026-10-06T14:00:00Z')).freeMinutes).toEqual({
      am: 240,
      pm: 240,
    });
  });

  it('"today" is the UK day: late on a summer evening in UTC it is already tomorrow there', () => {
    const lateEvening = new Date('2026-09-04T23:30:00Z'); // Saturday 5 September, 00:30 in the UK
    expect(resolveDay(facts({ day: '2026-09-04' }), lateEvening)).toMatchObject({ basis: 'past' });
    expect(resolveDay(facts({ day: '2026-09-05' }), lateEvening)).toMatchObject({ offered: true });
  });
});

// Intent (the captain, Dec 2026): "implement a same day booking feature if we have the capacity".
// Today is bookable only where he can still get there, the room kept between jobs being his drive,
// and finish inside the part of the day.
describe('booking today', () => {
  const LEAD = 45;
  /** What today, Tuesday 6 October, can take at a UK clock time, given what is already in the diary. */
  const halves = (iso: string, minutes: number, over: Partial<DayFacts> = {}) => {
    const now = new Date(iso);
    return sameDayHalves(resolveDay(facts({ day: '2026-10-06', ...over }), now), minutes, now, LEAD);
  };

  it('offers a part of today only where he can arrive in time to finish the job in it', () => {
    // 11:00: he can be there at 11:45, leaving 75 minutes of the morning.
    expect(halves('2026-10-06T10:00:00Z', 60)).toEqual(['am', 'pm']);
    expect(halves('2026-10-06T10:00:00Z', 120)).toEqual(['pm']);
    // 14:30: at 15:15, leaving 165 minutes of the afternoon.
    expect(halves('2026-10-06T13:30:00Z', 165)).toEqual(['pm']);
    expect(halves('2026-10-06T13:30:00Z', 166)).toEqual([]);
  });

  it('counts the work already in a part of today as still to come', () => {
    // 14:00, with an hour's job and its 45 minutes' room in the afternoon: of the 195 minutes left
    // from 14:45, 90 are free.
    const taken = { taken: { am: 0, pm: 60 }, between: { am: 0, pm: 45 } };
    expect(halves('2026-10-06T13:00:00Z', 90, taken)).toEqual(['pm']);
    expect(halves('2026-10-06T13:00:00Z', 91, taken)).toEqual([]);
  });

  it('offers nothing after the cut-offs, on any other day, or for work longer than a half day', () => {
    expect(halves('2026-10-06T14:00:00Z', 30)).toEqual([]); // 15:00
    expect(halves('2026-10-06T08:00:00Z', 241)).toEqual([]);
    const now = new Date('2026-10-06T08:00:00Z');
    expect(sameDayHalves(resolveDay(facts({ day: '2026-10-07' }), now), 60, now, LEAD)).toEqual([]);
  });
});

it('retains the confirmed denominator on a fully booked day and respects short hours', () => {
  const full = resolveDay(facts({ taken: { am: 240, pm: 240 } }), NOW);
  expect(full).toMatchObject({ offered: false, availableMinutes: 480, bookedMinutes: 480 });
  const short = resolveDay(
    facts({ standing: { startTime: '09:00', endTime: '12:00' }, taken: { am: 90, pm: 0 } }),
    NOW,
  );
  expect(short.availableMinutes).toBe(180);
  expect(short.bookedMinutes).toBe(90);
});

// Intent (approved plan for evening work): handymen switch a 6pm to 9pm evening on per weekday or per
// date; it is counted beside the daytime, so nothing a customer is offered changes.
describe('the evening', () => {
  const ON = { standingEvening: true };

  it('is three hours beside an unchanged daytime, and only where it is switched on', () => {
    expect(resolveDay(facts(ON), NOW)).toMatchObject({
      offered: true,
      window: FULL,
      freeMinutes: { am: 240, pm: 240 },
      eveningMinutes: 180,
      availableMinutes: 480,
    });
    expect(resolveDay(facts(), NOW).eveningMinutes).toBe(0);
  });

  it('takes over from 6pm, so hours that ran past it are sold once', () => {
    const late = { standing: { startTime: '12:00', endTime: '21:00' } };
    expect(resolveDay(facts(late), NOW)).toMatchObject({ window: late.standing, eveningMinutes: 0 });
    expect(resolveDay(facts({ ...late, ...ON }), NOW)).toMatchObject({
      window: { startTime: '12:00', endTime: '18:00' },
      freeMinutes: { am: 0, pm: 240 },
      eveningMinutes: 180,
    });
  });

  it('can be all a day has, which leaves its daytime shut', () => {
    for (const standing of [null, { startTime: '18:00', endTime: '21:00' }])
      expect(resolveDay(facts({ standing, ...ON }), NOW)).toMatchObject({
        offered: false,
        basis: 'nothing',
        freeMinutes: { am: 0, pm: 0 },
        eveningMinutes: 180,
      });
  });

  it('follows the typed day where there is one, whatever the weekday says', () => {
    const open = { isAvailable: true, startTime: null, endTime: null };
    const off = { isAvailable: false, startTime: null, endTime: null };
    expect(resolveDay(facts({ typed: open, ...ON }), NOW).eveningMinutes).toBe(0);
    expect(resolveDay(facts({ typed: off, ...ON }), NOW).eveningMinutes).toBe(0);
    expect(resolveDay(facts({ typed: { ...off, evening: true } }), NOW)).toMatchObject({
      offered: false,
      basis: 'holiday',
      eveningMinutes: 180,
    });
  });

  it('is shut by whatever shuts the day', () => {
    expect(resolveDay(facts({ blocked: true, ...ON }), NOW).eveningMinutes).toBe(0);
    expect(resolveDay(facts({ engaged: false, ...ON }), NOW).eveningMinutes).toBe(0);
    expect(resolveDay(facts({ day: '2026-10-05', ...ON }), NOW).eveningMinutes).toBe(0);
    // Christmas Day: the standing week opens neither, and a date he types in still does.
    const holiday = { day: '2026-12-25', standing: null, ...ON };
    expect(resolveDay(facts(holiday), NOW)).toMatchObject({ basis: 'bank_holiday', eveningMinutes: 0 });
    const typed = { isAvailable: false, evening: true, startTime: null, endTime: null };
    expect(resolveDay(facts({ ...holiday, typed }), NOW).eveningMinutes).toBe(180);
  });

  it('can still be taken today until 3pm', () => {
    const today = facts({ day: '2026-10-06', ...ON });
    expect(resolveDay(today, new Date('2026-10-06T13:59:00Z')).eveningMinutes).toBe(180);
    expect(resolveDay(today, new Date('2026-10-06T14:00:00Z')).eveningMinutes).toBe(0);
  });

  it('loses the work booked in it and the room around that work, and the daytime loses nothing', () => {
    const busy = facts({
      ...ON,
      taken: { am: 0, pm: 0, evening: 60 },
      between: { am: 0, pm: 0, evening: 45 },
    });
    expect(resolveDay(busy, NOW)).toMatchObject({
      freeMinutes: { am: 240, pm: 240 },
      eveningMinutes: 75,
      bookedMinutes: 0,
    });
  });

  it('starts no job: neither a short one nor a full day takes it', () => {
    const only = resolveDay(facts({ standing: null, ...ON }), NOW);
    expect(dayFits(only, 60)).toBe(false);
    expect(startDays([only], 60)).toEqual([]);
  });
});

describe('fitting work into days', () => {
  const capacity = (day: string, am: number, pm: number): DayCapacity => ({
    day,
    offered: am + pm > 0,
    basis: 'standing_pattern',
    freeMinutes: { am, pm },
    eveningMinutes: 0,
  });
  /** A run of consecutive days from a Monday, each free (f), a morning only (m), or shut (x). */
  const run = (shape: string) =>
    [...shape].map((c, i) => capacity(addDays('2026-10-12', i), c === 'x' ? 0 : 240, c === 'f' ? 240 : 0));

  it('work of up to a half day fits either half; anything longer needs the whole day', () => {
    expect(dayFits(capacity('2026-10-12', 240, 0), 240)).toBe(true);
    expect(dayFits(capacity('2026-10-12', 0, 240), 90)).toBe(true);
    expect(dayFits(capacity('2026-10-12', 240, 0), 241)).toBe(false);
    expect(dayFits(capacity('2026-10-12', 240, 240), 241)).toBe(true);
    expect(dayFits(capacity('2026-10-12', 0, 0), 30)).toBe(false);
  });

  it('counts the days a job takes', () => {
    expect(daysNeeded(0)).toBe(1);
    expect(daysNeeded(480)).toBe(1);
    expect(daysNeeded(481)).toBe(2);
    expect(daysNeeded(1200)).toBe(3);
  });

  it('a short job can start on any day with a free half', () => {
    expect(startDays(run('fmxf'), 120)).toEqual(['2026-10-12', '2026-10-13', '2026-10-15']);
  });

  it('a full-day job needs a wholly free day', () => {
    expect(startDays(run('fmxf'), 300)).toEqual(['2026-10-12', '2026-10-15']);
  });

  it('a job of several days takes his next working days, skipping the ones he does not work', () => {
    // Mon to Fri free, the weekend shut, Mon free: a two-day job starting Friday runs Friday and Monday.
    expect(startDays(run('fffffxxf'), 900)).toEqual([
      '2026-10-12',
      '2026-10-13',
      '2026-10-14',
      '2026-10-15',
      '2026-10-16',
    ]);
    // It cannot start on a day he does not work, nor on the last day with nothing after it.
    expect(startDays(run('xff'), 900)).toEqual(['2026-10-13']);
  });

  it('a job of several days does not stretch over a long gap', () => {
    // Two days of work, the second free day six days after the first: too far.
    expect(startDays(run('fxxxxxf'), 900)).toEqual([]);
    expect(startDays(run('fxxxxf'), 900)).toEqual(['2026-10-12']);
  });
});

describe('slots and days', () => {
  it('a window covers a slot only when it spans it; a missing end is the edge of the working day', () => {
    expect(timeRangeCoversSlot('09:00', '18:00', 'full_day')).toBe(true);
    expect(timeRangeCoversSlot('09:00', '17:00', 'full_day')).toBe(false);
    expect(timeRangeCoversSlot('09:00', '17:00', 'am')).toBe(true);
    expect(timeRangeCoversSlot('09:30', '18:00', 'am')).toBe(false);
    expect(timeRangeCoversSlot('14:00', '18:00', 'pm')).toBe(true);
    expect(timeRangeCoversSlot(null, null, 'full_day')).toBe(true);
    expect(timeRangeCoversSlot(null, '13:00', 'pm')).toBe(false);
  });

  it('splits his hours at midday, keeping the standard day and moving the split so a long day holds two halves', () => {
    const at = (h: number, m = 0) => h * 60 + m;
    expect(dayHalves({ startTime: '09:00', endTime: '18:00' })).toEqual({
      am: { start: at(9), end: at(13) },
      pm: { start: at(14), end: at(18) },
    });
    expect(dayHalves({ startTime: '08:00', endTime: '17:00' })).toEqual({
      am: { start: at(8), end: at(13) },
      pm: { start: at(13), end: at(17) },
    });
    expect(dayHalves({ startTime: '08:00', endTime: '16:30' })).toEqual({
      am: { start: at(8), end: at(12, 30) },
      pm: { start: at(12, 30), end: at(16, 30) },
    });
    expect(dayHalves({ startTime: '10:00', endTime: '18:00' })).toEqual({
      am: { start: at(10), end: at(14) },
      pm: { start: at(14), end: at(18) },
    });
    expect(dayHalves({ startTime: '14:00', endTime: '18:00' })).toEqual({
      am: null,
      pm: { start: at(14), end: at(18) },
    });
    expect(dayHalves({ startTime: null, endTime: null })).toEqual(
      dayHalves({ startTime: '09:00', endTime: '18:00' }),
    );
  });

  // Found 24 Nov 2026: his app saves "afternoon only" as 12:00 to the end of his day, and midday here
  // is 13:00, so the hour between was sold as a morning he had closed.
  it('a half shorter than two hours is not a half: "afternoon only" from 12:00 sells no morning', () => {
    expect(dayHalves({ startTime: '12:00', endTime: '17:00' })).toEqual({
      am: null,
      pm: { start: 12 * 60, end: 17 * 60 },
    });
    expect(halfCapacity({ startTime: '12:00', endTime: '17:00' })).toEqual({ am: 0, pm: 240 });
    expect(halfCapacity({ startTime: '12:00', endTime: '18:00' })).toEqual({ am: 0, pm: 240 });
    // The other way round: a morning that runs an hour past midday sells no afternoon.
    expect(halfCapacity({ startTime: '08:00', endTime: '14:00' })).toEqual({ am: 240, pm: 0 });
    // His app's "morning only", and a real short day either side of midday, are as they were.
    expect(halfCapacity({ startTime: '08:00', endTime: '12:00' })).toEqual({ am: 240, pm: 0 });
    expect(halfCapacity({ startTime: '10:00', endTime: '16:00' })).toEqual({ am: 180, pm: 180 });
    expect(halfCapacity({ startTime: '11:00', endTime: '17:00' })).toEqual({ am: 120, pm: 240 });
  });

  it('knows a calendar day from something that only looks like one', () => {
    expect(isDay('2026-10-06')).toBe(true);
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('2026-10-6')).toBe(false);
    expect(isDay(new Date())).toBe(false);
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(weekdayOf('2026-10-06')).toBe(2);
  });
});

// Intent (approved plan for evening booking): work that fits the evening's three hours is offered it,
// beside the day's halves, only on a quote that offers evenings and only where his evening is clear.
describe('offering the evening', () => {
  const evening = (over: Partial<DayCapacity> = {}): DayCapacity => ({
    ...resolveDay(facts({ standing: FULL }), NOW),
    eveningMinutes: 180,
    ...over,
  });

  it('adds the evening to a day that has it, for work up to three hours, when evenings are offered', () => {
    expect(openDays([evening()], 120, { evenings: true })).toEqual([
      { day: '2026-10-08', slots: ['am', 'pm', 'evening'] },
    ]);
    expect(openDays([evening()], 180, { evenings: true })[0]?.slots).toContain('evening');
  });

  it('never offers it by default, for work over three hours, or where the evening is part taken', () => {
    expect(openDays([evening()], 120)[0]?.slots).toEqual(['am', 'pm']);
    expect(openDays([evening()], 181, { evenings: true })[0]?.slots).toEqual(['am', 'pm']);
    expect(openDays([evening({ eveningMinutes: 90 })], 120, { evenings: true })[0]?.slots).toEqual([
      'am',
      'pm',
    ]);
  });

  it('calls a day with only its evening open an open day', () => {
    const only = evening({ freeMinutes: { am: 0, pm: 0 }, offered: false });
    expect(openDays([only], 120, { evenings: true })).toEqual([{ day: '2026-10-08', slots: ['evening'] }]);
  });
});
