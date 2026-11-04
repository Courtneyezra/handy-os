import { describe, expect, it } from 'vitest';
import { checkContribution, type ContributionCosts } from './contribution';

const costs: ContributionCosts = {
  contractorPayPence: 14_000,
  materialsPence: 2_000,
  travelPence: 500,
  providerFeesPence: 500,
  reservePence: 500,
};
const check = (netSalesPence: number, variableCosts: ContributionCosts = costs) =>
  checkContribution({ netSalesPence, costs: variableCosts, accountingAssumptionVersion: 'test:v1' });

describe('the final contribution floor', () => {
  it('requires both the cash and percentage floor in the signed examples', () => {
    expect(check(22_000)).toMatchObject({ contributionPence: 4_500, passed: true });
    expect(check(20_000)).toMatchObject({
      contributionPence: 2_500,
      amountFloorPassed: true,
      percentageFloorPassed: false,
      passed: false,
    });
    expect(check(2_000, { ...costs, contractorPayPence: 0, materialsPence: 0 })).toMatchObject({
      contributionPence: 500,
      amountFloorPassed: false,
      percentageFloorPassed: true,
      passed: false,
    });
  });

  it('accepts exact boundaries and rejects the penny below each', () => {
    const atBoundary = { ...costs, contractorPayPence: 4_500 };
    expect(check(10_000, atBoundary).passed).toBe(true);
    expect(check(9_999, atBoundary).passed).toBe(false);
    expect(check(25_000, { ...costs, contractorPayPence: 16_500 }).passed).toBe(true);
    expect(check(24_999, { ...costs, contractorPayPence: 16_500 }).passed).toBe(false);
  });

  it('rejects zero sales and losses without dividing or rounding a displayed percentage', () => {
    expect(check(0)).toMatchObject({ positiveNetSales: false, passed: false });
    expect(check(17_499)).toMatchObject({ contributionPence: -1, passed: false });
    expect(check(500_004, { ...costs, contractorPayPence: 396_504 })).toMatchObject({
      contributionPence: 100_000,
      percentageFloorPassed: false,
    });
  });

  it('subtracts every supplied unique cost and keeps the versioned evidence', () => {
    const result = check(22_000);
    expect(result).toMatchObject({
      accountingAssumptionVersion: 'test:v1',
      netSalesPence: 22_000,
      costs,
      variableCostsPence: 17_500,
    });
    for (const key of Object.keys(costs) as Array<keyof ContributionCosts>)
      expect(check(22_000, { ...costs, [key]: costs[key] + 1 }).contributionPence).toBe(4_499);
  });

  it('refuses absent, negative, fractional, nonfinite and overflowing monetary inputs', () => {
    for (const bad of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      expect(() => check(bad as number)).toThrow();
      for (const key of Object.keys(costs) as Array<keyof ContributionCosts>)
        expect(() => check(22_000, { ...costs, [key]: bad })).toThrow();
    }
    expect(() => check(22_000, { ...costs, contractorPayPence: Number.MAX_SAFE_INTEGER })).toThrow();
    expect(() =>
      checkContribution({ netSalesPence: 22_000, costs, accountingAssumptionVersion: '' }),
    ).toThrow();
  });
});
