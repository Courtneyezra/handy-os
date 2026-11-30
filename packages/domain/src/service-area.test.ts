/** The service area's matching rules: a full postcode, an outward code or a place name against the areas. */
import { describe, expect, it } from 'vitest';
import {
  coverageOf,
  placeKey,
  outwardCodeOf,
  serviceAreaProblems,
  type ServiceAreaShape,
} from './service-area';

const AREAS: ServiceAreaShape[] = [
  {
    name: 'Nottingham',
    districts: ['NG1', 'NG2', 'NG3', 'NG7', 'NG8', 'NG9', 'NG10', 'NG11', 'NG16'],
    places: [
      'Beeston',
      'West Bridgford',
      'Arnold',
      'Carlton',
      'Hucknall',
      'Long Eaton',
      'Radcliffe on Trent',
    ],
  },
  {
    name: 'Derby',
    districts: ['DE1', 'DE3', 'DE21', 'DE22', 'DE23', 'DE24', 'DE56', 'DE65', 'DE72', 'DE73', 'DE74'],
    places: ['Allestree', 'Mickleover', 'Littleover', 'Chaddesden'],
  },
];

const check = (query: string) => coverageOf(AREAS, query);

describe('a postcode against the areas', () => {
  it('covers a full postcode or an outward code in a listed district, in its area', () => {
    expect(check('DE23 8QL')).toEqual({
      status: 'covered',
      area: 'Derby',
      matched: { kind: 'district', value: 'DE23' },
    });
    expect(check('de23 8ql')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(check('DE238QL')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(check('de23')).toMatchObject({ status: 'covered', area: 'Derby', matched: { value: 'DE23' } });
    expect(check(' De 23 ')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(check('NG8 1EE')).toMatchObject({ status: 'covered', area: 'Nottingham' });
    expect(check('NG10')).toMatchObject({ status: 'covered', area: 'Nottingham' });
  });

  it('does not cover a district the areas do not list, near or far', () => {
    expect(check('LN1 1AA')).toEqual({
      status: 'not_covered',
      area: null,
      matched: { kind: 'district', value: 'LN1' },
    });
    expect(check('NG4 2AB')).toMatchObject({ status: 'not_covered' });
    expect(check('DE4')).toMatchObject({ status: 'not_covered' });
    expect(check('LE2 1AB')).toMatchObject({ status: 'not_covered' });
  });

  it('finds the postcode inside a few words', () => {
    expect(check('Mickleover, DE3 5AB')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(check('the DE23 area')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(check("I'm in LN1 1AA")).toMatchObject({ status: 'not_covered' });
  });

  it('reads the district of a postcode, and nothing from a word', () => {
    expect(outwardCodeOf('ng2 5aa')).toBe('NG2');
    expect(outwardCodeOf('NG10')).toBe('NG10');
    expect(outwardCodeOf('Derby')).toBeNull();
  });
});

describe('a place name against the areas', () => {
  it('covers an area by its name, whatever the case and spacing', () => {
    expect(check('Derby')).toEqual({
      status: 'covered',
      area: 'Derby',
      matched: { kind: 'place', value: 'Derby' },
    });
    expect(check('  derby ')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(check('NOTTINGHAM')).toMatchObject({ status: 'covered', area: 'Nottingham' });
  });

  it('covers a listed place, hyphens, full stops and spaces aside', () => {
    expect(check('Mickleover')).toEqual({
      status: 'covered',
      area: 'Derby',
      matched: { kind: 'place', value: 'Mickleover' },
    });
    expect(check('west-bridgford')).toMatchObject({ status: 'covered', area: 'Nottingham' });
    expect(check('West  Bridgford')).toMatchObject({ matched: { value: 'West Bridgford' } });
    expect(check('Radcliffe-on-Trent')).toMatchObject({ status: 'covered', area: 'Nottingham' });
  });

  // A road beside a listed place was read as an uncovered district, and check_area's honest no
  // ("Sorry, we don't cover A52") would have turned away a customer in Beeston.
  it('reads a road number beside a place as a road, and an unlisted district beside one as unsettled', () => {
    expect(check('Beeston, just off the A52')).toEqual({
      status: 'covered',
      area: 'Nottingham',
      matched: { kind: 'place', value: 'Beeston' },
    });
    expect(check('Mickleover, by the A38')).toMatchObject({ status: 'covered', area: 'Derby' });
    expect(check('Long Eaton near the M1')).toEqual({ status: 'unknown', area: null, matched: null });
    expect(check('Derby DE55')).toMatchObject({ status: 'unknown' });
    expect(check('the DE55 area')).toMatchObject({ status: 'not_covered', matched: { value: 'DE55' } });
  });

  it('finds a listed place among a few words, the most particular first', () => {
    expect(check('Mickleover, Derby')).toMatchObject({ area: 'Derby', matched: { value: 'Mickleover' } });
    expect(check('near Beeston')).toMatchObject({ area: 'Nottingham', matched: { value: 'Beeston' } });
    expect(check('Nottingham, Derby, DE23 area')).toMatchObject({ status: 'covered', area: 'Derby' });
  });

  it('forgives a slip in a long name only where one place is that close', () => {
    expect(check('Mickelover')).toMatchObject({ status: 'covered', matched: { value: 'Mickleover' } });
    expect(check('Allestre')).toMatchObject({ status: 'covered', matched: { value: 'Allestree' } });
    expect(check('Nottinham')).toMatchObject({ status: 'covered', area: 'Nottingham' });
    expect(check('West Bridgeford')).toMatchObject({
      status: 'covered',
      matched: { value: 'West Bridgford' },
    });
    // A short name is never guessed at: Denby is a village of its own, not Derby.
    expect(check('Denby')).toMatchObject({ status: 'unknown' });
    expect(check('Darby')).toMatchObject({ status: 'unknown' });
    // Two places just as close is a guess between them.
    const twins: ServiceAreaShape[] = [
      { name: 'East', districts: ['NG1'], places: ['Langley'] },
      { name: 'West', districts: ['NG2'], places: ['Longley'] },
    ];
    expect(coverageOf(twins, 'Langly')).toMatchObject({ status: 'covered', area: 'East' });
    expect(coverageOf(twins, 'Lungley').status).toBe('unknown');
  });

  it('knows nothing of a place it does not list: the postcode settles it', () => {
    expect(check('Lincoln')).toEqual({ status: 'unknown', area: null, matched: null });
    expect(check('Leicester')).toMatchObject({ status: 'unknown' });
    expect(check('')).toMatchObject({ status: 'unknown' });
    expect(check('???')).toMatchObject({ status: 'unknown' });
  });

  it('compares names by their letters', () => {
    expect(placeKey('Radcliffe-on-Trent')).toBe(placeKey('radcliffe on trent'));
    expect(placeKey("St. Ann's")).toBe('stanns');
  });
});

describe('areas that would make a match ambiguous', () => {
  it('names a district in two areas and a place two areas answer to', () => {
    expect(serviceAreaProblems(AREAS)).toEqual([]);
    expect(
      serviceAreaProblems([
        { name: 'Nottingham', districts: ['NG10'], places: ['Long Eaton', 'Derby'] },
        { name: 'Derby', districts: ['NG10'], places: ['long-eaton'] },
      ]),
    ).toEqual([
      'NG10 is in both Nottingham and Derby',
      'Derby is named in both Nottingham and Derby',
      'long-eaton is named in both Nottingham and Derby',
    ]);
    // An area's name among its own places matches the same either way.
    expect(serviceAreaProblems([{ name: 'Derby', districts: ['DE1'], places: ['Derby'] }])).toEqual([]);
  });
});
