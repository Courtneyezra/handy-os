/**
 * How the price follows the customer (HAO-611 piece 12), pure and deterministic.
 *
 * Each cell of customers (whose property, price leaning, returning or new) has a centre: a factor on
 * labour, in basis points. New links in a cell are priced at the centre or one step either side, by
 * a stable hash of the customer, so every cell always compares three nearby prices. Once a week the
 * agent reads, for each price offered, how many opened links booked and what the bookings paid, and
 * moves the cell's centre one step to a price whose earnings per opened link is clearly best.
 *
 * There is no fixed cap. The factor stays inside a reach that starts small, and the reach widens by
 * one step, at most once a run, only when a proven move arrived at its edge. Nothing here reads a
 * customer's words, urgency or area; the cell is its only input.
 */
import { beta, generator, hashSeed } from './measuring-agent';

/** Opened links, across every cell, before the agent moves anything. */
export const CUSTOMER_PRICE_MIN_OPENED = 100;
/** A price is compared only when this many links were opened at it. */
export const CUSTOMER_PRICE_MIN_ARM_OPENED = 30;
/** A move needs this share of draws in which the new price earned more per opened link. */
export const CUSTOMER_PRICE_MOVE_CONFIDENCE = 0.9;
const PRIOR_OPENS = 20;
const DRAWS = 2000;

export interface CustomerPriceArm {
  bps: number;
  opened: number;
  booked: number;
  revenuePence: number;
}

export interface CustomerPriceCellPlan {
  cell: string;
  outcome: 'moved' | 'widened' | 'unchanged' | 'too_little_data';
  from: number;
  to: number;
  arms: CustomerPriceArm[];
}

/** The price a link gets: the cell's centre or a step either side by the customer's hash, held within the reach. */
export function customerPriceBps(input: {
  centreBps: number;
  reachBps: number;
  stepBps: number;
  /** Any stable text for the customer, such as business and party ids. */
  key: string;
}): number {
  const offset = ((hashSeed(input.key) % 3) - 1) * input.stepBps;
  const reach = Math.max(0, input.reachBps);
  return Math.max(-reach, Math.min(reach, input.centreBps + offset));
}

/**
 * One run. `arms` is, by cell, what each price offered read. Returns each cell's plan and the reach
 * after the run. A cell with no centre of its own is at zero.
 */
export function planCustomerPrice(input: {
  cells: readonly string[];
  centres: Record<string, number | undefined>;
  arms: Record<string, readonly CustomerPriceArm[]>;
  reachBps: number;
  stepBps: number;
  seed: string;
}): { reachBps: number; cells: CustomerPriceCellPlan[] } {
  const { stepBps } = input;
  const reach = Math.max(0, input.reachBps);
  const totalOpened = Object.values(input.arms).reduce(
    (sum, arms) => sum + arms.reduce((s, a) => s + a.opened, 0),
    0,
  );
  const plans: CustomerPriceCellPlan[] = [];
  let widened = false;
  for (const cell of input.cells) {
    const arms = (input.arms[cell] ?? []).map((a) => ({ ...a })).sort((a, b) => a.bps - b.bps);
    const centre = input.centres[cell] ?? 0;
    const stay = (outcome: CustomerPriceCellPlan['outcome']): CustomerPriceCellPlan => ({
      cell,
      outcome,
      from: centre,
      to: centre,
      arms,
    });
    if (totalOpened < CUSTOMER_PRICE_MIN_OPENED) {
      plans.push(stay('too_little_data'));
      continue;
    }
    const near = arms.filter(
      (a) => Math.abs(a.bps - centre) <= stepBps && a.opened >= CUSTOMER_PRICE_MIN_ARM_OPENED,
    );
    const here = near.find((a) => a.bps === centre);
    const paid = arms.reduce((s, a) => s + a.booked, 0);
    if (!here || near.length < 2 || paid === 0) {
      plans.push(stay('unchanged'));
      continue;
    }
    const cellOpened = arms.reduce((s, a) => s + a.opened, 0);
    const cellRate = (paid + 1) / (cellOpened + 2);
    const cellMean = arms.reduce((s, a) => s + a.revenuePence, 0) / paid;
    // Every arm is valued at the cell's average paid amount moved by the arm's price change: an arm's
    // own average is mostly the mix of jobs that happened to land in it, which is noise next to a one
    // per cent step, and one large job must not prove a price.
    const meanOf = (a: CustomerPriceArm) => (cellMean * (10_000 + a.bps)) / 10_000;
    const random = generator(hashSeed(`${input.seed}:${cell}`));
    const wins = near.map(() => 0);
    for (let i = 0; i < DRAWS; i++) {
      let best = 0;
      let bestValue = -1;
      near.forEach((a, k) => {
        const rate = beta(
          cellRate * PRIOR_OPENS + a.booked,
          (1 - cellRate) * PRIOR_OPENS + a.opened - a.booked,
          random,
        );
        const value = rate * meanOf(a);
        if (value > bestValue) {
          bestValue = value;
          best = k;
        }
      });
      wins[best]! += 1;
    }
    const top = wins.indexOf(Math.max(...wins));
    const winner = near[top]!;
    if (winner.bps === centre || wins[top]! / DRAWS < CUSTOMER_PRICE_MOVE_CONFIDENCE) {
      plans.push(stay('unchanged'));
      continue;
    }
    const to = Math.max(-reach, Math.min(reach, winner.bps));
    const atEdge = Math.abs(to) === reach && to !== 0 && Math.abs(to) > Math.abs(centre);
    if (atEdge) widened = true;
    plans.push({ cell, outcome: atEdge ? 'widened' : 'moved', from: centre, to, arms });
  }
  return { reachBps: widened ? reach + stepBps : reach, cells: plans };
}
