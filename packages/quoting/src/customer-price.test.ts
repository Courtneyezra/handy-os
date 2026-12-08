// Intent: HAO-611 piece 12 — a price may follow only three readings: whose property, whether the
// customer said they are comparing or watching cost, and whether they have paid before. Urgency,
// concerns, who pays and the level of detail they asked for leave the cell, and so the price, as it was.
import { describe, expect, it } from 'vitest';
import { cellOf } from './customer-price';

const fact = (dimension: string, value: string) => ({
  dimension,
  value,
  status: 'confirmed',
  polarity: 'asserted',
  observedAt: '2026-12-01T10:00:00.000Z',
});
const record = (...facts: ReturnType<typeof fact>[]) => ({ context: { picture: { facts } } });

describe('the customer price cell', () => {
  const base = record(fact('property', 'landlord'), fact('priceSensitivity', 'explicitly_comparing'));

  it('is built from whose property, price leaning and whether they have booked before', () => {
    expect(cellOf(base, false)).toBe('landlord:price_led:new');
    expect(cellOf(base, true)).toBe('landlord:price_led:returning');
    expect(cellOf(record(fact('property', 'business_premises')), false)).toBe('business_premises:other:new');
    expect(cellOf(null, false)).toBe('unknown:other:new');
  });

  it.each([
    ['danger', fact('urgency', 'danger')],
    ['urgent', fact('urgency', 'urgent')],
    ['a worry about timing', fact('concerns', 'timing')],
    ['a different payer', fact('payer', 'distinct')],
    ['a request for detail', fact('detail', 'detailed')],
  ])('is unchanged by %s', (_, extra) => {
    const withExtra = record(...(base.context.picture.facts as ReturnType<typeof fact>[]), extra);
    expect(cellOf(withExtra, false)).toBe(cellOf(base, false));
  });
});
