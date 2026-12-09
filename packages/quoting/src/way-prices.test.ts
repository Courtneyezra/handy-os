/**
 * The way prices the captain saved on HAO-824: Priority at 30% of labour (at least £35, at most
 * £100), a Saturday or Sunday visit £20 more, an evening £50 more, a Saturday evening £70, the
 * extra paid for each visit, and an evening only for a job of 3 hours or less.
 */
import { describe, expect, it } from 'vitest';
import { fitsEvening, flexTierPrices, visitExtraPence } from '@handy-os/domain';
import { bandedDays, type FlexDay } from './flex-options';
import { DEFAULT_FLEX_CONFIG } from './quote-agent-settings';

const bands = DEFAULT_FLEX_CONFIG.tiers.find((t) => t.tier === 'pick_a_day')!.routeBands!;
// A day he already works, with the job adding 5 minutes of driving: the nearby band, which is free.
const nearby = (date: string, evening = false): FlexDay => ({
  date,
  routeReason: 'Nearby',
  addedDriveMinutes: 5,
  jobsThatDay: 1,
  ...(evening ? { evening } : {}),
});
const extraOn = (day: FlexDay, visits = 1) => bandedDays(bands, [day], {}, visits)[0]!.band!.pence;

describe('the time of a visit', () => {
  it('adds nothing on a weekday daytime', () => expect(extraOn(nearby('2026-12-09'))).toBe(0));
  it('adds £20 on a Saturday', () => expect(extraOn(nearby('2026-12-12'))).toBe(2000));
  it('adds the same £20 on a Sunday', () => expect(extraOn(nearby('2026-12-13'))).toBe(2000));
  it('adds £50 on a weekday evening', () => expect(extraOn(nearby('2026-12-09', true))).toBe(5000));
  it('adds £70 on a Saturday evening', () => expect(extraOn(nearby('2026-12-12', true))).toBe(7000));
  it('is paid for each visit of the job', () => {
    expect(extraOn(nearby('2026-12-12', true), 2)).toBe(14_000);
    expect(extraOn(nearby('2026-12-09', true), 3)).toBe(15_000);
  });
  it('says which extra it is on the day', () => {
    expect(bandedDays(bands, [nearby('2026-12-12', true)])[0]!.routeReason).toBe(
      'Nearby. Weekend evening service +£70.00',
    );
  });
  it('sums one call a visit', () => {
    expect(visitExtraPence(bands, { weekend: true, evening: true })).toBe(7000);
    expect(visitExtraPence(bands, { weekend: false, evening: false })).toBe(0);
  });
});

describe('who may book an evening', () => {
  it('takes a job of 3 hours or less and no longer one', () => {
    expect(fitsEvening(180)).toBe(true);
    expect(fitsEvening(181)).toBe(false);
  });
});

describe('Priority', () => {
  const price = (labourPence: number) =>
    flexTierPrices(DEFAULT_FLEX_CONFIG, 50_000, labourPence).find((p) => p.tier === 'priority')!.premiumPence;
  it('is 30% of labour', () => expect(price(30_000)).toBe(9000));
  it('is at least £35', () => expect(price(5000)).toBe(3500));
  it('is at most £100', () => expect(price(45_000)).toBe(10_000));
});
