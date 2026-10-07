import { describe, expect, it } from 'vitest';
import { briefWindow, lastClosedMonth, lastClosedWeek, previousMonth, previousWeek } from './london';

/** 11:00 in London on Tuesday 6 October 2026, while the clocks are still an hour ahead. */
const SUMMER = new Date('2026-10-06T10:00:00.000Z');

describe('London weeks and the 8am brief', () => {
  it('opens the brief at 08:00 London, and calls the night before overnight', () => {
    const open = briefWindow(SUMMER);
    expect(open.day).toBe('2026-10-06');
    expect(open.open).toBe(true);
    expect(open.opensAt.toISOString()).toBe('2026-10-06T07:00:00.000Z');
    expect(open.overnightStart.toISOString()).toBe('2026-10-05T19:00:00.000Z');

    const before = briefWindow(new Date('2026-10-06T06:59:00.000Z'));
    expect(before.open).toBe(false);
    expect(briefWindow(new Date('2026-10-06T07:00:00.000Z')).open).toBe(true);
  });

  it('takes 08:00 as 08:00 UTC once the clocks have gone back', () => {
    const winter = briefWindow(new Date('2026-11-02T08:00:00.000Z'));
    expect(winter.day).toBe('2026-11-02');
    expect(winter.open).toBe(true);
    expect(winter.opensAt.toISOString()).toBe('2026-11-02T08:00:00.000Z');
  });

  it('reports the last closed week and month, and the one before each', () => {
    const week = lastClosedWeek(SUMMER);
    expect(week).toMatchObject({ from: '2026-09-28', to: '2026-10-04' });
    expect(week.start.toISOString()).toBe('2026-09-27T23:00:00.000Z');
    expect(week.end.toISOString()).toBe('2026-10-04T23:00:00.000Z');
    expect(previousWeek(week)).toMatchObject({ from: '2026-09-21', to: '2026-09-27' });

    const month = lastClosedMonth(SUMMER);
    expect(month).toMatchObject({ from: '2026-09-01', to: '2026-09-30' });
    expect(previousMonth(month)).toMatchObject({ from: '2026-08-01', to: '2026-08-31' });
  });

  it('keeps a Sunday in the week that has not closed yet', () => {
    const sunday = lastClosedWeek(new Date('2026-10-04T12:00:00.000Z'));
    expect(sunday).toMatchObject({ from: '2026-09-21', to: '2026-09-27' });
  });
});
