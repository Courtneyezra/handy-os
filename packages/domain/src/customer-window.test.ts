import { describe, expect, it } from 'vitest';
import {
  customerWindow,
  inWindow,
  isWiderUrgency,
  pickableDays,
  widenTarget,
  widerUrgency,
} from './customer-window';

/** Tuesday 6 October 2026. */
const TUE = '2026-10-06';
const window = (urgency: Parameters<typeof customerWindow>[0], today = TUE) => customerWindow(urgency, today);

describe('the customer’s window', () => {
  it('is today and the next two days when urgent', () => {
    expect(window({ urgency: 'urgent', byDate: null })).toEqual({
      urgency: 'urgent',
      from: TUE,
      through: '2026-10-08',
      whole: false,
    });
  });

  it('runs to Sunday this week, and never shorter than the next two days', () => {
    expect(window({ urgency: 'this_week', byDate: null }).through).toBe('2026-10-11');
    // On a Saturday the week has a day left: the window still reaches Monday.
    expect(window({ urgency: 'this_week', byDate: null }, '2026-10-10').through).toBe('2026-10-12');
  });

  it('is fourteen days for the next two weeks', () => {
    expect(window({ urgency: 'next_two_weeks', byDate: null }).through).toBe('2026-10-19');
  });

  it('runs to the customer’s date, never shorter than the next two days, never past the horizon', () => {
    expect(window({ urgency: 'by_date', byDate: '2026-10-15' }).through).toBe('2026-10-15');
    expect(window({ urgency: 'by_date', byDate: '2026-10-05' }).through).toBe('2026-10-08');
    expect(window({ urgency: 'by_date', byDate: '2027-01-01' })).toMatchObject({
      through: '2026-11-04',
      whole: true,
    });
  });

  it('is the whole horizon when flexible or when nothing is known', () => {
    expect(window({ urgency: 'flexible', byDate: null })).toMatchObject({
      through: '2026-11-04',
      whole: true,
    });
    expect(window(null)).toMatchObject({ urgency: 'flexible', whole: true });
    expect(window({ urgency: null, byDate: null })).toMatchObject({ urgency: 'flexible', whole: true });
  });

  it('widens one step at a time, and stops at any time', () => {
    expect(widerUrgency('urgent')).toBe('this_week');
    expect(widerUrgency('this_week')).toBe('next_two_weeks');
    expect(widerUrgency('next_two_weeks')).toBe('flexible');
    expect(widerUrgency('by_date')).toBe('flexible');
    expect(widerUrgency('flexible')).toBeNull();
  });

  // HAO-382: widening goes to the first window that adds a day.
  it('offers the first wider window that adds an open day', () => {
    // Saturday 10 October: urgent and this week both end on Monday 12.
    const saturday = window({ urgency: 'urgent', byDate: null }, '2026-10-10');
    expect(widenTarget(saturday, ['2026-10-12', '2026-10-13'])).toBe('next_two_weeks');
    // Nothing open inside two weeks: any time is the first that shows the day.
    expect(widenTarget(saturday, ['2026-10-30'])).toBe('flexible');
    // On a Tuesday this week reaches Sunday, so it adds Friday.
    expect(widenTarget(window({ urgency: 'urgent', byDate: null }), ['2026-10-09'])).toBe('this_week');
    // No later day anywhere: the next window out, as the customer may still say she can wait.
    expect(widenTarget(saturday, ['2026-10-12'])).toBe('this_week');
    expect(widenTarget(window(null), ['2026-10-30'])).toBeNull();
  });

  it('knows which windows are further out', () => {
    expect(isWiderUrgency('urgent', 'flexible')).toBe(true);
    expect(isWiderUrgency('by_date', 'flexible')).toBe(true);
    expect(isWiderUrgency('this_week', 'this_week')).toBe(false);
    expect(isWiderUrgency('next_two_weeks', 'this_week')).toBe(false);
    expect(isWiderUrgency('by_date', 'next_two_weeks')).toBe(false);
  });

  it('lets a handyman pick from tomorrow to the end of the window, always at least one day', () => {
    expect(pickableDays(window({ urgency: 'urgent', byDate: null }))).toEqual(['2026-10-07', '2026-10-08']);
    expect(pickableDays({ from: TUE, through: TUE })).toEqual(['2026-10-07']);
    expect(inWindow(window({ urgency: 'urgent', byDate: null }), '2026-10-09')).toBe(false);
  });
});
