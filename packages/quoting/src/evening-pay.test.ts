/**
 * Intent (approved plan for evening booking, captain's answer "fee_handyman"): an evening costs the
 * customer the fee its version froze, and all of it, less its VAT, is the handyman's pay on top of any
 * route band.
 */
import { describe, expect, it } from 'vitest';
import { dateRoutePayPence, eveningChosenOf, eveningFeeOf } from './pay';

const EVENING = { feePence: 2000, vatPence: 333 };

describe('the evening fee in his pay', () => {
  it('pays the fee net of its VAT', () => {
    expect(dateRoutePayPence({ eveningChosen: EVENING })).toBe(1667);
  });

  it('adds to a route band’s net pay', () => {
    expect(
      dateRoutePayPence({
        dateRouteChosen: { day: '2026-10-07', band: 'new_day', bandPence: 1200, vatPence: 200 },
        eveningChosen: EVENING,
      }),
    ).toBe(1000 + 1667);
  });

  it('reads nothing from a version that froze no fee, or a record that is not one', () => {
    expect(dateRoutePayPence({})).toBe(0);
    expect(eveningFeeOf({})).toBe(0);
    expect(eveningFeeOf({ eveningFeePence: -5 })).toBe(0);
    expect(eveningChosenOf({ eveningChosen: { feePence: 100, vatPence: 200 } })).toBeNull();
  });

  it('reads the fee the version froze', () => {
    expect(eveningFeeOf({ eveningFeePence: 2000 })).toBe(2000);
  });

  // Intent (the captain, 17 Dec 2026): £65 for the lowest booking type, £120 for a Priority late night.
  it('reads the Priority fee for Priority only, and the one fee on a version that froze no Priority fee', () => {
    const frozen = { eveningFeePence: 6500, eveningPriorityFeePence: 12000 };
    expect([
      eveningFeeOf(frozen),
      eveningFeeOf(frozen, 'pick_a_day'),
      eveningFeeOf(frozen, 'priority'),
    ]).toEqual([6500, 6500, 12000]);
    expect(eveningFeeOf({ eveningFeePence: 6500 }, 'priority')).toBe(6500);
    // Review of HAO-469: a Priority fee set to £0 is a free Priority evening, not a missing fee.
    expect(eveningFeeOf({ eveningFeePence: 6500, eveningPriorityFeePence: 0 }, 'priority')).toBe(0);
    expect(eveningFeeOf({ eveningFeePence: 6500, eveningPriorityFeePence: 0 }, 'pick_a_day')).toBe(6500);
  });
});
