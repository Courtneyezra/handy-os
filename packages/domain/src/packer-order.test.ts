/** The day packer's order (HAO-876, Part 1): the plan card's rules for who a job goes to. */
import { describe, expect, it } from 'vitest';
import { bandRankOf, packerOrder, type PackerCandidate } from './packer-order';

const base = (partyId: string, over: Partial<PackerCandidate> = {}): PackerCandidate => ({
  partyId,
  bandRank: 2,
  aimGapPence: 12_000,
  addedDriveMinutes: 0,
  firstDay: '2026-11-12',
  rating: null,
  miles: 3,
  daysSinceLastJob: 5,
  holdsPlace: false,
  lastAtProperty: false,
  barred: false,
  lateHandBack: false,
  ...over,
});
const order = (
  list: PackerCandidate[],
  strategy: 'full_days' | 'short_drives' | 'soonest' | 'fair_share',
  sameHandyman = true,
) => packerOrder(list, { strategy, sameHandyman }).map((c) => c.partyId);

// Intent: HAO-876 plan card, "the day packer decides who gets each job": the handyman whose day it fills.
describe('the packer order, full days', () => {
  it('puts the handyman already working nearby ahead of one who would open a day, even when farther away', () => {
    const nearbyFar = base('bea', { bandRank: 0, miles: 6, aimGapPence: 9_000 });
    const emptyNear = base('ann', { bandRank: 2, miles: 2 });
    expect(order([emptyNear, nearbyFar], 'full_days')).toEqual(['bea', 'ann']);
  });

  it('within one band takes the day brought nearest the £200 aim, then the least added drive', () => {
    const a = base('a', { bandRank: 1, aimGapPence: 8_000, addedDriveMinutes: 20 });
    const b = base('b', { bandRank: 1, aimGapPence: 4_000, addedDriveMinutes: 30 });
    const c = base('c', { bandRank: 1, aimGapPence: 4_000, addedDriveMinutes: 12 });
    expect(order([a, b, c], 'full_days')).toEqual(['c', 'b', 'a']);
  });

  it('breaks a complete tie by miles then by party id, whatever order they arrive in', () => {
    const list = [
      base('y', { miles: 4 }),
      base('z', { miles: 4 }),
      base('x', { miles: 4 }),
      base('w', { miles: 9 }),
    ];
    expect(order(list, 'full_days')).toEqual(['x', 'y', 'z', 'w']);
    expect(order([...list].reverse(), 'full_days')).toEqual(['x', 'y', 'z', 'w']);
  });
});

describe('the other strategies', () => {
  it('short drives leads with the least added drive, soonest with the earliest day, fair share with the longest idle', () => {
    const drive = base('drive', { addedDriveMinutes: 2, firstDay: '2026-11-20', daysSinceLastJob: 1 });
    const early = base('early', { addedDriveMinutes: 20, firstDay: '2026-11-10', daysSinceLastJob: 2 });
    const idle = base('idle', { addedDriveMinutes: 30, firstDay: '2026-11-25', daysSinceLastJob: 30 });
    expect(order([early, idle, drive], 'short_drives')[0]).toBe('drive');
    expect(order([drive, idle, early], 'soonest')[0]).toBe('early');
    expect(order([drive, early, idle], 'fair_share')[0]).toBe('idle');
  });

  it('breaks a tie for the handyman who knows the home within a route band, for every strategy', () => {
    for (const strategy of ['short_drives', 'soonest', 'fair_share'] as const)
      expect(order([base('a'), base('knows', { lastAtProperty: true })], strategy)).toEqual(['knows', 'a']);
  });

  it('gives one order for every arrival order when the home, a band and a day pull three ways', () => {
    // Friday knows the home (band 1), Monday is band 2, Wednesday is band 0: a sort that compared the
    // home only inside a band would put Friday over Monday, Monday over Wednesday and Wednesday over Friday.
    const friday = base('fri', { lastAtProperty: true, bandRank: 1, firstDay: '2026-11-13' });
    const monday = base('mon', { bandRank: 2, firstDay: '2026-11-09' });
    const wednesday = base('wed', { bandRank: 0, firstDay: '2026-11-11' });
    const all = [friday, monday, wednesday];
    const permutations = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ].map((i) => i.map((n) => all[n]!));
    const expected = {
      full_days: ['wed', 'fri', 'mon'],
      soonest: ['mon', 'wed', 'fri'],
      short_drives: ['fri', 'wed', 'mon'],
      fair_share: ['fri', 'wed', 'mon'],
    } as const;
    for (const strategy of ['full_days', 'soonest', 'short_drives', 'fair_share'] as const)
      for (const list of permutations) expect(order(list, strategy)).toEqual(expected[strategy]);
  });

  it('fair share treats a handyman never given a job as the longest idle', () => {
    const never = base('never', { daysSinceLastJob: null });
    const long = base('long', { daysSinceLastJob: 60 });
    expect(order([long, never], 'fair_share')).toEqual(['never', 'long']);
  });
});

// Intent: the captain's answers on the plan card: same handyman first, late hand-back last but bookable.
describe('who comes first and last regardless of strategy', () => {
  it('puts the handyman who last worked at the home first among those in one route band', () => {
    const knows = base('knows', { lastAtProperty: true, miles: 9 });
    const other = base('other', { miles: 1 });
    expect(order([other, knows], 'full_days')).toEqual(['knows', 'other']);
    expect(order([other, knows], 'full_days', false)).toEqual(['other', 'knows']);
  });

  it('keeps a strictly better route band ahead of the handyman who knows the home', () => {
    const knows = base('knows', { lastAtProperty: true, bandRank: 2 });
    const nearby = base('nearby', { bandRank: 0 });
    expect(order([knows, nearby], 'full_days')).toEqual(['nearby', 'knows']);
  });

  it('puts a late hand-back after everyone else, still in the list, and a barred handyman last of all', () => {
    const late = base('late', { bandRank: 0, lateHandBack: true });
    const barred = base('barred', { bandRank: 0, barred: true });
    const plain = base('plain', { bandRank: 3 });
    expect(order([barred, late, plain], 'full_days')).toEqual(['plain', 'late', 'barred']);
  });

  it('keeps the handyman already holding the job first, ahead of a better fit', () => {
    const holder = base('holder', { bandRank: 3, holdsPlace: true });
    const best = base('best', { bandRank: 0 });
    expect(order([best, holder], 'full_days')).toEqual(['holder', 'best']);
  });
});

describe("a day's route band rank, as the quote page reads its bands", () => {
  const bands = { nearbyMaxAddedMinutes: 10, farRoundTripMinutes: 40 };
  it('is nearby, worked, new day or far new day', () => {
    expect(bandRankOf(bands, { jobsThatDay: 2, addedDriveMinutes: 10 })).toBe(0);
    expect(bandRankOf(bands, { jobsThatDay: 2, addedDriveMinutes: 11 })).toBe(1);
    expect(bandRankOf(bands, { jobsThatDay: 0, addedDriveMinutes: 40 })).toBe(2);
    expect(bandRankOf(bands, { jobsThatDay: 0, addedDriveMinutes: 41 })).toBe(3);
  });
});
