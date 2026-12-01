/**
 * What a quote line's words settle. The intent is the founder's pricing decisions of November 2026:
 * a TV mount's cable work and bracket sit on the TV line, a line saying we supply materials carries
 * their cost or an allowance, a battery-powered device is general fixing and not minor electrical,
 * and floorboard work prices as flooring or carpentry. Invented lines.
 */
import { describe, expect, it } from 'vitest';
import {
  chargedOnTopOfTvMount,
  lineCategory,
  mountsTv,
  saysWeSupply,
  tvExtraLines,
} from './quote-line-rules';

describe('a line that puts a TV up', () => {
  it.each([
    'Wall mount 55in TV',
    'Mount your TV on the living room wall',
    'Hang a 65" television on the chimney breast',
    'Re-hang the telly in the bedroom',
    'TV wall mounting with cable concealment',
    'Mount TV and soundbar',
    'Mount TV above the fireplace',
    'Mount a 55 in TV',
    'Supply and wall mount a TV',
    'Remove the old TV mount and re-hang the TV',
    'Supply a TV wall mount and hang the TV',
  ])('is %s', (description) => {
    expect(mountsTv(description)).toBe(true);
  });

  it.each([
    'Hide TV cables in trunking',
    'Tidy the cables behind the mounted TV',
    'Supply and fit TV bracket',
    'Fit TV wall bracket',
    'Fit a TV wall mount bracket',
    'Fit a TV aerial',
    'Fit a socket behind the TV',
    'Assemble TV stand',
    'Install a TV unit',
    'Remove the old TV bracket',
    'Fit a shelf above the TV',
    'Fit a light above the TV',
    'Fit a curtain pole above the TV',
    'Fit a light over the TV',
    'Fit a shelf below the TV',
    'Fit a shelf beneath the TV',
    'Fit a lamp beside the TV',
    'Fit a shelf next to the TV',
    'Fit lights around the TV',
    'Fit a mirror opposite the TV',
    'Fit shelves by the TV',
    'Fit a shelf on the TV wall',
    'Move the cables from the TV',
    'Fit shelves in the TV room',
    'Fit a socket at TV height',
    'Supply a TV wall mount',
    'Supply TV mounting kit',
    'Supply and fit a TV wall mount',
    'Supply a wall mount for the TV',
    'Remove the old TV wall mount',
  ])('is not %s', (description) => {
    expect(mountsTv(description)).toBe(false);
  });
});

describe('the lines that belong on a TV mount’s line', () => {
  const mount = { category: 'tv_mounting', description: 'Wall mount 55in TV' };

  it.each([
    ['general_fixing', 'Hide TV cables in trunking'],
    ['electrical_minor', 'Conceal the TV wiring in the wall'],
    ['tv_mounting', 'Supply a tilting bracket'],
    ['tv_mounting', 'Run cables in trunking'],
    ['tv_mounting', 'Supply a TV wall mount'],
    ['general_fixing', 'Supply TV mounting kit'],
    ['tv_mounting', 'Supply a wall mount for the TV'],
  ])('include a %s line to %s', (category, description) => {
    expect([...tvExtraLines([mount, { category, description }])]).toEqual([[1, 0]]);
  });

  it('are found wherever the mount is listed', () => {
    expect([
      ...tvExtraLines([{ category: 'general_fixing', description: 'Hide TV cables in trunking' }, mount]),
    ]).toEqual([[0, 1]]);
  });

  it.each([
    ['electrical_minor', 'Fit a new socket behind the TV for its cables'],
    ['tv_mounting', 'Run a new aerial cable to the TV'],
    ['shelving', 'Fit a shelf bracket'],
    ['tv_mounting', 'Mount a second TV in the bedroom with a bracket'],
  ])('leave a %s line to %s on its own', (category, description) => {
    expect(tvExtraLines([mount, { category, description }]).size).toBe(0);
  });

  it('are none on a quote that mounts no TV', () => {
    expect(
      tvExtraLines([
        { category: 'tv_mounting', description: 'Hide TV cables in trunking' },
        { category: 'general_fixing', description: 'Tidy the cables behind the mounted TV' },
      ]).size,
    ).toBe(0);
  });
});

