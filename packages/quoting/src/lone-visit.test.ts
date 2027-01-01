// Intent: HAO-876 Part 2, "offer a small job alone on a day only with a customer charge that lifts the
// visit to £75 for the handyman". Agreed pay credits a band net of the VAT inside it, so the floor is met
// on the net: at 20% VAT a handyman paid £25 for the work needs £50 net, which is a £60 band.
// Bands are flex-tiers.json's launch figures: £20 empty day, £30 empty day far away, £10 worked, £0 nearby.
import { describe, expect, it } from 'vitest';
import { vatWithin } from '@handy-os/domain';
import { DEFAULT_FLEX_CONFIG } from './quote-agent-settings';
import { bandedDays, bandWithGiftPay, loneEnvelopeOf, loneLiftPence, type LoneVisit } from './flex-options';

const bands = DEFAULT_FLEX_CONFIG.tiers.find((t) => t.tier === 'pick_a_day')!.routeBands!;
// A Monday, so no weekend extra.
const MONDAY = '2026-11-09';
const lone: LoneVisit = { payPence: 2500, floorPence: 7500, vatRateBps: 2000 };
const net = (gross: number, rate = 2000) => gross - vatWithin(gross, rate);
const empty = (extra = {}) => ({
  date: MONDAY,
  routeReason: 'Empty',
  jobsThatDay: 0,
  addedDriveMinutes: 20,
  ...extra,
});

