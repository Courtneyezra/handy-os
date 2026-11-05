/**
 * The handyman's envelope: what the assigned handyman may change on a quote and approve himself.
 *
 * He changes the inputs, never the price: a line's time, the materials on it, the lines themselves.
 * The engine recalculates. The result is inside the envelope when every line's time is within the
 * allowed number of steps either way from the estimate.
 *
 * The steps are a setting. The default, standing in for the captain's replacement of the old
 * plus-or-minus 25% limit: 15 minutes under 2 hours, 30 minutes from 2 hours through 6 hours, and
 * 1 hour above that. One step either way is his; anything further is the operator's.
 *
 * A line with no estimate (free text he added, or one the estimator could not measure) is outside.
 * So is a line he sends to the operator himself: he is not standing behind it, whatever its time.
 * This module only judges; it prices nothing and stores nothing.
 */

/** One band of the step table. The first band whose `belowMinutes` the estimate is under wins. */
export interface TimeStepBand {
  /** This band covers an estimate strictly under this many minutes. Null is the last band, and covers the rest. */
  belowMinutes: number | null;
  stepMinutes: number;
}

/**
 * Under 2 hours, 15 minutes. From 2 hours through 6 hours (120 and 360 included), 30 minutes.
 * Above 6 hours, 1 hour. `belowMinutes: 361` is the first minute the hour step does not cover.
 */
export const DEFAULT_TIME_STEPS: readonly TimeStepBand[] = [
  { belowMinutes: 120, stepMinutes: 15 },
  { belowMinutes: 361, stepMinutes: 30 },
  { belowMinutes: null, stepMinutes: 60 },
];

/** How many of those steps the handyman may take, either way, and still approve the quote himself. */
export const DEFAULT_MAX_STEPS = 1;

export type EnvelopeBreach =
  | {
      kind: 'time_outside_steps';
      lineKey: string;
      aiMinutes: number;
      minutes: number;
      stepMinutes: number;
      allowedLowMinutes: number;
      allowedHighMinutes: number;
    }
  | { kind: 'no_ai_estimate'; lineKey: string }
  | { kind: 'sent_to_operator'; lineKey: string };

export interface EnvelopeLine {
  /** The line's stable key across versions. */
  lineKey: string;
  /** The reviewed time the line is measured from: AI, catalogue or operator. Null for a line with no estimate. */
  aiMinutes: number | null;
  /** The time the line carries now. */
  minutes: number;
  /** He sent this line to the operator rather than approve it himself. */
  sentToOperator?: boolean;
}

export interface EnvelopeInput {
  /** The step table, shortest estimates first, the last band open-ended. */
  timeSteps: readonly TimeStepBand[];
  /** How many steps either way are still his. */
  maxSteps: number;
  lines: readonly EnvelopeLine[];
}

export interface EnvelopeResult {
  check: 'inside' | 'outside';
  breaches: EnvelopeBreach[];
}

/** The step, in minutes, that an estimate of this length moves by. */
export function stepMinutesFor(aiMinutes: number, steps: readonly TimeStepBand[]): number {
  if (!Number.isInteger(aiMinutes) || aiMinutes < 0) {
    throw new RangeError('an estimate is a whole number of minutes');
  }
  if (steps.length === 0) throw new RangeError('the time steps are empty');
  let previous = 0;
  for (let index = 0; index < steps.length; index += 1) {
    const band = steps[index];
    if (!band || !Number.isInteger(band.stepMinutes) || band.stepMinutes < 1) {
      throw new RangeError('a step is a positive whole number of minutes');
    }
    const last = index === steps.length - 1;
    if (last) {
      if (band.belowMinutes !== null) throw new RangeError('the last time step covers every longer line');
      return band.stepMinutes;
    }
    if (band.belowMinutes == null || !Number.isInteger(band.belowMinutes) || band.belowMinutes <= previous) {
      throw new RangeError('the time steps get longer, and only the last one is open-ended');
    }
    if (aiMinutes < band.belowMinutes) return band.stepMinutes;
    previous = band.belowMinutes;
  }
  throw new RangeError('the time steps have no final band');
}

/**
 * Reference points defining the envelope endpoints: the estimate plus or minus whole steps, up
 * to `maxSteps`, never below one minute. Intermediate times are allowed but omitted from this list.
 */
export function allowedMinutes(aiMinutes: number, stepMinutes: number, maxSteps: number): number[] {
  if (!Number.isInteger(maxSteps) || maxSteps < 0) throw new RangeError('the step cap is a whole number');
  if (!Number.isInteger(stepMinutes) || stepMinutes < 1) {
    throw new RangeError('a step is a positive whole number of minutes');
  }
  const allowed: number[] = [];
  for (let steps = -maxSteps; steps <= maxSteps; steps += 1) {
    const minutes = aiMinutes + steps * stepMinutes;
    if (minutes >= 1) allowed.push(minutes);
  }
  return allowed;
}

export function checkEnvelope(input: EnvelopeInput): EnvelopeResult {
  const breaches: EnvelopeBreach[] = [];
  for (const line of input.lines) {
    if (line.sentToOperator) breaches.push({ kind: 'sent_to_operator', lineKey: line.lineKey });
    if (line.aiMinutes == null) {
      breaches.push({ kind: 'no_ai_estimate', lineKey: line.lineKey });
      continue;
    }
    const stepMinutes = stepMinutesFor(line.aiMinutes, input.timeSteps);
    const allowed = allowedMinutes(line.aiMinutes, stepMinutes, input.maxSteps);
    if (
      line.minutes < (allowed[0] ?? line.aiMinutes) ||
      line.minutes > (allowed[allowed.length - 1] ?? line.aiMinutes)
    ) {
      breaches.push({
        kind: 'time_outside_steps',
        lineKey: line.lineKey,
        aiMinutes: line.aiMinutes,
        minutes: line.minutes,
        stepMinutes,
        allowedLowMinutes: allowed[0] ?? line.aiMinutes,
        allowedHighMinutes: allowed[allowed.length - 1] ?? line.aiMinutes,
      });
    }
  }
  return { check: breaches.length ? 'outside' : 'inside', breaches };
}
