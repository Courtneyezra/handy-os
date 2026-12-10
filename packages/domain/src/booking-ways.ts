/**
 * Which ways to book a quote offers and recommends (the founder's per-quote Priority rule): Priority
 * is a promise of the next days, so it is not sold on work that cannot be promised that soon, and an
 * urgent customer's page opens on it. Pure: the caller reads the job and what the customer said.
 */
import { FULL_DAY_WORK_MINUTES } from './day-plan';
import type { WindowUrgency } from './customer-window';

export interface PriorityJob {
  /** The diary minutes of the lines kept, a materials trip included. */
  minutes: number;
  /** The accreditations the job asks of whoever does it: a certified trade. */
  accreditations: readonly string[];
  lines: ReadonlyArray<{
    /** Why a material on the line has no price yet, for a person to source it. */
    unresolved: string | null;
    materials: ReadonlyArray<{
      /** A part the price list does not hold, so it has to be got in specially. */
      offList: boolean;
      customerSupplies?: boolean;
    }>;
  }>;
}

/** More than one day, a certified trade, or a part we have to order: no Priority. */
export function priorityWithheld(job: PriorityJob): boolean {
  return (
    job.minutes > FULL_DAY_WORK_MINUTES ||
    job.accreditations.length > 0 ||
    job.lines.some(
      (line) =>
        Boolean(line.unresolved) ||
        line.materials.some((material) => material.offList && !material.customerSupplies),
    )
  );
}

export type RecommendedWay = 'let_us_pick' | 'pick_a_day' | 'priority';

export interface BookingReading {
  /** The time frame the desk took at scoping. */
  timeframe: WindowUrgency | null;
  /** The desk reads the job as urgent, or as a danger. */
  urgent: boolean;
  /** A date she named that falls inside Priority's reach. */
  deadlineInReach: boolean;
  /** She has compared prices, named a budget or asked for the best one. */
  priceFocused: boolean;
}

/** Whether her need is for the soonest day there is. */
export const needsSoonest = (reading: BookingReading): boolean =>
  reading.urgent || reading.timeframe === 'urgent' || reading.deadlineInReach;

/**
 * The way the page recommends: Priority when she needs the soonest day, Let us pick when price is what
 * she cares about and no day of her own is pressing, else Pick a day.
 */
export function recommendedWay(reading: BookingReading): RecommendedWay {
  if (needsSoonest(reading)) return 'priority';
  const pressed = reading.timeframe === 'this_week' || reading.timeframe === 'by_date';
  return reading.priceFocused && !pressed ? 'let_us_pick' : 'pick_a_day';
}
