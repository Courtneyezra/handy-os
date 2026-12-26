/**
 * Local postcode placement. No customer address is sent to a geocoder or any other outside service:
 * a point comes from the operator's own directory (`HANDY_POSTCODE_LOCATIONS`) or from the district
 * centres the system already holds (`POSTCODE_DISTRICT_POINTS`).
 */
import { POSTCODE_DISTRICT_POINTS } from '@handy-os/contracts';
import type { EnquiryLocation } from './enquiry-projection';
import { fullPostcodeIn } from './lexicon';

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
 * The centre of a full postcode's district, marked as an approximation, or null when the district
 * is not one the system holds a point for. The district is the outward half: "NG7" of "NG7 4DU".
 */
export function districtCentre(postcode: string): EnquiryLocation | null {
  const full = fullPostcodeIn(postcode);
  const district = full?.split(' ')[0];
  const point =
    district && Object.hasOwn(POSTCODE_DISTRICT_POINTS, district) ? POSTCODE_DISTRICT_POINTS[district] : null;
  return point ? { latitude: point.latitude, longitude: point.longitude, source: 'district' } : null;
}

/** How a postcode is placed, and whether an operator's directory is behind it. */
export type PostcodeDirectory = ((postcode: string) => EnquiryLocation | null) & {
  /** True when `HANDY_POSTCODE_LOCATIONS` is set. */
  readonly listed: boolean;
};

/**
 * The directory the processes run with. A full postcode the operator listed is placed at its own
 * point. Any other is placed at the centre of its postcode district, marked as approximate, so the
 * job is still offered automatically; this holds whether or not `HANDY_POSTCODE_LOCATIONS` is set.
 * A district with no point is not placed, and its price still goes: no card is raised for it and
 * matching asks about skills alone (`eligibleForJob`).
 */
export function postcodeDirectory(json: string | undefined): PostcodeDirectory {
  const listed = !!json?.trim();
  const exact = listed ? postcodeLocations(json) : () => null;
  return Object.assign((postcode: string) => exact(postcode) ?? districtCentre(postcode), { listed });
}

let intakeDirectory: ((postcode: string) => EnquiryLocation | null) | null = null;

/**
 * The process's directory, for a case saved before any price draft names a point: a marked tree job
 * is never drafted, so its postcode must be placed when the case is saved or matching skips coverage.
 * Set once by the process that holds `HANDY_POSTCODE_LOCATIONS`.
 */
export function useIntakePostcodeDirectory(directory: ((postcode: string) => EnquiryLocation | null) | null) {
  intakeDirectory = directory;
}

/** The point a saved case's postcode is placed at: the process's directory, else its district centre. */
export const intakePostcodePoint = (postcode: string): EnquiryLocation | null =>
  intakeDirectory?.(postcode) ?? districtCentre(postcode);
