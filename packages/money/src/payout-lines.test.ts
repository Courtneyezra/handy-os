/** Labour and materials are separated per line before anything is withheld (PRD requirement 24). */
import { describe, expect, it } from 'vitest';
import { payoutLines } from './payout-rules';
import { pricedLine } from './vat';

describe('payoutLines', () => {
  it('separates labour from materials per line and sums each', () => {
    const split = payoutLines([
      pricedLine('general_repairs', 'labour', 8600),
      pricedLine('general_repairs', 'materials', 1500),
      pricedLine('tiling', 'labour', 12000),
      pricedLine('tiling', 'materials', 4000),
      pricedLine('reschedule_fee', 'fee', 1500),
    ]);
    expect(split.lines).toEqual([
      { category: 'general_repairs', labourPence: 8600, materialsPence: 1500 },
      { category: 'tiling', labourPence: 12000, materialsPence: 4000 },
      { category: 'reschedule_fee', labourPence: 0, materialsPence: 0 },
    ]);
    expect(split.labourPence).toBe(20600);
    expect(split.materialsPence).toBe(5500);
  });

  it('refuses a line that is not whole pence', () => {
    expect(() => payoutLines([{ ...pricedLine('tiling', 'labour', 100), grossPence: 10.5 }])).toThrow();
  });
});
