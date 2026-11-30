/**
 * The team strip's rows (the quote page team strip): no name or role splits mid-word for want of a
 * column, and nobody stands on a row alone while three fit across. The widths are the ones a browser
 * draws in the page's font: the strip is 270px wide on a 360px phone and 230px on a 320px one,
 * "Matthew" is 61px and "Christopher" 82px. A wide screen's price card gives it 454px. Each column
 * keeps 4px of itself as padding.
 */
import { TEAM_MAX } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { teamLayout, type StripSpace } from './team-layout';

const sizes = Array.from({ length: TEAM_MAX }, (_, i) => i + 1);

const rowSizes = (size: number, space: StripSpace) => {
  const rows: number[] = [];
  for (const { row } of teamLayout(size, space).places) rows[row - 1] = (rows[row - 1] ?? 0) + 1;
  return rows;
};

const fourAcross = [[1], [2], [3], [4], [3, 2], [3, 3], [4, 3], [4, 4]];
const threeAcross = [[1], [2], [3], [2, 2], [3, 2], [3, 3], [3, 2, 2], [3, 3, 2]];
const twoAcross = [[1], [2], [2, 1], [2, 2], [2, 2, 1], [2, 2, 2], [2, 2, 2, 1], [2, 2, 2, 2]];

describe('the team strip’s rows', () => {
  it.each([
    ['"Matthew" on a 360px phone', { width: 270, longestWord: 61 }, fourAcross],
    ['"Matthew" on a wide screen', { width: 454, longestWord: 61 }, fourAcross],
    ['"Matthew" on a 320px phone', { width: 230, longestWord: 61 }, threeAcross],
    ['"Christopher" on a 360px phone', { width: 270, longestWord: 82 }, threeAcross],
    ['"Christopher" on a 320px phone', { width: 230, longestWord: 82 }, twoAcross],
  ])('stands as many across as hold %s whole, in near-equal rows', (_case, space, expected) => {
    expect(sizes.map((size) => rowSizes(size, space))).toEqual(expected);
    for (const size of sizes)
      expect(teamLayout(size, space).columnWidth).toBeGreaterThanOrEqual(space.longestWord + 4);
  });

  it('draws a column no wider than it needs, and no wider than its share of the strip', () => {
    expect(teamLayout(3, { width: 270, longestWord: 61 }).columnWidth).toBe(76);
    expect(teamLayout(8, { width: 270, longestWord: 61 }).columnWidth).toBe(67.5);
    expect(teamLayout(3, { width: 270, longestWord: 82 }).columnWidth).toBe(86);
  });

  it('centres a shorter row under a longer one, each person two half-columns wide', () => {
    const layout = teamLayout(5, { width: 270, longestWord: 61 });
    expect(layout.columns).toBe(3);
    expect(layout.places.map((place) => place.start)).toEqual([1, 3, 5, 2, 4]);
  });
});
