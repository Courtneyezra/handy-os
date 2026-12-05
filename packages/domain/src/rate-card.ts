/**
 * A quote priced at a handyman's rate card (WP5, PRD requirement 17): his labour per hour on each
 * line's time, his markup on each price-list material's cost, and the least a job is charged. The
 * quote agent proposes time and materials; this arithmetic, called only by the one price writer,
 * turns them into a price, so no model sets one (PRD section 7, non-negotiable 1).
 *
 * Pence throughout, rounded to the penny per line. Proved by `rate-card.test.ts` and by the quote
 * suite's totals (packages/evals/fixtures/quote), which are this arithmetic over the invented rate card.
 */

export interface RateCard {
  hourlyPence: number;
  /** The least a job is charged. A total below it is topped up on the first line. */
  minimumChargePence: number;
  /** His markup on a price-list material's cost, in basis points (1500 is 15%). */
  materialsMarkupBps: number;
}

export interface RateCardMaterial {
  /** The price-list item, for the caller to tell its materials apart; never read here. */
  ref: string;
  quantity: number;
  unitCostPence: number;
  /** A receipt: what he paid, added in full with no markup. */
  atCost?: boolean;
  /** The customer supplies it: on the line, with no cost and no charge. */
  customerSupplies?: boolean;
}

/** What a line's materials cost the business: unit cost times quantity, leaving out what the customer supplies. */
export function lineMaterialsCost(materials: readonly RateCardMaterial[]): number {
  return materials.reduce((sum, m) => sum + (m.customerSupplies ? 0 : m.unitCostPence * m.quantity), 0);
}

/** What the customer pays for a line's materials: each at the markup, a receipt at cost, their own at nothing. */
export function lineMaterialsAtMarkup(
  materials: readonly Omit<RateCardMaterial, 'ref'>[],
  markupBps: number,
): number {
  return materials.reduce(
    (sum, m) =>
      sum +
      (m.customerSupplies ? 0 : materialAtMarkup(m.unitCostPence, m.quantity, m.atCost ? 0 : markupBps)),
    0,
  );
}

export interface RateCardLineInput {
  key: string;
  minutes: number;
  materials: readonly RateCardMaterial[];
}

export interface RateCardLinePrice {
  key: string;
  labourPence: number;
  materialsCostPence: number;
  /** Materials at his markup: what the customer pays for them. */
  materialsPence: number;
  /** The minimum charge's top-up, on the first line only; 0 elsewhere. */
  adjustmentPence: number;
  totalPence: number;
}

export interface RateCardPrice {
  lines: RateCardLinePrice[];
  labourPence: number;
  materialsPence: number;
  /** What the minimum charge added; 0 when the work cost more. */
  minimumTopUpPence: number;
  totalPence: number;
}

/** A line's labour at the hourly rate, to the penny. */
export function labourAtRate(minutes: number, hourlyPence: number): number {
  return Math.round((Math.max(0, minutes) * hourlyPence) / 60);
}

/** A material's cost with the markup on it, to the penny. */
export function materialAtMarkup(unitCostPence: number, quantity: number, markupBps: number): number {
  return Math.round((unitCostPence * quantity * (10_000 + markupBps)) / 10_000);
}

export function priceAtRateCard(lines: readonly RateCardLineInput[], rate: RateCard): RateCardPrice {
  const priced: RateCardLinePrice[] = lines.map((line) => {
    const labourPence = labourAtRate(line.minutes, rate.hourlyPence);
    const materialsCostPence = lineMaterialsCost(line.materials);
    const materialsPence = lineMaterialsAtMarkup(line.materials, rate.materialsMarkupBps);
    return {
      key: line.key,
      labourPence,
      materialsCostPence,
      materialsPence,
      adjustmentPence: 0,
      totalPence: labourPence + materialsPence,
    };
  });
  const worked = priced.reduce((sum, line) => sum + line.totalPence, 0);
  const minimumTopUpPence = priced.length ? Math.max(0, rate.minimumChargePence - worked) : 0;
  if (minimumTopUpPence > 0) {
    const first = priced[0]!;
    first.adjustmentPence = minimumTopUpPence;
    first.totalPence += minimumTopUpPence;
  }
  return {
    lines: priced,
    labourPence: priced.reduce((sum, line) => sum + line.labourPence, 0),
    materialsPence: priced.reduce((sum, line) => sum + line.materialsPence, 0),
    minimumTopUpPence,
    totalPence: worked + minimumTopUpPence,
  };
}
