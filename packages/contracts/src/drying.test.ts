/**
 * Intent (HAO-876 Part 4): a drying wait between two visits where the first visit's work needs one. The
 * wait is the longest of the visit's sub-categories, and work that needs none adds none.
 */
import { describe, expect, it } from 'vitest';
import { DRYING_HOURS, dryingHoursOf, JOB_SUBCATEGORY_LIST } from './job-subcategories';

describe('dryingHoursOf', () => {
  it('is the longest wait of the sub-categories named', () => {
    expect(dryingHoursOf(['plaster_patch', 'plaster_skim', 'paint_walls_ceilings'])).toBe(72);
  });

  it('is nothing for work that needs none, and for no work', () => {
    expect(dryingHoursOf(['paint_walls_ceilings', 'tile_repairs'])).toBe(0);
    expect(dryingHoursOf([])).toBe(0);
  });

  it('names only sub-categories that exist', () => {
    const known = new Set(JOB_SUBCATEGORY_LIST.map((entry) => entry.key));
    expect(Object.keys(DRYING_HOURS).filter((key) => !known.has(key))).toEqual([]);
  });
});
