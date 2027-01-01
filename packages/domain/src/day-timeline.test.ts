import { describe, expect, it } from 'vitest';
import { FULL_WORKING_DAY, type DriveTable } from './day-plan';
import { insertOrdered, walkDay, type TimelineStop } from './day-timeline';

// HAO-1822 part 3: the day timeline walks a day with drives, a merchant stop, told windows and real
// finish times; a paid or told visit never moves.
const MAX = 25;
const job = (id: string, over: Partial<TimelineStop> = {}): TimelineStop => ({
  id,
  kind: 'job',
  durationMinutes: 60,
  payPence: 5_000,
  ...over,
});
const drives = (pairs: Record<string, number>): DriveTable => ({
  minutes: (from, to) => (from === to ? 0 : (pairs[`${from}>${to}`] ?? pairs[`${to}>${from}`] ?? null)),
});
const h = (hour: number, minute = 0) => hour * 60 + minute;

describe('walking a day', () => {
  it('gives each visit its arrival after the drive from the stop before, and its real finish', () => {
    const timeline = walkDay([job('a'), job('b')], drives({ 'a>b': 20 }), MAX, FULL_WORKING_DAY);
    expect(timeline.visits).toEqual([
      { id: 'a', kind: 'job', arriveMinute: h(9), finishMinute: h(10), driveMinutesBefore: 0 },
      { id: 'b', kind: 'job', arriveMinute: h(10, 20), finishMinute: h(11, 20), driveMinutesBefore: 20 },
    ]);
    expect(timeline.finishMinute).toBe(h(11, 20));
    expect(timeline.legal).toBe(true);
  });

  it('drives to a merchant stop like a job, and the next job is driven to from the merchant', () => {
    const timeline = walkDay(
      [job('a'), job('shop', { kind: 'merchant', durationMinutes: 15, payPence: 0 }), job('b')],
      drives({ 'a>shop': 10, 'shop>b': 5, 'a>b': 30 }),
      MAX,
      FULL_WORKING_DAY,
    );
    expect(timeline.visits.map((v) => [v.id, v.arriveMinute, v.driveMinutesBefore])).toEqual([
      ['a', h(9), 0],
      ['shop', h(10, 10), 10],
      ['b', h(10, 30), 5],
    ]);
    expect(timeline.legal).toBe(true);
  });

  it('breaches a drive past the limit and an unknown drive', () => {
    const far = walkDay([job('a'), job('b')], drives({ 'a>b': 40 }), MAX, FULL_WORKING_DAY);
    expect(far.breaches).toEqual([{ stopId: 'b', reason: 'drive_too_long', minutes: 40 }]);
    const unknown = walkDay([job('a'), job('b')], drives({}), MAX, FULL_WORKING_DAY);
    expect(unknown.breaches).toEqual([{ stopId: 'b', reason: 'drive_unknown' }]);
  });

  it('waits for the start of a told window and breaches an arrival after its end', () => {
    const early = walkDay(
      [job('a', { told: { from: h(11), to: h(13) } })],
      drives({}),
      MAX,
      FULL_WORKING_DAY,
    );
    expect(early.visits[0]!.arriveMinute).toBe(h(11));
    const late = walkDay(
      [job('a', { durationMinutes: 180 }), job('b', { told: { from: h(9), to: h(11) } })],
      drives({ 'a>b': 20 }),
      MAX,
      FULL_WORKING_DAY,
    );
    expect(late.breaches).toEqual([{ stopId: 'b', reason: 'outside_told_window', arriveMinute: h(12, 20) }]);
  });

  it('does not work through lunch: a job that runs out of the morning finishes after 14:00', () => {
    const timeline = walkDay([job('a', { durationMinutes: 300 })], drives({}), MAX, FULL_WORKING_DAY);
    expect(timeline.visits[0]!.finishMinute).toBe(h(15));
  });
});