// The captain's choice at review: cable time is charged on top of a mount's £120.
describe('a TV extra’s time', () => {
  it.each([
    'Hide TV cables in trunking',
    'Tidy the wiring behind the TV',
    'Remove the old TV bracket',
    'Take down the old wall bracket',
  ])('is charged on top of the mount: %s', (description) => {
    expect(chargedOnTopOfTvMount(description)).toBe(true);
  });

  it.each(['Supply a tilting bracket', 'Fit TV wall bracket', 'Supply TV mounting kit'])(
    'is the mount itself: %s',
    (description) => {
      expect(chargedOnTopOfTvMount(description)).toBe(false);
    },
  );
});

describe('the category a line prices under', () => {
  it.each([
    ['general_fixing', 'Wall mount 55in TV', [], 'tv_mounting'],
    ['electrical_minor', 'Mount the TV above the fireplace', [], 'tv_mounting'],
    ['carpentry', 'Mount TV on a new oak panel', [], 'carpentry'],
    ['electrical_minor', 'Replace the battery smoke alarm', [], 'general_fixing'],
    ['electrical_minor', 'Replace the smoke alarm in the hall', ['It is battery powered'], 'general_fixing'],
    ['electrical_minor', 'Fit a wireless doorbell', ['Battery powered, not wired in'], 'general_fixing'],
    ['electrical_minor', 'Fit a mains smoke alarm with battery backup', [], 'electrical_minor'],
    ['electrical_minor', 'Replace a hallway light', ['Hard-wired, no batteries'], 'electrical_minor'],
    ['electrical_minor', 'Replace a light switch', [], 'electrical_minor'],
    ['general_fixing', 'Refit loose floorboards on the landing', [], 'carpentry'],
    ['other', 'Replace two damaged floor boards', [], 'carpentry'],
    ['flooring', 'Refit floorboards across the whole floor', [], 'flooring'],
    ['general_fixing', 'Adjust a sticking door', [], 'general_fixing'],
    ['general_fixing', 'Fit a shelf above the TV', [], 'general_fixing'],
    ['electrical_minor', 'Fit a light above the TV', [], 'electrical_minor'],
  ] as const)('takes %s for "%s" %j as %s', (chosen, description, detail, expected) => {
    expect(lineCategory(chosen, description, detail)).toBe(expected);
  });
});

describe('words that say we supply a material', () => {
  it.each([
    'Refit floorboards across the whole floor, boards supplied by us',
    'We will supply the new handle',
    'We’ll provide all fixings',
    'Handyman to supply the silicone',
    'Supply and fit a new door handle',
    'Materials included',
    'Materials supplied by us',
    'We supply a matt finish paint',
    'We will supply the paint and finish the wall',
    'We provide the boards, with a 12-month guarantee',
  ])('include "%s"', (words) => {
    expect(saysWeSupply([words])).toBe(true);
  });

  it.each([
    'Boards are not supplied by us',
    'We will not supply the boards',
    'We do not supply and fit worktops',
    'Customer supplies the tap',
    'No materials included',
    'Materials are not included',
    'Fit the shelves you have bought',
    'Materials supplied by the customer',
    'Materials are supplied by the client',
    'Materials supplied by you',
    'The customer will supply and fit the blinds',
    'We provide a 12-month guarantee',
    'We will provide a clean finish',
    'We provide a free quote for any extra work',
    'A 12-month guarantee is provided by us',
  ])('do not include "%s"', (words) => {
    expect(saysWeSupply([words])).toBe(false);
  });

  it('are read from any of the line’s words', () => {
    expect(saysWeSupply(['Refit floorboards', 'We supply the replacement boards'])).toBe(true);
    expect(saysWeSupply(['Refit floorboards', 'The customer has the boards'])).toBe(false);
  });
});
