import { expect, it } from 'vitest';
import { postcodeLocations } from './postcode-locations';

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
