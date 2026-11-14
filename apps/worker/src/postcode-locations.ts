/** Local, operator-supplied postcode centroids. No customer address is sent to a geocoder. */
import { fullPostcodeIn, type EnquiryLocation } from '@handy-os/desk';

export function postcodeLocations(json: string | undefined): (postcode: string) => EnquiryLocation | null {
  const locations = new Map<string, EnquiryLocation>();
  if (json) {
    const values: unknown = JSON.parse(json);
    if (!values || typeof values !== 'object' || Array.isArray(values))
      throw new TypeError('HANDY_POSTCODE_LOCATIONS must be an object keyed by full postcode');
    for (const [key, value] of Object.entries(values)) {
      const postcode = fullPostcodeIn(key);
      const point = value as Partial<EnquiryLocation> | null;
      if (
        !postcode ||
        postcode.replaceAll(' ', '') !== key.toUpperCase().replaceAll(' ', '') ||
        !point ||
        typeof point.latitude !== 'number' ||
        !Number.isFinite(point.latitude) ||
        Math.abs(point.latitude) > 90 ||
        typeof point.longitude !== 'number' ||
        !Number.isFinite(point.longitude) ||
        Math.abs(point.longitude) > 180
      )
        throw new TypeError('HANDY_POSTCODE_LOCATIONS contains an invalid postcode or coordinate');
      locations.set(postcode, { latitude: point.latitude, longitude: point.longitude });
    }
  }
  return (postcode) => locations.get(postcode) ?? null;
}

/**
 * The directory the worker runs with: none when `HANDY_POSTCODE_LOCATIONS` is unset, so that no
 * early "nobody to offer" card is raised for every postcode that lands (docs/deploy.md); priced work
 * nobody can be placed for still reaches Ben's unassigned queue.
 */
export const postcodeDirectory = (
  json: string | undefined,
): ((postcode: string) => EnquiryLocation | null) | undefined =>
  json?.trim() ? postcodeLocations(json) : undefined;
