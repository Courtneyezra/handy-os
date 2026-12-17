/** The 95% Wilson range of a booked share. Null with nothing opened. */
export function bookedShare(opened: number, booked: number) {
  if (opened === 0) return { opened, booked, rate: null, low: null, high: null };
  const z = 1.96;
  const p = booked / opened;
  const denominator = 1 + (z * z) / opened;
  const centre = (p + (z * z) / (2 * opened)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / opened + (z * z) / (4 * opened * opened))) / denominator;
  return { opened, booked, rate: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}
