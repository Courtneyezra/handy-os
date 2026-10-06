/**
 * The handyman's envelope: what the assigned handyman may change on a quote and approve himself.
 *
 * He changes the inputs, never the price: a line's time, the materials on it, the lines themselves.
 * The engine recalculates. The result is inside the envelope when
 *
 *   - every line's time is within the time band of the AI's estimate for that line (25% either way,
 *     the captain's decision of 5 Oct 2026), and
 *   - every line has an estimate to be measured from (the AI's time, or the catalogue's for a
 *     service from the catalogue; a line of free text a person added, or one the estimator could
 *     not measure, has none), and
 *   - the recalculated total is within the job envelope of the engine's own total, give or take
 *     the whole-pound rounding: 50p for each line and £1.50 for the batch discount, so a change made
 *     only of times inside the band can never take the total outside.
 *
 * Anything else is outside, and goes to the operator as an exception. This module only judges; it
 * prices nothing and stores nothing.
 */

export type EnvelopeBreach =
  | {
      kind: 'time_outside_band';
      lineKey: string;
      aiMinutes: number;
      minutes: number;
      allowedLowMinutes: number;
      allowedHighMinutes: number;
    }
  | { kind: 'no_ai_estimate'; lineKey: string }
  | {
      kind: 'total_outside_envelope';
      engineTotalPence: number;
      totalPence: number;
      allowedLowPence: number;
      allowedHighPence: number;
    };

export interface EnvelopeLine {
  /** The line's stable key across versions. */
  lineKey: string;
  /** The time the line is measured from: the AI's, or the catalogue's. Null for a line with no estimate. */
  aiMinutes: number | null;
  /** The time the line carries now. */
  minutes: number;
}

export interface EnvelopeInput {
  /** How far a line's time may move from the AI's estimate, as a percentage either way. */
  timeBandPercent: number;
  /** How far the total may move from the engine's own total, as a percentage either way. */
  jobEnvelopePercent: number;
  /** The total of the engine's own draft. */
  engineTotalPence: number;
  /** The recalculated total. */
  totalPence: number;
  lines: readonly EnvelopeLine[];
  /**
   * Whether the job-total envelope applies. Extra work found on site is a new price the customer
   * accepts, not a tweak of the engine's total, so that path passes false. Defaults to true, which
   * is the envelope a handyman's ordinary edit is held to.
   */
  enforceTotalEnvelope?: boolean;
}

export interface EnvelopeResult {
  check: 'inside' | 'outside';
  breaches: EnvelopeBreach[];
}

/** The whole minutes a line's time may take: the band either side of the AI's estimate, inclusive. */
export function timeBand(aiMinutes: number, bandPercent: number): { low: number; high: number } {
  return {
    low: Math.ceil((aiMinutes * (100 - bandPercent)) / 100),
    high: Math.floor((aiMinutes * (100 + bandPercent)) / 100),
  };
}

export function checkEnvelope(input: EnvelopeInput): EnvelopeResult {
  const breaches: EnvelopeBreach[] = [];
  for (const line of input.lines) {
    if (line.aiMinutes == null) {
      breaches.push({ kind: 'no_ai_estimate', lineKey: line.lineKey });
      continue;
    }
    const band = timeBand(line.aiMinutes, input.timeBandPercent);
    if (line.minutes < band.low || line.minutes > band.high) {
      breaches.push({
        kind: 'time_outside_band',
        lineKey: line.lineKey,
        aiMinutes: line.aiMinutes,
        minutes: line.minutes,
        allowedLowMinutes: band.low,
        allowedHighMinutes: band.high,
      });
    }
  }
  const roundingPence = 50 * input.lines.length + 150;
  const allowedLowPence = Math.max(
    0,
    Math.ceil((input.engineTotalPence * (100 - input.jobEnvelopePercent)) / 100) - roundingPence,
  );
  const allowedHighPence =
    Math.floor((input.engineTotalPence * (100 + input.jobEnvelopePercent)) / 100) + roundingPence;
  // Extra work is priced as its own quote. The time band still applies; the job total does not.
  if (
    input.enforceTotalEnvelope !== false &&
    (input.totalPence < allowedLowPence || input.totalPence > allowedHighPence)
  ) {
    breaches.push({
      kind: 'total_outside_envelope',
      engineTotalPence: input.engineTotalPence,
      totalPence: input.totalPence,
      allowedLowPence,
      allowedHighPence,
    });
  }
  return { check: breaches.length ? 'outside' : 'inside', breaches };
}
