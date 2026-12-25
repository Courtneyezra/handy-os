/**
 * How the AI files a line: to a category and the sub-categories inside it, with gas work
 * filed to none. The live scoring is `pnpm evals:filing --live`; this proves the reading and scoring
 * around a scripted model.
 */
import { namesGasWork } from '@handy-os/desk';
import { describe, expect, it } from 'vitest';
import { JOB_SUBCATEGORY_LIST } from '@handy-os/contracts';
import { FakeModelClient } from '../models/clients';
import { FILING_CASES, NEAR_MISSES } from './filing-cases';
import { FILING_GUIDE, fileLine, filingRight, scoreFilings, settleFiling } from './filing';

const says = (answer: object) => new FakeModelClient({ specialist: () => answer });

describe('filing a line', () => {
  it('tells the model every sub-category by key, on the line of its own category', () => {
    const lines = FILING_GUIDE.split('\n');
    for (const entry of JOB_SUBCATEGORY_LIST) {
      const own = lines.find((line) => line.startsWith(`${entry.category}: `));
      expect(own, entry.category).toContain(`${entry.key} (${entry.label}`);
    }
  });

  it('files a line to one category and every skill the model names, across trades', async () => {
    const filed = await fileLine(
      says({ gas: false, category: 'plumbing_minor', subcategories: ['taps', 'light_fittings', 'nonsense'] }),
      'Fit an electric shower and replace the bath tap',
    );
    expect(filed).toMatchObject({
      gas: false,
      category: 'plumbing_minor',
      subcategories: ['taps', 'light_fittings'],
    });
  });

  it('files gas work to none even when the model says it is not gas', async () => {
    const filed = await fileLine(
      says({ gas: false, category: 'plumbing_minor', subcategories: ['leaks_pipes'] }),
      'Repair the gas boiler that keeps losing pressure',
    );
    expect(filed).toMatchObject({ gas: true, subcategories: [] });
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
    expect(settleFiling(null, [])).toEqual({ category: 'other', subcategories: [] });
  });

  it('has an invented line for every sub-category, with near misses and gas work', () => {
    const covered = new Set(FILING_CASES.map((c) => c.subcategory));
    for (const entry of JOB_SUBCATEGORY_LIST) expect(covered).toContain(entry.key);
    expect(FILING_CASES.filter((c) => c.gas).length).toBeGreaterThan(0);
    // Near misses stay in the set: the battery alarm that is not electrical work is the one the guide calls out.
    expect(NEAR_MISSES.length).toBeGreaterThanOrEqual(8);
    expect(NEAR_MISSES).toContainEqual({
      words: 'Fit a battery smoke alarm in the hall',
      category: 'general_fixing',
      subcategory: 'hooks_rails',
    });
    // What the live eval plays is FILING_CASES, so the near misses count only where that list holds them.
    for (const miss of NEAR_MISSES) expect(FILING_CASES).toContain(miss);
    expect(FILING_CASES.some((c) => (c.also?.length ?? 0) > 0)).toBe(true);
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

  it('counts an extra skill as wrong and a missing second trade as wrong', () => {
    const want = {
      category: 'bathroom_fitting',
      subcategory: 'shower_screens',
      also: ['sockets_switches'],
    } as const;
    const right = {
      gas: false,
      category: 'bathroom_fitting',
      subcategories: ['sockets_switches', 'shower_screens'],
    } as const;
    expect(filingRight(want, right)).toEqual({ category: true, subcategories: true });
    expect(filingRight(want, { ...right, subcategories: ['shower_screens'] }).subcategories).toBe(false);
    expect(
      filingRight(want, { ...right, subcategories: [...right.subcategories, 'taps'] }).subcategories,
    ).toBe(false);
    // Every skill under the right category is not a right answer for a line that names one.
    expect(
      filingRight(
        { category: 'plumbing_minor', subcategory: 'taps' },
        { gas: false, category: 'plumbing_minor', subcategories: ['taps', 'leaks_pipes'] },
      ).subcategories,
    ).toBe(false);
  });

  it('words no case that is not gas work so that the desk’s own gas check would hold it out', () => {
    expect(FILING_CASES.filter((c) => !c.gas && namesGasWork(c.words)).map((c) => c.words)).toEqual([]);
  });
});
