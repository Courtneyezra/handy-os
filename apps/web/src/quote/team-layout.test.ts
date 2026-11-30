/**
 * The team strip's rows (the quote page team strip): on a phone nobody stands on a row alone and no
 * name or role has to split mid-word for want of a column.
 */
import { TEAM_MAX } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { teamLayout } from './team-layout';

const team = (size: number, first: { firstName: string; role: string }) =>
  Array.from({ length: size }, (_, i) => ({
    ...(i === 0 ? first : { firstName: 'Bo', role: 'Tiling' }),
    photoUrl: `https://api.example.invalid/t/${i}`,
  }));

const rowSizes = (members: ReturnType<typeof team>) => {
  const sizes: number[] = [];
  for (const { row } of teamLayout(members).places) sizes[row - 1] = (sizes[row - 1] ?? 0) + 1;
  return sizes;
};

const sizes = Array.from({ length: TEAM_MAX }, (_, i) => i + 1);

describe('the team strip’s rows', () => {
  it('stands short names up to four across, in near-equal rows', () => {
    expect(sizes.map((n) => rowSizes(team(n, { firstName: 'Matthew', role: 'Plastering' })))).toEqual([
      [1],
      [2],
      [3],
      [4],
      [3, 2],
      [3, 3],
      [4, 3],
      [4, 4],
    ]);
  });

  it.each([
    ['a first name over seven letters', { firstName: 'Mohammed', role: 'Tiling' }],
    ['a role word over ten letters', { firstName: 'Ada', role: 'Head Plasterboarding' }],
  ])('stands a team with %s at most three across, with nobody alone', (_why, first) => {
    expect(sizes.map((n) => rowSizes(team(n, first)))).toEqual([
      [1],
      [2],
      [3],
      [2, 2],
      [3, 2],
      [3, 3],
      [3, 2, 2],
      [3, 3, 2],
    ]);
  });

  it('centres a shorter row under a longer one, each person two half-columns wide', () => {
    const layout = teamLayout(team(5, { firstName: 'Ada', role: 'Tiling' }));
    expect(layout.columns).toBe(3);
    expect(layout.places.map((place) => place.start)).toEqual([1, 3, 5, 2, 4]);
  });
});
