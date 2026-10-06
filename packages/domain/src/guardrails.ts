/**
 * The per-line guardrails: what holds a suggested labour price to the business's own limits.
 *
 * Applied in this order, and the order is the rule:
 *
 *   1. floor      the price is at least the reference rate times the time
 *   2. minimum    and at least the category's minimum charge
 *   3. ceiling    and at most three times the floored reference (four for an emergency)
 *   4. margin     and it earns at least the minimum margin an hour
 *   5. rounding   to whole pounds
 *
 * No psychological pricing per line. The floor and the ceiling are returned with the price so they
 * can be stored on the quote line: they are the envelope a later edit is judged against.
 *
 * Lifted from handyservices-app `applyPerLineGuardrails`
 * (server/contextual-pricing/multi-line-engine.ts); see docs/pricing-provenance.md.
 */
import { formatPence, roundToWholePounds } from './money';

export type Urgency = 'standard' | 'priority' | 'emergency';

export interface GuardrailInput {
  /** The price to hold: the model's suggestion, or a rate applied to a time. */
  suggestedPricePence: number;
  /** The category's reference rate an hour. */
  hourlyRatePence: number;
  /** The category's minimum charge. */
  minimumChargePence: number;
  timeEstimateMinutes: number;
  urgency: Urgency;
  /** The least a line may earn an hour (a setting; sixty pounds today). */
  minMarginPencePerHour: number;
}

export interface GuardrailOutcome {
  guardedPricePence: number;
  /** The lowest price the guardrails would let this line carry, in whole pounds. */
  floorPence: number;
  /** The highest, in whole pounds. Never below the floor. */
  ceilingPence: number;
  /** What was changed and why, in words. Empty when the suggestion stood. */
  adjustments: string[];
}

export const STANDARD_CEILING_MULTIPLIER = 3;
export const EMERGENCY_CEILING_MULTIPLIER = 4;

export function applyPerLineGuardrails(input: GuardrailInput): GuardrailOutcome {
  const { hourlyRatePence, minimumChargePence, minMarginPencePerHour, urgency } = input;
  const adjustments: string[] = [];
  let price = Math.round(input.suggestedPricePence);
  const hours = input.timeEstimateMinutes / 60;

  // 1. Floor: the reference rate times the time.
  const timeFloorPence = Math.round(hourlyRatePence * hours);
  if (price < timeFloorPence) {
    adjustments.push(
      `Floor: ${formatPence(price)} raised to ${formatPence(timeFloorPence)} (${formatPence(hourlyRatePence)}/hr x ${hours.toFixed(2)}hr)`,
    );
    price = timeFloorPence;
  }

  // 2. Minimum charge.
  if (price < minimumChargePence) {
    adjustments.push(`Minimum: ${formatPence(price)} raised to ${formatPence(minimumChargePence)}`);
    price = minimumChargePence;
  }

  // 3. Ceiling. It is anchored to the FLOORED reference (the time floor or the minimum charge,
  // whichever is higher), never to the raw rate times time: a ceiling built on time alone collapses
  // on a short job and falls below the minimum charge it has just enforced, so a fifteen-minute
  // line would be capped under its own floor.
  const ceilingMultiplier =
    urgency === 'emergency' ? EMERGENCY_CEILING_MULTIPLIER : STANDARD_CEILING_MULTIPLIER;
  const referenceForCeiling = Math.max(timeFloorPence, minimumChargePence);
  const rawCeilingPence = Math.round(referenceForCeiling * ceilingMultiplier);
  if (price > rawCeilingPence) {
    adjustments.push(
      `Ceiling: ${formatPence(price)} capped to ${formatPence(rawCeilingPence)} (${ceilingMultiplier}x)`,
    );
    price = rawCeilingPence;
  }

  // 4. Margin: the least a line may earn an hour.
  // A line with no time has no hourly rate to hold: the minimum charge is its floor.
  const marginFloorPence = Math.round(minMarginPencePerHour * hours);
  if (hours > 0 && price / hours < minMarginPencePerHour) {
    adjustments.push(
      `Margin: effective rate ${formatPence(Math.round(price / hours))}/hr raised to ${formatPence(minMarginPencePerHour)}/hr (${formatPence(marginFloorPence)})`,
    );
    price = marginFloorPence;
  }

  // 5. Whole pounds.
  const floorPence = roundToWholePounds(Math.max(timeFloorPence, minimumChargePence, marginFloorPence));
  return {
    guardedPricePence: roundToWholePounds(price),
    floorPence,
    ceilingPence: Math.max(roundToWholePounds(rawCeilingPence), floorPence),
    adjustments,
  };
}
