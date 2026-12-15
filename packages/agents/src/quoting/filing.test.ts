/**
 * How the AI files a line (HAO-886): to a category and the sub-categories inside it, with gas work
 * filed to none. The live scoring is `pnpm evals:filing --live`; this proves the reading and scoring
 * around a scripted model.
 */
import { describe, expect, it } from 'vitest';
import { JOB_SUBCATEGORY_LIST } from '@handy-os/contracts';
import { FakeModelClient } from '../models/clients';
import { FILING_CASES } from './filing-cases';
import { FILING_GUIDE, fileLine, scoreFilings, settleFiling } from './filing';

const says = (answer: object) => new FakeModelClient({ specialist: () => answer });

describe('filing a line', () => {
  it('tells the model every sub-category by key, under its category', () => {
    for (const entry of JOB_SUBCATEGORY_LIST) expect(FILING_GUIDE).toContain(`${entry.key} (${entry.label}`);
  });

  it('files a line to the category and the sub-categories of it the model names', async () => {
    const filed = await fileLine(
      says({ gas: false, category: 'plumbing_minor', subcategories: ['taps', 'light_fittings'] }),
      'Fit an electric shower and replace the bath tap',
    );
    expect(filed).toMatchObject({ gas: false, category: 'plumbing_minor', subcategories: ['taps'] });
  });

  it('files a category the list does not hold to other, and gas work to none', async () => {
    expect(
      await fileLine(says({ gas: false, category: 'roofing', subcategories: [] }), 'Re-tile the roof'),
    ).toMatchObject({ category: 'other', subcategories: [] });
    expect(
      await fileLine(
        says({ gas: true, category: 'plumbing_minor', subcategories: ['taps'] }),
        'Service the boiler',
      ),
    ).toMatchObject({ gas: true, subcategories: [] });
    expect(settleFiling(null, ['taps'])).toEqual({ category: 'other', subcategories: [] });
  });

  it('has an invented line for every sub-category, with near misses and gas work', () => {
    const covered = new Set(FILING_CASES.map((c) => c.subcategory));
    for (const entry of JOB_SUBCATEGORY_LIST) expect(covered).toContain(entry.key);
    expect(FILING_CASES.filter((c) => c.gas).length).toBeGreaterThan(0);
    expect(FILING_CASES.every((c) => c.words.length > 10)).toBe(true);
  });

  it('scores right categories, right sub-categories and gas work filed', () => {
    const cases = [
      { category: 'plumbing_minor', subcategory: 'taps' },
      { category: 'electrical_minor', subcategory: 'light_fittings' },
      { category: 'painting', subcategory: null },
      { category: null, subcategory: null, gas: true as const },
      { category: null, subcategory: null, gas: true as const },
    ] as const;
    const score = scoreFilings(cases, [
      { gas: false, category: 'plumbing_minor', subcategories: ['taps'] },
      // Right category, the neighbouring sub-category.
      { gas: false, category: 'electrical_minor', subcategories: ['sockets_switches'] },
      { gas: false, category: 'painting', subcategories: [] },
      { gas: true, category: 'other', subcategories: [] },
      { gas: false, category: 'plumbing_minor', subcategories: ['radiators_valves'] },
    ]);
    expect(score).toEqual({ total: 3, categoryRight: 3, subcategoryRight: 2, gasFiled: 1, gasLines: 2 });
  });
});