describe('the lone-visit charge on Pick a Day', () => {
  it('grosses the shortfall up so the band net of VAT, with his £25, reaches £75', () => {
    const [day] = bandedDays(bands, [empty({ lone })]);
    expect(day!.band).toEqual({
      kind: 'new_day',
      pence: 6000,
      lonePence: 4000,
      loneFloorPence: 6000,
      loneVisit: { ...lone },
      loneDate: { weekend: false, evening: false, visits: 1 },
    });
    expect(2500 + net(day!.band!.pence)).toBe(7500);
  });

  it('counts a far empty day’s own £30 band, so the same £60 is charged in all', () => {
    const [day] = bandedDays(bands, [empty({ addedDriveMinutes: 60, lone })]);
    expect(day!.band).toEqual({
      kind: 'new_day_far',
      pence: 6000,
      lonePence: 3000,
      loneFloorPence: 6000,
      loneVisit: { ...lone },
      loneDate: { weekend: false, evening: false, visits: 1 },
    });
  });

  it('counts the weekend extra in the band, so a Saturday adds £20 less', () => {
    const [day] = bandedDays(bands, [empty({ date: '2026-11-07', lone })]);
    expect(day!.band).toEqual({
      kind: 'new_day',
      pence: 6000,
      lonePence: 2000,
      loneFloorPence: 6000,
      loneVisit: { ...lone },
      loneDate: { weekend: true, evening: false, visits: 1 },
    });
  });

  it('adds nothing, and records no lift, when the work already pays the floor', () => {
    // £60 pay plus the £20 band's £16.67 net already reaches £75; £80 pay reaches it alone.
    for (const payPence of [6000, 8000]) {
      const [day] = bandedDays(bands, [empty({ lone: { ...lone, payPence } })]);
      expect(day!.band).toMatchObject({ kind: 'new_day', pence: 2000 });
      expect(day!.band!.lonePence).toBeUndefined();
    }
  });

  it('is exact where VAT rounds: no band nets less than the shortfall, and one penny less would', () => {
    for (const payPence of [2501, 3333, 4999, 100]) {
      const l = { ...lone, payPence };
      const lift = loneLiftPence(l, 0);
      expect(payPence + net(lift)).toBeGreaterThanOrEqual(7500);
      expect(payPence + net(lift - 1)).toBeLessThan(7500);
    }
  });

  it('with no VAT rate the gross is the net', () => {
    expect(loneLiftPence({ ...lone, vatRateBps: 0 }, 2000)).toBe(3000);
  });

  it('leaves a day he already works at its band', () => {
    const [nearby, worked] = bandedDays(bands, [
      empty({ jobsThatDay: 2, addedDriveMinutes: 5, lone }),
      empty({ date: '2026-11-10', jobsThatDay: 1, addedDriveMinutes: 30, lone }),
    ]);
    expect(nearby!.band).toEqual({ kind: 'nearby', pence: 0 });
    expect(worked!.band).toEqual({ kind: 'worked', pence: 1000 });
  });

  it('is off without the stamp: an empty day costs its band only', () => {
    const [day] = bandedDays(bands, [empty()]);
    expect(day!.band).toEqual({ kind: 'new_day', pence: 2000 });
  });

  it('keeps a priced date’s band, so a customer who saw a price still gets it', () => {
    const seen = { kind: 'new_day' as const, pence: 2000 };
    const [day] = bandedDays(bands, [empty({ lone })], { [MONDAY]: seen });
    expect(day!.band).toEqual(seen);
  });

  it('does not store the stamp on the day', () => {
    const [day] = bandedDays(bands, [empty({ lone })]);
    expect('lone' in day!).toBe(false);
  });

  // Acceptance 5: the accepted-choice check reads the stored day's floor and its own date kind, so a weekend
  // treatment price is never compared with a weekday neutral one.
  it('hands the accepted-choice check the stored floor band and the kind of date it was priced for', () => {
    const [day] = bandedDays(bands, [empty({ date: '2026-11-07', lone })]);
    expect(loneEnvelopeOf(day!.band)).toEqual({
      floorBandPence: 6000,
      weekend: true,
      evening: false,
      visits: 1,
    });
  });

  it('hands it nothing for a day the floor was not applied to', () => {
    const [day] = bandedDays(bands, [empty()]);
    expect(loneEnvelopeOf(day!.band)).toBeUndefined();
    expect(loneEnvelopeOf('unpriced')).toBeUndefined();
  });

  // Intent: the plan's one reckoning counts the customer's welcome gift pay in the floor, so a gift chosen at
  // checkout shrinks the lift the day was shown with (shown-to-paid price is the lower, never a shortfall).
  it('counts a welcome gift’s pay in the floor, so the lift shrinks and the work still reaches £75', () => {
    const [day] = bandedDays(bands, [empty({ lone })]);
    const lifted = bandWithGiftPay(day!.band, 2500) as NonNullable<typeof day>['band'] & object;
    expect(lifted.pence).toBe(3000);
    expect(lifted.lonePence).toBe(1000);
    expect(2500 + 2500 + net(lifted.pence)).toBe(7500);
    expect(bandWithGiftPay(day!.band, 5000)).toMatchObject({ pence: 2000 });
    expect(bandWithGiftPay(day!.band, 5000)).not.toHaveProperty('lonePence');
  });

  it('leaves a band with no recorded lift as it is, so a worked day and a locked price never move', () => {
    const band = { kind: 'worked' as const, pence: 1000 };
    expect(bandWithGiftPay(band, 2500)).toEqual(band);
  });

  // Intent: the engineering call on HAO-1911, "the neutral tariff's own extras even when the remaining floor is zero":
  // a gift that pays the whole floor leaves no lift, but the accepted-choice check still needs the date's own extras.
  it('keeps the date’s own time extras for the accepted-choice check when a gift pays the whole floor', () => {
    const [day] = bandedDays(bands, [empty({ date: '2026-11-07', lone })]);
    const covered = bandWithGiftPay(day!.band, 7500)!;
    expect(covered).not.toHaveProperty('lonePence');
    expect(loneEnvelopeOf(covered)).toEqual({ floorBandPence: 0, weekend: true, evening: false, visits: 1 });
  });

  it('stamps an empty day whose work already pays the floor, so a later gift or the envelope check can read its date', () => {
    const [day] = bandedDays(bands, [empty({ lone: { ...lone, payPence: 8000 } })]);
    expect(loneEnvelopeOf(day!.band)).toEqual({
      floorBandPence: 0,
      weekend: false,
      evening: false,
      visits: 1,
    });
  });
});
