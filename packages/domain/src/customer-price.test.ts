// Intent: HAO-611 piece 12 (the captain's choice "contextual, no fixed cap: the agent sets each price,
// widening as bookings prove it"). The factor moves labour only by what its cell says, is recorded and
// replays; the agent moves a cell one step only on proof, and widens the reach one step only when a proven
// move arrives at its edge.
import { describe, expect, it } from 'vitest';
import {
  customerPriceBps,
  planCustomerPrice,
  CUSTOMER_PRICE_MIN_OPENED,
  type CustomerPriceArm,
} from './customer-price';
import {
  NO_FACTOR_INPUTS,
  NO_PRICE_FACTORS,
  priceFactorBasis,
  priceWithFactors,
  replayPriceFactors,
  type FactorLineInput,
  type PriceCard,
} from './price-factors';

const CARD: PriceCard = {
  version: 1,
  hourlyPence: 4500,
  minimumChargePence: 6000,
  materialsMarkupBps: 1500,
  categoryHourlyPence: {},
  categoryMinimumPence: {},
  areas: { enabled: false, rules: [] },
};
const TAP: FactorLineInput = {
  key: 'tap',
  category: 'plumbing_minor',
  minutes: 90,
  materials: [{ ref: 'sku:mixer-tap-chrome', quantity: 1, unitCostPence: 5500 }],
  categoryMinimumPence: 6000,
};
const SHELF: FactorLineInput = {
  key: 'shelf',
  category: 'shelving',
  minutes: 30,
  materials: [],
  categoryMinimumPence: 5500,
};
const CELL = 'landlord:price_led:new';

describe('the customer_factor rule', () => {
  const lines = [TAP, SHELF];
  const base = priceWithFactors(lines, CARD, NO_PRICE_FACTORS, NO_FACTOR_INPUTS);

  it('moves labour by the cell factor, records it, and the entries still add up', () => {
    const price = priceWithFactors(lines, CARD, NO_PRICE_FACTORS, {
      ...NO_FACTOR_INPUTS,
      customerPrice: { cell: CELL, bps: 300, reachBps: 500 },
    });
    // 120 minutes at £45 an hour is £90 of labour; 3% of it is £2.70.
    expect(price.totalPence - base.totalPence).toBe(Math.round((base.labourPence * 300) / 10_000));
    const entry = price.entries.find((e) => e.name === 'customer_factor')!;
    expect(entry.inputs).toEqual({ cell: CELL, bps: 300, reachBps: 500 });
    expect(entry.effectPence).toBe(price.totalPence - base.totalPence);
    expect(price.lines.reduce((s, l) => s + l.totalPence, 0)).toBe(price.totalPence);
  });

  it('holds a factor beyond its reach to the reach, and a saving to the labour', () => {
    const over = priceWithFactors(lines, CARD, NO_PRICE_FACTORS, {
      ...NO_FACTOR_INPUTS,
      customerPrice: { cell: CELL, bps: 900, reachBps: 200 },
    });
    expect(over.totalPence - base.totalPence).toBe(Math.round((base.labourPence * 200) / 10_000));
    const under = priceWithFactors(lines, CARD, NO_PRICE_FACTORS, {
      ...NO_FACTOR_INPUTS,
      customerPrice: { cell: CELL, bps: -50_000, reachBps: 99_999 },
    });
    expect(under.totalPence).toBe(base.totalPence - base.labourPence);
  });

  it('prices the same again from its basis, and leaves no entry while no factor is set', () => {
    const inputs = { ...NO_FACTOR_INPUTS, customerPrice: { cell: CELL, bps: -200, reachBps: 200 } };
    const price = priceWithFactors(lines, CARD, NO_PRICE_FACTORS, inputs);
    expect(replayPriceFactors(priceFactorBasis(lines, CARD, NO_PRICE_FACTORS, inputs)).totalPence).toBe(
      price.totalPence,
    );
    expect(base.entries.some((e) => e.name === 'customer_factor')).toBe(false);
  });
});

