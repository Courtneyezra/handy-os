/**
 * Time on a job that is not any one line's: one setup and one cleanup allowance for the whole job,
 * and what a range of minutes means for a labour price.
 *
 * Lifted from handyservices-app `allocateAllowance` and `labourBandFromMinutes`
 * (server/comms-v2/ported/pricing-bridge.ts); see docs/pricing-provenance.md.
 */

/**
 * Share the job's one-off setup and cleanup allowance across its lines in proportion to their
 * on-site minutes. The shares are whole minutes and sum to the allowance exactly; the remainder
 * lands on the first line. No line gets a buffer of its own.
 */
export function allocateAllowance(
  lines: ReadonlyArray<{ minutes: number }>,
  allowanceMinutes: number,
): number[] {
  const first = lines[0];
  if (!first || allowanceMinutes <= 0) return lines.map(() => 0);
  const total = lines.reduce((sum, l) => sum + Math.max(0, l.minutes), 0);
  const shares =
    total <= 0
      ? lines.map(() => Math.floor(allowanceMinutes / lines.length))
      : lines.map((l) => Math.floor((allowanceMinutes * Math.max(0, l.minutes)) / total));
  shares[0] = (shares[0] ?? 0) + allowanceMinutes - shares.reduce((sum, x) => sum + x, 0);
  return shares;
}

/**
 * The labour a different time implies, at the rate the priced time paid a minute. A line priced at
 * 90 pounds for 60 minutes is 112.50 for 75. Labour that has no time behind it does not scale.
 */
export function scaleLabourToMinutes(labourPence: number, pricedMinutes: number, minutes: number): number {
  if (!(pricedMinutes > 0) || !(labourPence > 0)) return labourPence;
  return Math.round((labourPence * Math.max(0, minutes)) / pricedMinutes);
}

/**
 * The labour band a range of minutes implies. Labour scales with time at the rate the point price
 * paid a minute; a range with no spread, or no point minutes, gives a flat band. Never narrower
 * than the point labour on either side.
 */
export function labourBandFromMinutes(input: {
  labourPence: number;
  minutes: number;
  minutesLow: number;
  minutesHigh: number;
}): { low: number; high: number } {
  const { labourPence, minutes } = input;
  if (!(minutes > 0) || !(labourPence > 0)) return { low: labourPence, high: labourPence };
  const lowMinutes = Math.min(Math.max(1, input.minutesLow || minutes), minutes);
  const highMinutes = Math.max(input.minutesHigh || minutes, minutes);
  return {
    low: Math.min(labourPence, scaleLabourToMinutes(labourPence, minutes, lowMinutes)),
    high: Math.max(labourPence, scaleLabourToMinutes(labourPence, minutes, highMinutes)),
  };
}
