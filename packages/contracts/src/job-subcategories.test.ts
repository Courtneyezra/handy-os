/**
 * The closed list of sub-categories (HAO-869's plan, approved: 81 sub-categories under 27 categories,
 * 20 of them split where the skills differ and 7 narrow ones with a single answer).
 */
import { describe, expect, it } from 'vitest';
import {
  JOB_SUBCATEGORY_LIST,
  isJobSubcategory,
  subcategoriesAcross,
  subcategoriesFor,
  subcategoriesOf,
} from './job-subcategories';
import { JOB_CATEGORIES } from './vocabulary';

describe('the sub-category list', () => {
  const filed = JOB_CATEGORIES.filter((category) => category !== 'other');

  it('holds the 81 sub-categories under the 27 categories, and none under other', () => {
    expect(JOB_SUBCATEGORY_LIST).toHaveLength(81);
    expect(new Set(JOB_SUBCATEGORY_LIST.map((entry) => entry.key)).size).toBe(81);
    expect(filed).toHaveLength(27);
    expect(subcategoriesOf('other')).toEqual([]);
    const sizes = filed.map((category) => subcategoriesOf(category).length);
    expect(sizes.filter((size) => size > 1)).toHaveLength(20);
    expect(sizes.filter((size) => size === 1)).toHaveLength(7);
  });

  it('adds windows, appliances, paving and decking, and sheds and garden buildings as categories', () => {
    for (const category of ['windows', 'appliances', 'paving_decking', 'garden_buildings'] as const)
      expect(JOB_CATEGORIES).toContain(category);
  });

  it('keeps a line’s sub-categories only when they belong to its category', () => {
    expect(isJobSubcategory('taps')).toBe(true);
    expect(isJobSubcategory('plumbing_minor')).toBe(false);
    expect(subcategoriesFor('plumbing_minor', ['taps', 'light_fittings', 'taps', 7, null])).toEqual(['taps']);
    expect(subcategoriesFor('other', ['taps'])).toEqual([]);
    expect(subcategoriesFor('electrical_minor', undefined)).toEqual([]);
  });
});

describe('skills across trades', () => {
  it('keeps every named sub-category from any trade, once each, for a moved-over line', () => {
    expect(subcategoriesAcross(['taps', 'light_fittings', 'taps', 'nonsense', 7, null])).toEqual([
      'taps',
      'light_fittings',
    ]);
    // A line filed by the quote agent keeps only its own category's.
    expect(subcategoriesFor('plumbing_minor', ['taps', 'light_fittings'])).toEqual(['taps']);
  });
});
