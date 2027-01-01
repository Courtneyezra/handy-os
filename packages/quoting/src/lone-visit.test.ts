// Intent: HAO-876 Part 2, "offer a small job alone on a day only with a customer charge that lifts the
// visit to £75 for the handyman". Agreed pay credits a band net of the VAT inside it, so the floor is met
// on the net: at 20% VAT a handyman paid £25 for the work needs £50 net, which is a £60 band.
// Bands are flex-tiers.json's launch figures: £20 empty day, £30 empty day far away, £10 worked, £0 nearby.
import { describe, expect, it } from 'vitest';
import { vatWithin } from '@handy-os/domain';
import { DEFAULT_FLEX_CONFIG } from './quote-agent-settings';
import {
  bandedDays,
  flexOptionsFor,
  flexOptionsOf,
  loneEnvelopeOf,
  loneFloorBandPence,
  type LoneVisit,
} from './flex-options';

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
      loneDate: { weekend: false, evening: false, visits: 1 },
      loneVisit: { ...lone },
    });
    expect(2500 + net(day!.band!.pence)).toBe(7500);
  });

  it('counts a far empty day’s own £30 band, so the same £60 is charged in all', () => {
    const [day] = bandedDays(bands, [empty({ addedDriveMinutes: 60, lone })]);
    expect(day!.band).toEqual({
      kind: 'new_day_far',
      pence: 6000,
      lonePence: 3000,
      loneDate: { weekend: false, evening: false, visits: 1 },
      loneVisit: { ...lone },
    });
  });

  it('counts the weekend extra in the band, so a Saturday adds £20 less', () => {
    const [day] = bandedDays(bands, [empty({ date: '2026-11-07', lone })]);
    expect(day!.band).toEqual({
      kind: 'new_day',
      pence: 6000,
      lonePence: 2000,
      loneDate: { weekend: true, evening: false, visits: 1 },
      loneVisit: { ...lone },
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
      const lift = loneFloorBandPence(l);
      expect(payPence + net(lift)).toBeGreaterThanOrEqual(7500);
      expect(payPence + net(lift - 1)).toBeLessThan(7500);
    }
  });

  it('with no VAT rate the gross is the net', () => {
    expect(loneFloorBandPence({ ...lone, vatRateBps: 0 })).toBe(5000);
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

  // Intent: HAO-2056 Part 1, acceptance 3: a gift is refused on every lone date, so an empty day whose work already
  // pays the floor (no lift, even a £0 band) still carries the lone-date mark; a worked day carries none.
  it('marks an empty day whose work already pays the floor, and no worked day', () => {
    const [day] = bandedDays(bands, [empty({ lone: { ...lone, payPence: 8000 } })]);
    expect(day!.band).toEqual({
      kind: 'new_day',
      pence: 2000,
      loneDate: { weekend: false, evening: false, visits: 1 },
      loneVisit: { ...lone, payPence: 8000 },
    });
    // A business may price a new day at £0: the mark stays, with nothing in the band to show it.
    const [free] = bandedDays({ ...bands, newDayPence: 0 }, [empty({ lone: { ...lone, payPence: 8000 } })]);
    expect(free!.band).toEqual({
      kind: 'new_day',
      pence: 0,
      loneDate: { weekend: false, evening: false, visits: 1 },
      loneVisit: { ...lone, payPence: 8000 },
    });
  });

  // Intent: HAO-2062 acceptance 2 and 4, the neutral comparison reads the visit and the kind of date the floor was
  // worked for, never the treatment price's own extras.
  it('hands the accepted-choice check the stored visit and the kind of date it was priced for', () => {
    const [day] = bandedDays(bands, [empty({ date: '2026-11-07', lone })]);
    expect(loneEnvelopeOf(day!.band)).toEqual({
      visit: lone,
      lifted: true,
      weekend: true,
      evening: false,
      visits: 1,
    });
    expect(loneEnvelopeOf(bandedDays(bands, [empty()])[0]!.band)).toBeUndefined();
    expect(loneEnvelopeOf('unpriced')).toBeUndefined();
  });

  it('keeps each line’s VAT rate and extra time through the stored record, a 0% line included', () => {
    const visit = {
      ...lone,
      lineVatRateBps: { tap: 2000, seal: 0 },
      allowanceMinutes: { tap: 30 },
    };
    const options = flexOptionsFor(
      DEFAULT_FLEX_CONFIG,
      { finalPricePence: 10_000, totalMaterialsWithMarginPence: 0 },
      30,
      { pick_a_day: [empty({ lone: visit })] },
      'labour',
    );
    const read = flexOptionsOf(JSON.parse(JSON.stringify(options)))!;
    expect(read.tiers.find((o) => o.tier === 'pick_a_day')!.days[0]!.band!.loneVisit).toEqual(visit);
  });
});
