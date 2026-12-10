/**
 * Intent: HAO-611's approved plan, piece 5 (the captain's per-quote Priority answer): withhold
 * Priority for parts to order, more than one day or a certified trade; recommend from the time frame,
 * urgency and price focus.
 */
import { describe, expect, it } from 'vitest';
import { priorityWithheld, recommendedWay, type BookingReading, type PriorityJob } from './booking-ways';
import { FULL_DAY_WORK_MINUTES } from './day-plan';

const tap: PriorityJob = {
  minutes: 90,
  accreditations: [],
  lines: [{ unresolved: null, materials: [{ offList: false }] }],
};

describe('Priority is withheld per quote', () => {
  it('sells it on a short job with parts from the price list', () => {
    expect(priorityWithheld(tap)).toBe(false);
  });

  it('withholds it past one full day of work, and not at exactly a day', () => {
    expect(priorityWithheld({ ...tap, minutes: FULL_DAY_WORK_MINUTES })).toBe(false);
    expect(priorityWithheld({ ...tap, minutes: FULL_DAY_WORK_MINUTES + 1 })).toBe(true);
  });

  it('withholds it for a certified trade', () => {
    expect(priorityWithheld({ ...tap, accreditations: ['gas safe'] })).toBe(true);
  });

  it('withholds it for a part to order, but not one she supplies', () => {
    const line = (offList: boolean, customerSupplies?: boolean) => ({
      ...tap,
      lines: [{ unresolved: null, materials: [{ offList, customerSupplies }] }],
    });
    expect(priorityWithheld(line(true))).toBe(true);
    expect(priorityWithheld(line(true, true))).toBe(false);
  });

  it('withholds it while a material has no price', () => {
    expect(priorityWithheld({ ...tap, lines: [{ unresolved: 'No price for a trap', materials: [] }] })).toBe(
      true,
    );
  });
});

describe('the recommended way', () => {
  const none: BookingReading = {
    timeframe: null,
    urgent: false,
    deadlineInReach: false,
    priceFocused: false,
  };

  it('is Pick a day when nothing was read', () => {
    expect(recommendedWay(none)).toBe('pick_a_day');
  });

  it('is Priority for urgency, from the time frame or the desk, or a date within reach', () => {
    expect(recommendedWay({ ...none, timeframe: 'urgent' })).toBe('priority');
    expect(recommendedWay({ ...none, urgent: true })).toBe('priority');
    expect(recommendedWay({ ...none, timeframe: 'by_date', deadlineInReach: true })).toBe('priority');
    // Urgency outranks price: the dearer way is picked for her.
    expect(recommendedWay({ ...none, urgent: true, priceFocused: true })).toBe('priority');
  });

  it('is Let us pick for a price focus with no pressing day', () => {
    expect(recommendedWay({ ...none, priceFocused: true })).toBe('let_us_pick');
    expect(recommendedWay({ ...none, priceFocused: true, timeframe: 'flexible' })).toBe('let_us_pick');
    expect(recommendedWay({ ...none, priceFocused: true, timeframe: 'this_week' })).toBe('pick_a_day');
    expect(recommendedWay({ ...none, priceFocused: true, timeframe: 'by_date' })).toBe('pick_a_day');
  });
});
