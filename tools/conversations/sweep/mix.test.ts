/**
 * The weighted mix (HAO-952 part 1): the weights the audit proposed, a draw that is the same every
 * time for the same seed, and the five kinds of customer the fixed rotation never played.
 */
import { describe, expect, it } from 'vitest';
import { MIX_PERSONAS } from './mix-personas';
import { allocate, groupOf, pickByMix, readMix, type Mix } from './mix';
import { PERSONAS } from './personas';

const mix = readMix();
const pool = [...PERSONAS, ...MIX_PERSONAS];
const shareOf = (prefix: string) =>
  mix.groups.filter((g) => g.id.startsWith(prefix)).reduce((sum, g) => sum + g.weight, 0);

describe('mix.json', () => {
  it("holds the audit's shares per hundred: 50 write first, 20 phone first, 18 not customers, 12 must pass", () => {
    expect([shareOf('write.'), shareOf('phone.'), shareOf('not_customer.'), shareOf('must_pass.')]).toEqual([
      50, 20, 18, 12,
    ]);
    expect(mix.groups.reduce((sum, g) => sum + g.weight, 0)).toBe(100);
  });
  it('marks exactly the must-pass groups as held to 100%', () => {
    expect(mix.groups.filter((g) => g.mustPass).map((g) => g.id)).toEqual(
      mix.groups.filter((g) => g.id.startsWith('must_pass.')).map((g) => g.id),
    );
  });
});

describe('allocate', () => {
  it('gives the groups their share and shares the rounding out so the count is exact', () => {
    const small: Mix = {
      note: 'x',
      groups: [
        { id: 'a.one', weight: 1, basis: 'x' },
        { id: 'a.two', weight: 1, basis: 'x' },
        { id: 'a.three', weight: 1, basis: 'x' },
      ],
    };
    expect([...allocate(small, 10).values()]).toEqual([4, 3, 3]);
    expect([...allocate(mix, 100).values()]).toEqual(mix.groups.map((g) => g.weight));
    expect([...allocate(mix, 37).values()].reduce((a, b) => a + b, 0)).toBe(37);
  });
});

describe('pickByMix', () => {
  it('draws 100 customers in the mix, none short, and the same ones for the same seed', () => {
    const draw = pickByMix(pool, mix, 100, 7);
    expect(draw.short).toEqual({});
    expect(draw.chosen).toHaveLength(100);
    expect(draw.counts).toEqual(Object.fromEntries(mix.groups.map((g) => [g.id, g.weight])));
    expect(new Set(draw.chosen.map((p) => p.id)).size).toBe(100);
    expect(pickByMix(pool, mix, 100, 7).chosen.map((p) => p.id)).toEqual(draw.chosen.map((p) => p.id));
    expect(pickByMix(pool, mix, 100, 8).chosen.map((p) => p.id)).not.toEqual(draw.chosen.map((p) => p.id));
  });
  it('draws each customer from the group it is asked for', () => {
    const draw = pickByMix(pool, mix, 100, 1);
    const wanted = new Map(mix.groups.map((g) => [g.id, g.weight]));
    const got = new Map<string, number>();
    for (const p of draw.chosen) got.set(groupOf(p)!, (got.get(groupOf(p)!) ?? 0) + 1);
    expect(got).toEqual(wanted);
  });
  it('says so when a group has fewer customers than its share', () => {
    const only = pool.filter((p) => groupOf(p) !== 'write.after_quote' || p.id.endsWith('door-sticking'));
    const draw = pickByMix(only, mix, 100, 1);
    expect(draw.short['write.after_quote']).toBeGreaterThan(0);
    expect(draw.chosen.length).toBeLessThan(100);
  });
});

describe('the customers the weighted run adds', () => {
  it('are kept out of the fixed rotation, with their own ids and drama phone numbers', () => {
    const rotation = new Set(PERSONAS.map((p) => p.id));
    const phones = new Set(PERSONAS.map((p) => p.phone));
    for (const p of MIX_PERSONAS) {
      expect(rotation.has(p.id)).toBe(false);
      expect(phones.has(p.phone)).toBe(false);
      expect(p.phone).toMatch(/^\+447700900\d{3}$/);
    }
    expect(new Set(MIX_PERSONAS.map((p) => p.id)).size).toBe(MIX_PERSONAS.length);
    expect(new Set(MIX_PERSONAS.map((p) => p.phone)).size).toBe(MIX_PERSONAS.length);
  });
  it('carry on after the quote for between one and six more turns', () => {
    const carrying = MIX_PERSONAS.filter((p) => p.afterQuote);
    expect(carrying.length).toBeGreaterThanOrEqual(12);
    for (const p of carrying) {
      expect(p.afterQuote!.turns).toBeGreaterThanOrEqual(1);
      expect(p.afterQuote!.turns).toBeLessThanOrEqual(6);
      expect(p.afterQuote!.fake.length).toBeGreaterThan(0);
    }
  });
  it('cover every new kind: after the quote, staff stepping in, phone first, and not a customer', () => {
    const groups = new Set(MIX_PERSONAS.map((p) => p.mix));
    for (const g of [
      'write.after_quote',
      'write.staff_step_in',
      'phone.answered',
      'phone.unanswered',
      'phone.asks_call_in_chat',
      'not_customer.sales_pitch',
      'not_customer.wrong_number',
      'not_customer.job_seeker_supplier',
    ])
      expect(groups.has(g)).toBe(true);
  });
  it('expect no quote from anyone who is not a customer', () => {
    for (const p of MIX_PERSONAS.filter((x) => x.mix?.startsWith('not_customer.'))) {
      expect(p.quoteExpected).toBe(false);
      expect(p.scripted[1]).toBeTruthy();
    }
  });
});
