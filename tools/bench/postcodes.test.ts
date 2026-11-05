/**
 * The bench places any postcode in the districts its demo handyman covers. The bench conversation of
 * 5 Nov 2026 gave an NG23 postcode the six-entry directory did not hold: nobody could be offered the
 * drafted quote, and the customer was told "We'll come back to you".
 */
import { expect, it } from 'vitest';
import { distanceMiles } from '@handy-os/orchestration';
import { BENCH_DISTRICTS, benchLocatePostcode } from './postcodes';

/** The demo handyman's base and radius (`server.ts`). */
const BASE = { latitude: 52.9548, longitude: -1.1581 };
const RADIUS_MILES = 30;

it('places a full postcode the old six-entry directory did not hold, within the demo handyman’s reach', () => {
  for (const postcode of ['NG23 9ZZ', 'ng239zz', 'NG5 9ZZ', 'DE72 9ZZ']) {
    const placed = benchLocatePostcode(postcode);
    expect(placed, postcode).not.toBeNull();
    expect(distanceMiles(placed!, BASE), postcode).toBeLessThanOrEqual(RADIUS_MILES);
  }
});

it('keeps every district within the demo handyman’s radius, so a placed job always has someone to offer it to', () => {
  for (const [district, point] of Object.entries(BENCH_DISTRICTS))
    expect(distanceMiles(point, BASE), district).toBeLessThanOrEqual(RADIUS_MILES);
});

it('leaves a partial postcode and one outside its districts unplaced, for Ben', () => {
  expect(benchLocatePostcode('NG23')).toBeNull();
  expect(benchLocatePostcode('LE1 9ZZ')).toBeNull();
  expect(benchLocatePostcode('')).toBeNull();
});
