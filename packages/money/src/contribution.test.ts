import { describe, expect, it } from 'vitest';
import { contributionSales, pricedLine, type VatAccounting } from './vat';
import { contractorContributionCost } from './payout-rules';
import { paymentPlan, paymentTermsOf } from './payment-terms';

describe('sales retained for contribution', () => {
  const lines = [pricedLine('general_repairs', 'labour', 24_000)];

  it.each([
    [{ scheme: 'not_registered' }, 0, 0, 24_000],
    [{ scheme: 'standard' }, 4_000, 4_000, 20_000],
    [{ scheme: 'flat_rate', flatRateBps: 950 }, 4_000, 2_280, 21_720],
  ] as const)('uses the authoritative liability for %j', (accounting, invoiceVat, due, net) => {
    expect(contributionSales(lines, accounting as VatAccounting)).toEqual({
      grossPence: 24_000,
      invoiceVatPence: invoiceVat,
      vatDuePence: due,
      netSalesPence: net,
    });
  });

  it('uses the discounted payable lines and their individual VAT rates', () => {
    const mixed = [...lines, pricedLine('general_repairs', 'materials', 10_500, 'reduced')];
    const plan = paymentPlan(mixed, 'pay_in_full', paymentTermsOf(30, 5));
    expect(contributionSales(plan.lines, { scheme: 'standard' })).toEqual({
      grossPence: 32_775,
      invoiceVatPence: 4_275,
      vatDuePence: 4_275,
      netSalesPence: 28_500,
    });
    expect(contributionSales(plan.lines, { scheme: 'flat_rate', flatRateBps: 950 })).toMatchObject({
      vatDuePence: 3_114,
      netSalesPence: 29_661,
    });
  });
  it('uses the actual receipt split for FRS rounding and requires reconciliation', () => {
    const tiny = [pricedLine('general_repairs', 'labour', 200)];
    expect(contributionSales(tiny, { scheme: 'flat_rate', flatRateBps: 950 }, [100, 100])).toMatchObject({
      vatDuePence: 20,
      netSalesPence: 180,
    });
    expect(contributionSales(tiny, { scheme: 'flat_rate', flatRateBps: 950 }, [200])).toMatchObject({
      vatDuePence: 19,
      netSalesPence: 181,
    });
    expect(() => contributionSales(tiny, { scheme: 'standard' }, [100])).toThrow();
  });
  it('includes charged contractor VAT when irrecoverable and never treats CIS withholding as a saving', () => {
    const input = {
      agreedPayPence: 10_000,
      receiptMaterialsPence: 1000,
      cisInScope: false,
      contractorVatRegistered: true,
    };
    expect(contractorContributionCost(input, { scheme: 'flat_rate', flatRateBps: 950 })).toEqual({
      costPence: 12_000,
      irrecoverableVatPence: 2000,
    });
    expect(contractorContributionCost(input, { scheme: 'standard' })).toEqual({
      costPence: 10_000,
      irrecoverableVatPence: 0,
    });
    expect(contractorContributionCost({ ...input, cisInScope: true }, { scheme: 'standard' })).toEqual({
      costPence: 10_000,
      irrecoverableVatPence: 0,
    });
    expect(
      contractorContributionCost({ ...input, contractorVatRegistered: false }, { scheme: 'not_registered' }),
    ).toEqual({ costPence: 10_000, irrecoverableVatPence: 0 });
  });
});
