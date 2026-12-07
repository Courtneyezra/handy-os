import { expect, it } from 'vitest';
import { POSTCODE_DISTRICT_POINTS } from '@handy-os/contracts';
import { districtCentre, postcodeDirectory, postcodeLocations } from './postcode-locations';

it('uses only the local postcode directory and leaves an unplaced postcode unknown', () => {
  const locate = postcodeLocations(JSON.stringify({ 'ng1 1aa': { latitude: 52.95, longitude: -1.15 } }));
  expect(locate('NG1 1AA')).toEqual({ latitude: 52.95, longitude: -1.15 });
  expect(locate('NG2 2AA')).toBeNull();
  expect(postcodeLocations(undefined)('NG1 1AA')).toBeNull();
});
it('refuses malformed directory entries instead of turning them into an area fit', () => {
  for (const json of [
    '[]',
    '{"NG1":{"latitude":52,"longitude":-1}}',
    '{"NG1 1AA":{"latitude":91,"longitude":0}}',
    '{"NG1 1AA":{"latitude":52}}',
  ])
    expect(() => postcodeLocations(json)).toThrow();
});

it('places a listed full postcode exactly: the directory wins over the district', () => {
  const locate = postcodeDirectory(JSON.stringify({ 'NG1 1AA': { latitude: 52.95, longitude: -1.15 } }));
  expect(locate.listed).toBe(true);
  expect(locate('NG1 1AA')).toEqual({ latitude: 52.95, longitude: -1.15 });
  expect(locate('NG1 1AA')).not.toHaveProperty('source');
});

it('places an unlisted full postcode at the centre of its district, marked as approximate', () => {
  const locate = postcodeDirectory(JSON.stringify({ 'NG1 1AA': { latitude: 52.95, longitude: -1.15 } }));
  expect(locate('NG7 4DU')).toEqual({ ...POSTCODE_DISTRICT_POINTS.NG7, source: 'district' });
  // The same postcode district, another door: the same centre, never a guess at the door.
  expect(locate('ng7 2ab')).toEqual({ ...POSTCODE_DISTRICT_POINTS.NG7, source: 'district' });
  // A two-digit district is its own, not the one-digit district it starts with.
  expect(locate('NG10 1AA')).toEqual({ ...POSTCODE_DISTRICT_POINTS.NG10, source: 'district' });
});

it('falls back to the district whether or not the directory variable is set', () => {
  for (const unset of [undefined, '', '  ']) {
    const locate = postcodeDirectory(unset);
    expect(locate.listed).toBe(false);
    expect(locate('NG7 4DU')).toEqual({ ...POSTCODE_DISTRICT_POINTS.NG7, source: 'district' });
  }
});

it('leaves a postcode in a district it holds no point for unplaced, for Ben', () => {
  expect(Object.hasOwn(POSTCODE_DISTRICT_POINTS, 'ZE1')).toBe(false);
  expect(postcodeDirectory(undefined)('ZE1 0AA')).toBeNull();
  expect(
    postcodeDirectory(JSON.stringify({ 'NG1 1AA': { latitude: 52.95, longitude: -1.15 } }))('ZE1 0AA'),
  ).toBeNull();
  // A district alone, or words that are no postcode, place nothing.
  expect(districtCentre('NG7')).toBeNull();
  expect(districtCentre('')).toBeNull();
  expect(districtCentre('toString 1AA')).toBeNull();
});

it('still refuses a malformed directory at start', () => {
  expect(() => postcodeDirectory('[]')).toThrow(/keyed by full postcode/);
});
