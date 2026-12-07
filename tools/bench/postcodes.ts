/**
 * Where the bench places a postcode: by its outward district, for every district the demo handyman
 * covers. The bench is free-form chat, so a tester types any local postcode. Until 5 Nov 2026 the
 * bench knew six full postcodes and nothing else, so any other in-area postcode was unplaced: the
 * matcher had nobody to offer the job to, Ben got a `nobody_to_offer` card, and the customer was told
 * "We'll come back to you" in place of the quote (three bench conversations running, 3 to 5 Nov).
 *
 * The coordinates are the approximate middle of each postcode district, public geography with no
 * address in it. A postcode outside these districts is still unplaced, so no handyman fits it, as
 * with a postcode missing from production's `HANDY_POSTCODE_LOCATIONS`.
 */
import { fullPostcodeIn, type EnquiryLocation } from '@handy-os/desk';

export const BENCH_DISTRICTS: Readonly<Record<string, EnquiryLocation>> = {
  NG1: { latitude: 52.9536, longitude: -1.1505 },
  NG2: { latitude: 52.9376, longitude: -1.1319 },
  NG3: { latitude: 52.9653, longitude: -1.1317 },
  NG4: { latitude: 52.9711, longitude: -1.0845 },
  NG5: { latitude: 52.987, longitude: -1.1563 },
  NG6: { latitude: 53.0021, longitude: -1.1976 },
  NG7: { latitude: 52.9449, longitude: -1.1858 },
  NG8: { latitude: 52.9601, longitude: -1.2118 },
  NG9: { latitude: 52.9257, longitude: -1.2185 },
  NG10: { latitude: 52.8994, longitude: -1.2713 },
  NG11: { latitude: 52.8998, longitude: -1.1675 },
  NG12: { latitude: 52.9132, longitude: -1.0714 },
  NG13: { latitude: 52.9531, longitude: -0.9504 },
  NG14: { latitude: 53.0124, longitude: -1.0662 },
  NG15: { latitude: 53.0402, longitude: -1.2051 },
  NG16: { latitude: 53.0109, longitude: -1.2696 },
  NG17: { latitude: 53.11, longitude: -1.26 },
  NG18: { latitude: 53.14, longitude: -1.19 },
  NG19: { latitude: 53.16, longitude: -1.21 },
  NG20: { latitude: 53.21, longitude: -1.18 },
  NG21: { latitude: 53.13, longitude: -1.1 },
  NG22: { latitude: 53.19, longitude: -0.97 },
  NG23: { latitude: 53.1, longitude: -0.82 },
  NG24: { latitude: 53.07, longitude: -0.8 },
  NG25: { latitude: 53.08, longitude: -0.96 },
  DE7: { latitude: 52.9706, longitude: -1.3094 },
  DE72: { latitude: 52.8879, longitude: -1.3659 },
};

/** The bench's postcode directory: a full postcode is placed at the middle of its district, or not at all. */
export function benchLocatePostcode(postcode: string): EnquiryLocation | null {
  const full = fullPostcodeIn(postcode);
  return (full && BENCH_DISTRICTS[full.split(' ')[0]!]) || null;
}
