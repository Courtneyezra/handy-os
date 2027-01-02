/**
 * Intent (HAO-876 Part 3, the captain's Approve and build): two handymen share a job only when no one
 * has a yes for every line; each line goes whole to one of them; the partner's part is at most a day.
 * The lines are the NG8 bedroom job's of 9 Dec from the plan card, in HAO-869's sub-categories.
 */
import { expect, it } from 'vitest';
import { teamSplits, type SplitLine } from './team-split';

const LINES: SplitLine[] = [
  { id: 'walls', minutes: 540 },
  { id: 'touch-ups', minutes: 15 },
  { id: 'beds', minutes: 150 },
  { id: 'chairs', minutes: 180 },
  { id: 'lights', minutes: 210 },
  { id: 'doors', minutes: 120 },
  { id: 'curtains', minutes: 180 },
];
const NOT_LIGHTS = LINES.filter((line) => line.id !== 'lights').map((line) => line.id);
const DAY = 540;

it('gives the lead every line they have a yes for and the partner the one line left', () => {
  const a = { partyId: 'a', coveredLineIds: NOT_LIGHTS };
  const b = { partyId: 'b', coveredLineIds: ['lights'] };
  expect(teamSplits(LINES, [a, b], DAY)).toEqual([
    {
      leadPartyId: 'a',
      partnerPartyId: 'b',
      leadLineIds: NOT_LIGHTS,
      partnerLineIds: ['lights'],
      partnerMinutes: 210,
    },
  ]);
});

it('finds no team when the partner would need more than one day', () => {
  const a = { partyId: 'a', coveredLineIds: ['lights'] };
  const b = { partyId: 'b', coveredLineIds: NOT_LIGHTS };
  // A as the lead leaves B 1,305 minutes, more than a day; B as the lead leaves A's 210.
  expect(teamSplits(LINES, [a, b], DAY).map((split) => split.leadPartyId)).toEqual(['b']);
  expect(teamSplits(LINES, [a, b], 200)).toEqual([]);
});

it('never splits a line: a partner with only part of what is left is no partner', () => {
  const lead = { partyId: 'lead', coveredLineIds: ['walls', 'beds'] };
  const half = { partyId: 'half', coveredLineIds: ['doors', 'curtains'] };
  expect(teamSplits(LINES, [lead, half], 10_000)).toEqual([]);
});

it('needs no team where one handyman has a yes for every line, and none where nobody has a yes for a line', () => {
  const all = { partyId: 'all', coveredLineIds: LINES.map((line) => line.id) };
  const some = { partyId: 'some', coveredLineIds: ['lights'] };
  expect(teamSplits(LINES, [all, some], 10_000).map((split) => split.leadPartyId)).toEqual(['some']);
  expect(teamSplits(LINES, [all, some], 10_000)[0]!.partnerPartyId).toBe('all');
  const a = { partyId: 'a', coveredLineIds: NOT_LIGHTS };
  expect(teamSplits(LINES, [a], DAY)).toEqual([]);
  expect(teamSplits(LINES, [a, { partyId: 'none', coveredLineIds: [] }], DAY)).toEqual([]);
});

it('orders the splits by the partner’s minutes, then by id, the same on every read', () => {
  const lines: SplitLine[] = [
    { id: 'x', minutes: 60 },
    { id: 'y', minutes: 120 },
  ];
  const x1 = { partyId: 'p1', coveredLineIds: ['x'] };
  const y1 = { partyId: 'p2', coveredLineIds: ['y'] };
  const x2 = { partyId: 'p3', coveredLineIds: ['x'] };
  const found = teamSplits(lines, [y1, x1, x2], DAY).map((s) => `${s.leadPartyId}>${s.partnerPartyId}`);
  expect(found).toEqual(['p2>p1', 'p2>p3', 'p1>p2', 'p3>p2']);
});