describe('customerPriceBps', () => {
  const at = (centreBps: number, reachBps: number, key: string) =>
    customerPriceBps({ centreBps, reachBps, stepBps: 100, key });

  it('gives a customer the same price every time, and a cell three prices a step apart', () => {
    expect(at(0, 500, 'biz:cust-1')).toBe(at(0, 500, 'biz:cust-1'));
    const seen = new Set(Array.from({ length: 300 }, (_, i) => at(0, 500, `biz:cust-${i}`)));
    expect([...seen].sort((a, b) => a - b)).toEqual([-100, 0, 100]);
  });

  it('never goes past the reach, whatever the centre', () => {
    for (let i = 0; i < 100; i++) {
      expect(Math.abs(at(200, 200, `biz:c${i}`))).toBeLessThanOrEqual(200);
      expect(Math.abs(at(-190, 200, `biz:c${i}`))).toBeLessThanOrEqual(200);
    }
  });
});

describe('planCustomerPrice', () => {
  const arm = (bps: number, opened: number, booked: number, price = 30_000): CustomerPriceArm => ({
    bps,
    opened,
    booked,
    revenuePence: booked * price,
  });
  const plan = (centre: number, arms: CustomerPriceArm[], reachBps = 200) =>
    planCustomerPrice({
      cells: [CELL],
      centres: { [CELL]: centre },
      arms: { [CELL]: arms },
      reachBps,
      stepBps: 100,
      seed: '2026-12-07',
    });

  it('moves nothing and widens nothing when too few links were opened', () => {
    const p = plan(0, [arm(0, 20, 5), arm(100, 20, 15)]);
    expect(CUSTOMER_PRICE_MIN_OPENED).toBeGreaterThan(40);
    expect(p.cells[0]).toMatchObject({ outcome: 'too_little_data', from: 0, to: 0 });
    expect(p.reachBps).toBe(200);
  });

  it('moves one step to a price that clearly earns more per opened link, inside the reach', () => {
    const p = plan(0, [arm(-100, 100, 20), arm(0, 100, 20), arm(100, 100, 40)]);
    expect(p.cells[0]).toMatchObject({ outcome: 'moved', from: 0, to: 100 });
    expect(p.reachBps).toBe(200);
  });

  it('keeps the centre when the prices earn about the same', () => {
    const p = plan(0, [arm(-100, 100, 20), arm(0, 100, 21), arm(100, 100, 20)]);
    expect(p.cells[0]).toMatchObject({ outcome: 'unchanged', to: 0 });
  });

  it('does not take one large job in an arm as proof of a price', () => {
    // Twenty bookings each way; the dearer arm's twentieth was a £30 000 job. The mix of jobs is noise
    // next to a 1% step, so nothing moves.
    const large: CustomerPriceArm = {
      bps: 100,
      opened: 100,
      booked: 20,
      revenuePence: 19 * 30_000 + 3_000_000,
    };
    const p = plan(0, [arm(-100, 100, 20), arm(0, 100, 20), large]);
    expect(p.cells[0]).toMatchObject({ outcome: 'unchanged', to: 0 });
  });

  it('widens the reach by one step only when a proven move arrives at its edge', () => {
    const p = plan(100, [arm(0, 100, 20), arm(100, 100, 20), arm(200, 100, 45)]);
    expect(p.cells[0]).toMatchObject({ outcome: 'widened', from: 100, to: 200 });
    expect(p.reachBps).toBe(300);
  });

  it('never moves a centre by more than one step in a run', () => {
    const p = plan(0, [arm(-100, 100, 5), arm(0, 100, 20), arm(100, 100, 60), arm(300, 100, 90)]);
    expect(Math.abs(p.cells[0]!.to - p.cells[0]!.from)).toBeLessThanOrEqual(100);
  });
});
