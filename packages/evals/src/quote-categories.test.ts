/**
 * The quote fixtures cover the job categories real jobs need most (HAO-2009: the quote bench's
 * categories had no verified frequency ranking). The ranking is production's, in quote-categories.json.
 */
import { describe, expect, it } from 'vitest';
import { loadFixtures } from './fixtures';
import { BUSIEST_SHARE, busiestCategories, readQuoteCategories } from './quote-categories';

describe('the busiest job categories', () => {
  const ranking = readQuoteCategories();
  const busiest = busiestCategories(ranking);
  const counts: Record<string, number> = { ...ranking.categories };
  const jobs = (categories: string[]) => categories.reduce((sum, c) => sum + counts[c]!, 0);
  const total = jobs(Object.keys(counts));

  it('are the busiest first, just enough of them to make up the covered share of jobs', () => {
    expect(jobs(busiest)).toBeGreaterThanOrEqual(BUSIEST_SHARE * total);
    expect(jobs(busiest.slice(0, -1))).toBeLessThan(BUSIEST_SHARE * total);
    const least = Math.min(...busiest.map((c) => counts[c]!));
    const chosen = new Set<string>(busiest);
    const quieter = Object.keys(counts).filter((c) => !chosen.has(c));
    expect(quieter.filter((c) => counts[c]! > least)).toEqual([]);
  });

  it('each have a regression quote fixture with a line in that category', () => {
    const covered = new Set(
      loadFixtures('quote')
        .fixtures.filter((f) => f.suite === 'regression')
        .flatMap((f) => f.expected_quote.lines.flatMap((line) => (line.category ? [line.category] : []))),
    );
    expect(busiest.filter((c) => !covered.has(c))).toEqual([]);
  });
});
