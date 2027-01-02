/**
 * Intent (HAO-876 Part 4): a drying wait between two visits where the first visit's work needs one. The
 * wait is the longest of the visit's sub-categories, and work that needs none adds none.
 */
import { describe, expect, it } from 'vitest';
import { DRYING_DAYS, dryingDaysOf, JOB_SUBCATEGORY_LIST } from './job-subcategories';

describe('dryingDaysOf', () => {
  it('is the longest wait of the sub-categories named', () => {
    expect(dryingDaysOf(['plaster_patch', 'plaster_skim', 'paint_walls_ceilings'])).toBe(3);
  });

  it('is nothing for work that needs none, and for no work', () => {
    expect(dryingDaysOf(['paint_walls_ceilings', 'tile_repairs'])).toBe(0);
    expect(dryingDaysOf([])).toBe(0);
  });

  it('names only sub-categories that exist', () => {
    const known = new Set(JOB_SUBCATEGORY_LIST.map((entry) => entry.key));
    expect(Object.keys(DRYING_DAYS).filter((key) => !known.has(key))).toEqual([]);
  });
});
