/**
 * The final economic floor, after discounts and tax. The caller supplies net sales under money's
 * authoritative tax treatment and the unique variable costs; no price, pay or tax rate is inferred.
 * A failed result never authorises raising an issued price or reducing agreed contractor pay.
 */
export const CONTRIBUTION_FLOOR_PENCE = 2_000;
export const CONTRIBUTION_FLOOR_BPS = 2_000;

export interface ContributionCosts {
  /** Agreed pay, including reimbursed receipts and any route premium. */
  contractorPayPence: number;
  /** Materials not already reimbursed in contractor pay. */
  materialsPence: number;
  travelPence: number;
  providerFeesPence: number;
  reservePence: number;
}

export interface ContributionInput {
  netSalesPence: number;
  costs: ContributionCosts;
  /** The approved accounting/cost assumptions used to obtain these inputs. */
  accountingAssumptionVersion: string;
}

export interface ContributionResult extends ContributionInput {
  variableCostsPence: number;
  contributionPence: number;
  positiveNetSales: boolean;
  amountFloorPassed: boolean;
  percentageFloorPassed: boolean;
  passed: boolean;
}

function wholePence(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('contribution inputs must be safe whole pence, zero or more');
}

/** Both £20 AND 20%, with a positive denominator. Percentage comparison is exact, with no rounding. */
export function checkContribution(input: ContributionInput): ContributionResult {
  if (!input.accountingAssumptionVersion.trim())
    throw new TypeError('contribution requires an accounting assumption version');
  wholePence(input.netSalesPence);
  const costs = [
    input.costs.contractorPayPence,
    input.costs.materialsPence,
    input.costs.travelPence,
    input.costs.providerFeesPence,
    input.costs.reservePence,
  ];
  costs.forEach(wholePence);
  const variableCostsPence = costs.reduce((sum, cost) => sum + cost, 0);
  wholePence(variableCostsPence);
  const contributionPence = input.netSalesPence - variableCostsPence;
  const positiveNetSales = input.netSalesPence > 0;
  const amountFloorPassed = contributionPence >= CONTRIBUTION_FLOOR_PENCE;
  const percentageFloorPassed =
    positiveNetSales &&
    BigInt(contributionPence) * 10_000n >= BigInt(input.netSalesPence) * BigInt(CONTRIBUTION_FLOOR_BPS);
  return {
    ...input,
    costs: { ...input.costs },
    variableCostsPence,
    contributionPence,
    positiveNetSales,
    amountFloorPassed,
    percentageFloorPassed,
    passed: positiveNetSales && amountFloorPassed && percentageFloorPassed,
  };
}

/** Expected fees on each actual charge (no fixed fee for a zero balance), plus approved reserve. */
export function contributionAllowances(input: {
  chargesPence: readonly number[];
  netSalesPence: number;
  providerFeeBps: number;
  providerFixedPence: number;
  reserveBps: number;
}): { providerFeesPence: number; reservePence: number } {
  wholePence(input.netSalesPence);
  wholePence(input.providerFixedPence);
  for (const bps of [input.providerFeeBps, input.reserveBps])
    if (!Number.isInteger(bps) || bps < 0 || bps > 10_000)
      throw new RangeError('cost basis points must be within 0..10000');
  const share = (amount: number, bps: number) => Number((BigInt(amount) * BigInt(bps) + 5_000n) / 10_000n);
  let providerFeesPence = 0;
  for (const charge of input.chargesPence) {
    wholePence(charge);
    if (charge > 0) providerFeesPence += share(charge, input.providerFeeBps) + input.providerFixedPence;
  }
  wholePence(providerFeesPence);
  return { providerFeesPence, reservePence: share(input.netSalesPence, input.reserveBps) };
}