describe('inserting in order', () => {
  const am: TimelineStop = job('am', {
    half: 'am',
    paid: true,
    bookedStartMinute: h(9),
    durationMinutes: 120,
  });

  it('keeps the order of the day and puts a job in the place with the least added drive', () => {
    const existing = [job('a'), job('b')];
    const table = drives({ 'a>b': 10, 'a>n': 5, 'n>b': 8 });
    const placed = insertOrdered(existing, job('n'), table, MAX, FULL_WORKING_DAY);
    expect(placed?.position).toBe(1);
    expect(placed?.addedDriveMinutes).toBe(3);
    expect(placed?.timeline.visits.map((v) => v.id)).toEqual(['a', 'n', 'b']);
  });

  it('pins a job to its half: a pm job lands after the paid morning visit, never before it', () => {
    const placed = insertOrdered(
      [am],
      job('p', { half: 'pm' }),
      drives({ 'am>p': 10 }),
      MAX,
      FULL_WORKING_DAY,
    );
    expect(placed?.position).toBe(1);
    expect(placed?.timeline.visits.find((v) => v.id === 'p')?.arriveMinute).toBe(h(14));
  });

  it('never puts a job before a paid visit it would push later', () => {
    // First in the morning, the new job and its drive would move the paid 09:00 visit.
    const placed = insertOrdered(
      [am],
      job('x', { half: 'am', durationMinutes: 30 }),
      drives({ 'am>x': 10 }),
      MAX,
      FULL_WORKING_DAY,
    );
    expect(placed?.position).toBe(1);
    expect(placed?.timeline.visits.find((v) => v.id === 'am')?.arriveMinute).toBe(h(9));
    // A whole-day job has no place beside it at all.
    const wholeDay = job('y', { half: 'day', durationMinutes: 400 });
    expect(insertOrdered([am], wholeDay, drives({ 'am>y': 10 }), MAX, FULL_WORKING_DAY)).toBeNull();
  });

  // HAO-1990: the diary books several visits into one half while it has room, and records each at the
  // half's first minute. The page offers that half, so the placer must be able to hold it.
  it('puts a job pinned to the morning after a paid morning visit that leaves room', () => {
    const placed = insertOrdered(
      [am],
      job('n', { withinHalf: 'am' }),
      drives({ 'am>n': 10 }),
      MAX,
      FULL_WORKING_DAY,
    );
    expect(placed?.position).toBe(1);
    expect(placed?.timeline.visits.map((v) => [v.id, v.arriveMinute])).toEqual([
      ['am', h(9)],
      ['n', h(11, 10)],
    ]);
  });

  it('reads the second paid visit of a morning at the start it already has, so the day still takes work', () => {
    const second = job('am2', { half: 'am', paid: true, bookedStartMinute: h(9) });
    const table = drives({ 'am>am2': 10, 'am2>p': 10, 'am>p': 15 });
    expect(walkDay([am, second], table, MAX, FULL_WORKING_DAY).breaches).toEqual([]);
    const placed = insertOrdered([am, second], job('p', { withinHalf: 'pm' }), table, MAX, FULL_WORKING_DAY);
    expect(placed?.timeline.visits.map((v) => [v.id, v.arriveMinute])).toEqual([
      ['am', h(9)],
      ['am2', h(11, 10)],
      ['p', h(14)],
    ]);
    // Put before the second visit, the new job would push it later than it already starts.
    const squeezed = insertOrdered(
      [am, second],
      job('n', { withinHalf: 'am', durationMinutes: 30 }),
      drives({ 'am>am2': 10, 'am>n': 5, 'n>am2': 5 }),
      MAX,
      FULL_WORKING_DAY,
    );
    expect(squeezed?.position).toBe(2);
  });

  it('refuses a place that takes a told visit out of its window', () => {
    const told = job('t', { told: { from: h(9), to: h(10) } });
    const placed = insertOrdered(
      [told],
      job('n', { durationMinutes: 120 }),
      drives({ 't>n': 10 }),
      MAX,
      FULL_WORKING_DAY,
    );
    expect(placed?.position).toBe(1);
    expect(placed?.timeline.visits.map((v) => v.id)).toEqual(['t', 'n']);
  });

  it('takes nothing onto a day that already breaks a rule', () => {
    const broken = [job('a'), job('b')];
    expect(insertOrdered(broken, job('n'), drives({ 'a>b': 60 }), MAX, FULL_WORKING_DAY)).toBeNull();
  });

  it('does not call a paid 10:00 to 12:00 window moved on an empty day, whose diary starts at 09:00', () => {
    const paid = job('w', { paid: true, told: { from: h(10), to: h(12) } });
    const timeline = walkDay([paid], drives({}), MAX, FULL_WORKING_DAY);
    expect(timeline.breaches).toEqual([]);
    expect(timeline.visits[0]!.arriveMinute).toBe(h(10));
  });

  it('keeps the earlier position of two equal legal insertions', () => {
    // Before a>b and after b>a cost the same 20 minutes in all; between them the drive is too long.
    const table = drives({ 'n>a': 10, 'a>b': 10, 'b>n': 10, 'a>n': 30, 'n>b': 30 });
    const placed = insertOrdered([job('a'), job('b')], job('n'), table, MAX, FULL_WORKING_DAY);
    expect(placed?.position).toBe(0);
    expect(placed?.addedDriveMinutes).toBe(10);
    expect(placed?.timeline.visits.map((v) => v.id)).toEqual(['n', 'a', 'b']);
  });
});
