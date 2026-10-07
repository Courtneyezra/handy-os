/**
 * The money rules that need no database: pence, VAT, the deposit and pay-in-full rules, the
 * Construction Industry Scheme, what a handyman is paid, tax dates, his documents and the fake
 * payment provider.
 */
import { describe, expect, it } from 'vitest';
import { LINE_CATEGORIES, PricedLine, type LineCategory } from '@handy-os/contracts';
import { agreementVersion, CURRENT_AGREEMENT_VERSION } from './agreement';
import { CIS_DEDUCTION_BPS, CIS_TREATMENT, cisDeduction, jobWithinCis } from './cis';
import { addMonths, taxMonthOf, taxYearOf, ukDate } from './dates';
import {
  jobStatement,
  monthlyCisStatement,
  requireDocumentFacts,
  NOT_A_VAT_INVOICE,
  REVERSE_CHARGE_WORDING,
  SELF_BILLED_MARK,
  SELF_BILLED_OUTPUT_TAX,
  yearSummary,
  type Issuer,
  type PayoutRecord,
  type Subcontractor,
} from './documents';
import { MissingDocumentFactError } from './errors';
import { depositFor, payInFull, paymentPlan, TODAYS_PAYMENT_TERMS } from './payment-terms';
import { payoutAmounts, payoutBlockers } from './payout-rules';
import { allocate, formatPounds, NotPenceError, pence, portion, ratio, toNearestPound } from './pence';
import { createFakePaymentProvider } from './provider';
import { renderDocument } from './render';
import { BLINDS_LINES, REPAIR_LINES } from './test-support';
import { thresholdWatch } from './threshold-watch';
import {
  lineTotals,
  pricedLine,
  vatDueOnPayment,
  vatInGross,
  vatInPayment,
  vatOnLine,
  type VatAccounting,
} from './vat';

const UNREGISTERED: VatAccounting = { scheme: 'not_registered' };
const STANDARD: VatAccounting = { scheme: 'standard' };
const FLAT_RATE: VatAccounting = { scheme: 'flat_rate', flatRateBps: 950 };

describe('pence', () => {
  it('is a whole number, zero or more: a float or a negative is refused', () => {
    expect(pence(0)).toBe(0);
    expect(pence(10100)).toBe(10100);
    for (const bad of [0.1 + 0.2, 86.5, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])
      expect(() => pence(bad)).toThrow(NotPenceError);
  });

  it('rounds a share to the nearest penny, a half going up, in exact arithmetic', () => {
    expect(portion(8600, 3000)).toBe(2580);
    expect(portion(4100, 950)).toBe(390); // 389.5
    expect(portion(4099, 950)).toBe(389); // 389.405
    expect(ratio(1, 1, 2)).toBe(1);
    expect(ratio(1, 1, 3)).toBe(0);
    // Past what a float product could hold exactly.
    expect(ratio(9_000_000_000_000, 9_000_000_000_000, 9_000_000_000_000)).toBe(9_000_000_000_000);
    expect(toNearestPound(4080)).toBe(4100);
    expect(toNearestPound(4049)).toBe(4000);
    expect(toNearestPound(4050)).toBe(4100);
  });

  it('splits an amount into whole pence that add up to it exactly', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(303, [8600, 1500])).toEqual([258, 45]);
    expect(allocate(0, [0, 0])).toEqual([0, 0]);
    expect(() => allocate(1, [0, 0])).toThrow(RangeError);
    for (const total of [1, 7, 99, 12345]) {
      const shares = allocate(total, [3, 5, 11, 2]);
      expect(shares.reduce((a, b) => a + b, 0)).toBe(total);
    }
  });

  it('prints as pounds and pence', () => {
    expect(formatPounds(0)).toBe('£0.00');
    expect(formatPounds(123456)).toBe('£1,234.56');
    expect(formatPounds(9_000_000)).toBe('£90,000.00');
    expect(formatPounds(-1720)).toBe('-£17.20');
  });
});

describe('VAT on every line', () => {
  it('records the rate on the line: standard 20%, reduced 5%, zero', () => {
    expect(pricedLine('general_repairs', 'labour', 8600)).toEqual({
      category: 'general_repairs',
      kind: 'labour',
      grossPence: 8600,
      vatRate: 'standard',
      vatRateBps: 2000,
    });
    expect(pricedLine('bathroom_fitting', 'materials', 10500, 'reduced').vatRateBps).toBe(500);
    expect(pricedLine('general_repairs', 'materials', 5000, 'zero').vatRateBps).toBe(0);
  });

  it('refuses a line whose rate contradicts its name, or that carries extra fields', () => {
    const line = pricedLine('general_repairs', 'labour', 8600);
    expect(PricedLine.safeParse(line).success).toBe(true);
    expect(PricedLine.safeParse({ ...line, vatRate: 'zero' }).success).toBe(false);
    expect(PricedLine.safeParse({ ...line, vatRateBps: 0 }).success).toBe(false);
    expect(PricedLine.safeParse({ ...line, grossPence: 86.5 }).success).toBe(false);
    expect(PricedLine.safeParse({ ...line, description: 'a note' }).success).toBe(false);
  });

  it('takes the VAT out of a VAT-inclusive amount: a sixth at 20%, a twenty-first at 5%', () => {
    expect(vatInGross(12000, 2000)).toBe(2000);
    expect(vatInGross(10500, 500)).toBe(500);
    expect(vatInGross(8600, 2000)).toBe(1433);
    expect(vatInGross(5000, 0)).toBe(0);
  });

  it('charges nothing while the business is not registered, though the line still carries its rate', () => {
    const line = pricedLine('general_repairs', 'labour', 8600);
    expect(vatOnLine(line, UNREGISTERED)).toBe(0);
    expect(vatOnLine(line, STANDARD)).toBe(1433);
    expect(vatOnLine(line, FLAT_RATE)).toBe(1433);
    expect(lineTotals(REPAIR_LINES, UNREGISTERED)).toMatchObject({ grossPence: 10100, vatPence: 0 });
  });

  it('totals line by line, with a row per rate', () => {
    const lines = [
      ...REPAIR_LINES,
      pricedLine('bathroom_fitting', 'labour', 10500, 'reduced'),
      pricedLine('general_repairs', 'materials', 5000, 'zero'),
    ];
    const totals = lineTotals(lines, STANDARD);
    expect(totals).toMatchObject({
      grossPence: 25600,
      vatPence: 1433 + 250 + 500,
      netPence: 25600 - 2183,
      labourGrossPence: 19100,
      materialsGrossPence: 6500,
    });
    expect(totals.byRate).toEqual([
      { vatRate: 'standard', vatRateBps: 2000, grossPence: 10100, vatPence: 1683 },
      { vatRate: 'reduced', vatRateBps: 500, grossPence: 10500, vatPence: 500 },
      { vatRate: 'zero', vatRateBps: 0, grossPence: 5000, vatPence: 0 },
    ]);
  });

  it('puts the VAT of an invoice across its payments so the parts add up to the whole', () => {
    const invoice = { totalGrossPence: 10100, totalVatPence: 1683 };
    const deposit = vatInPayment({ ...invoice, paidBeforePence: 0, amountPence: 4100 });
    const balance = vatInPayment({ ...invoice, paidBeforePence: 4100, amountPence: 6000 });
    expect([deposit, balance]).toEqual([683, 1000]);
    expect(deposit + balance).toBe(1683);
    expect(vatInPayment({ ...invoice, paidBeforePence: 0, amountPence: 10100 })).toBe(1683);
    expect(() => vatInPayment({ ...invoice, paidBeforePence: 4100, amountPence: 6001 })).toThrow(RangeError);
  });

  it('owes HMRC the line VAT on standard accounting, and a flat share of takings on the Flat Rate Scheme', () => {
    expect(vatDueOnPayment(UNREGISTERED, 4100, 0)).toBe(0);
    expect(vatDueOnPayment(STANDARD, 4100, 683)).toBe(683);
    expect(vatDueOnPayment(FLAT_RATE, 4100, 683)).toBe(390);
    expect(vatDueOnPayment({ scheme: 'flat_rate', flatRateBps: 850 }, 10000, 1667)).toBe(850);
  });
});

describe('the deposit and pay-in-full rules', () => {
  it('today: all of the materials, 30% of the labour, 3% off for paying in full', () => {
    expect(TODAYS_PAYMENT_TERMS).toEqual({
      depositMaterialsBps: 10_000,
      depositLabourBps: 3000,
      payInFullDiscountBps: 300,
    });
  });

  it('takes all of the materials and 30% of the labour as deposit, rounded to the pound', () => {
    expect(depositFor(REPAIR_LINES)).toBe(4100); // £15 + £25.80 = £40.80
    expect(depositFor([pricedLine('carpentry', 'labour', 10000)])).toBe(3000);
    expect(depositFor([pricedLine('carpentry', 'labour', 9800)])).toBe(2900); // £29.40
    expect(depositFor([pricedLine('carpentry', 'labour', 9950)])).toBe(3000); // £29.85
    expect(depositFor([pricedLine('carpentry', 'materials', 12345)])).toBe(12300);
    expect(depositFor([])).toBe(0);
  });

  it('never asks for a deposit larger than the job', () => {
    expect(depositFor([pricedLine('sealant', 'materials', 50)])).toBe(50);
  });

  it('takes 3% off every line in proportion for paying in full, to the penny', () => {
    const { lines, discountPence } = payInFull(REPAIR_LINES);
    expect(discountPence).toBe(303);
    expect(lines.map((l) => l.grossPence)).toEqual([8342, 1455]);
    expect(lines.map((l) => l.vatRateBps)).toEqual([2000, 2000]);
    // VAT follows the discounted price.
    expect(lineTotals(lines, STANDARD).vatPence).toBe(vatInGross(8342, 2000) + vatInGross(1455, 2000));
    expect(REPAIR_LINES.map((l) => l.grossPence)).toEqual([8600, 1500]);
  });

  it('plans the payments for either choice', () => {
    expect(paymentPlan(REPAIR_LINES, 'deposit_then_balance')).toMatchObject({
      totalGrossPence: 10100,
      discountPence: 0,
      dueOnAcceptancePence: 4100,
      balancePence: 6000,
    });
    expect(paymentPlan(REPAIR_LINES, 'pay_in_full')).toMatchObject({
      totalGrossPence: 9797,
      discountPence: 303,
      dueOnAcceptancePence: 9797,
      balancePence: 0,
    });
  });
});

describe('the Construction Industry Scheme', () => {
  const lineOf = (category: LineCategory) => pricedLine(category, 'labour', 5000);

  it('classifies every category of work, one way or the other', () => {
    expect(Object.keys(CIS_TREATMENT).sort()).toEqual([...LINE_CATEGORIES].sort());
  });

  it('keeps out the work the scheme excludes', () => {
    const outside: LineCategory[] = [
      'curtain_blind_fitting',
      'carpet_fitting',
      'flat_pack_assembly',
      'garden_maintenance',
      'waste_removal',
      'system_small_addition',
      'reschedule_fee',
    ];
    for (const category of outside) expect(jobWithinCis([lineOf(category)]), category).toBe(false);
    expect(jobWithinCis(outside.map(lineOf))).toBe(false);
    expect(jobWithinCis([])).toBe(false);
  });

  it('brings the whole job in when any line is a construction operation', () => {
    for (const category of ['general_repairs', 'painting_decorating', 'tiling', 'fencing'] as const)
      expect(jobWithinCis([lineOf(category)]), category).toBe(true);
    expect(jobWithinCis([lineOf('flat_pack_assembly'), lineOf('waste_removal'), lineOf('plastering')])).toBe(
      true,
    );
  });

  it('withholds 20% from a registered handyman, 30% from an unverified one, nothing on gross status', () => {
    expect(CIS_DEDUCTION_BPS).toEqual({ unverified: 3000, registered_net: 2000, registered_gross: 0 });
    const on = (cisStatus: keyof typeof CIS_DEDUCTION_BPS, cisInScope = true) =>
      cisDeduction({ labourPence: 8600, cisInScope, cisStatus });
    expect(on('registered_net')).toEqual({ bps: 2000, pence: 1720 });
    expect(on('unverified')).toEqual({ bps: 3000, pence: 2580 });
    expect(on('registered_gross')).toEqual({ bps: 0, pence: 0 });
  });

  it('withholds nothing on a job outside the scheme, whatever his standing', () => {
    expect(cisDeduction({ labourPence: 8600, cisInScope: false, cisStatus: 'unverified' })).toEqual({
      bps: 3000,
      pence: 0,
    });
  });
});

describe('what a handyman is paid', () => {
  const facts = {
    labourPence: 8600,
    materialsPence: 1500,
    cisInScope: true,
    cisStatus: 'registered_net',
    contractorVatRegistered: false,
    businessVatRegistered: true,
  } as const;

  it('takes the deduction from his labour only, never his materials', () => {
    expect(payoutAmounts(facts)).toEqual({
      vatRateBps: 2000,
      cisDeductionBps: 2000,
      cisDeductionPence: 1720,
      selfBilled: false,
      vatPence: 0,
      reverseCharge: false,
      reverseChargeVatPence: 0,
      netPence: 8380,
    });
    // Materials alone: nothing to deduct from.
    expect(payoutAmounts({ ...facts, labourPence: 0, cisStatus: 'unverified' })).toMatchObject({
      cisDeductionPence: 0,
      netPence: 1500,
    });
    // More materials changes the deduction by nothing.
    expect(payoutAmounts({ ...facts, materialsPence: 99900 }).cisDeductionPence).toBe(1720);
  });

  it('self-bills a VAT-registered handyman and pays his VAT on a job outside the scheme', () => {
    expect(payoutAmounts({ ...facts, cisInScope: false, contractorVatRegistered: true })).toMatchObject({
      selfBilled: true,
      vatPence: 2020,
      reverseCharge: false,
      cisDeductionPence: 0,
      netPence: 12120,
    });
  });

  it('applies the reverse charge on a job within the scheme: he charges no VAT', () => {
    expect(
      payoutAmounts({ ...facts, cisStatus: 'registered_gross', contractorVatRegistered: true }),
    ).toMatchObject({
      selfBilled: true,
      vatPence: 0,
      reverseCharge: true,
      reverseChargeVatPence: 2020,
      netPence: 10100,
    });
  });

  it('cannot self-bill or reverse-charge while the business itself is not registered', () => {
    expect(
      payoutAmounts({ ...facts, contractorVatRegistered: true, businessVatRegistered: false }),
    ).toMatchObject({ selfBilled: false, reverseCharge: false, vatPence: 2020, netPence: 10400 });
  });

  it('is due only after sign-off: completion photos and the balance paid', () => {
    expect(payoutBlockers({ invoiceStatus: 'paid', completionPhotos: 2 })).toEqual([]);
    expect(payoutBlockers({ invoiceStatus: 'open', completionPhotos: 2 })).toEqual(['balance_unpaid']);
    expect(payoutBlockers({ invoiceStatus: 'paid', completionPhotos: 0 })).toEqual(['no_completion_photos']);
    expect(payoutBlockers({ invoiceStatus: null, completionPhotos: 0 })).toEqual([
      'no_invoice',
      'no_completion_photos',
    ]);
    expect(payoutBlockers({ invoiceStatus: 'void', completionPhotos: 1 })).toEqual(['no_invoice']);
  });
});

describe('tax dates', () => {
  it('reads an instant as its date in the UK', () => {
    expect(ukDate(new Date('2026-06-30T23:30:00Z'))).toBe('2026-07-01'); // summer time
    expect(ukDate(new Date('2026-12-31T23:30:00Z'))).toBe('2026-12-31');
    expect(ukDate(new Date('2026-10-06T08:00:00Z'))).toBe('2026-10-06');
  });

  it('runs a tax month from the 6th to the 5th', () => {
    expect(taxMonthOf('2026-10-05')).toEqual({ startsOn: '2026-09-06', endsOn: '2026-10-05' });
    expect(taxMonthOf('2026-10-06')).toEqual({ startsOn: '2026-10-06', endsOn: '2026-11-05' });
    expect(taxMonthOf('2027-01-03')).toEqual({ startsOn: '2026-12-06', endsOn: '2027-01-05' });
  });

  it('runs a tax year from 6 April to 5 April', () => {
    expect(taxYearOf('2026-04-05')).toEqual({
      startsOn: '2025-04-06',
      endsOn: '2026-04-05',
      label: '2025-26',
    });
    expect(taxYearOf('2026-04-06')).toEqual({
      startsOn: '2026-04-06',
      endsOn: '2027-04-05',
      label: '2026-27',
    });
    expect(taxYearOf('2099-12-31').label).toBe('2099-00');
  });

  it('moves a date by months without leaving the calendar', () => {
    expect(addMonths('2026-10-06', 12)).toBe('2027-10-06');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(() => addMonths('2026-02-30', 1)).toThrow(RangeError);
  });
});

describe('the threshold watch', () => {
  const paid = (paidOn: string | null, labourPence: number, materialsPence = 0) => ({
    paidOn,
    labourPence,
    materialsPence,
  });

  it('counts the twelve months to the day, on labour and materials, paid only', () => {
    const watch = thresholdWatch(
      [
        paid('2025-10-06', 1_000_000), // a day too old
        paid('2025-10-07', 2_000_000),
        paid('2026-10-06', 2_300_000, 100_000),
        paid('2026-10-07', 5_000_000), // after the day asked about
        paid(null, 5_000_000), // not paid yet
      ],
      '2026-10-06',
    );
    expect(watch.period).toEqual({ startsOn: '2025-10-07', endsOn: '2026-10-06' });
    expect(watch.turnoverPence).toBe(4_400_000);
  });

  it('reads the total against £90,000 and each Making Tax Digital threshold', () => {
    const watch = thresholdWatch([paid('2026-06-01', 4_400_000)], '2026-10-06');
    expect(watch.readings.map((r) => [r.threshold, r.limitPence, r.level, r.headroomPence])).toEqual([
      ['vat_registration', 9_000_000, 'clear', 4_600_000],
      ['mtd_income_tax', 5_000_000, 'approaching', 600_000],
      ['mtd_income_tax', 3_000_000, 'over', 0],
      ['mtd_income_tax', 2_000_000, 'over', 0],
    ]);
    expect(watch.readings.map((r) => r.appliesFrom)).toEqual([
      null,
      '2026-04-06',
      '2027-04-06',
      '2028-04-06',
    ]);
  });

  it('warns at four fifths of a threshold and says so once over it', () => {
    const level = (pence: number) =>
      thresholdWatch([paid('2026-06-01', pence)], '2026-10-06').readings[0]!.level;
    expect(level(7_199_999)).toBe('clear');
    expect(level(7_200_000)).toBe('approaching');
    expect(level(9_000_000)).toBe('approaching');
    expect(level(9_000_001)).toBe('over');
  });

  it('always says it sees only what the business paid', () => {
    const text = renderDocument(thresholdWatch([paid('2026-06-01', 8_000_000)], '2026-10-06'));
    expect(text).toContain('[APPROACHING] We have paid you £80,000.00 in the last twelve months');
    expect(text).toContain('£90,000.00 at which you must register for VAT');
    expect(text).toContain('Add your other work');
  });
});

describe('the handyman’s documents', () => {
  const issuer: Issuer = {
    tradingName: 'Handy Services',
    legalEntity: 'Test Trading Ltd',
    vatNumber: 'GB000000000',
    cisEmployerReference: '000/XX00000',
  };
  const handyman: Subcontractor = {
    partyId: '00000000-0000-4000-8000-000000000001',
    legalName: 'Test Handyman',
    address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
    utr: '0000000000',
    vatNumber: null,
    cisVerificationReference: 'V0000000000',
  };
  const payout = (over: Partial<PayoutRecord> = {}): PayoutRecord => ({
    payoutId: '00000000-0000-4000-8000-0000000000a1',
    jobId: '00000000-0000-4000-8000-0000000000b1',
    statementNumber: 7,
    labourPence: 8600,
    materialsPence: 1500,
    cisInScope: true,
    cisStatus: 'registered_net',
    cisDeductionBps: 2000,
    cisDeductionPence: 1720,
    selfBilled: false,
    vatPence: 0,
    reverseCharge: false,
    reverseChargeVatPence: 0,
    netPence: 8380,
    vatRateBps: 2000,
    issuer,
    subcontractor: handyman,
    signedOffOn: '2026-10-12',
    paidOn: '2026-10-12',
    ...over,
  });

  it('states one job: labour, materials, the deduction and what he is paid', () => {
    const statement = jobStatement(payout());
    expect(statement).toMatchObject({
      document: 'job_statement',
      number: 7,
      date: '2026-10-12',
      labourPence: 8600,
      materialsPence: 1500,
      grossPence: 10100,
      cisDeductionPence: 1720,
      netPence: 8380,
      wording: [],
    });
    const text = renderDocument(statement);
    expect(text).toContain('STATEMENT OF PAYMENT 7');
    expect(text).toContain('Date: 12 October 2026');
    expect(text).toContain('To: Test Handyman, 2 Test Street, Nottingham, NG1 1AA');
    expect(text).toContain('From: Test Trading Ltd trading as Handy Services');
    expect(text).toMatch(/CIS deduction at 20% of labour\s+-£17\.20/);
    expect(text).toMatch(/Paid to you\s+£83\.80/);
    expect(text).not.toContain('VAT');
  });

  it('says so when the job is outside the scheme', () => {
    const text = renderDocument(
      jobStatement(payout({ cisInScope: false, cisDeductionPence: 0, netPence: 10100 })),
    );
    expect(text).toContain('outside the Construction Industry Scheme: nothing is deducted');
  });

  it('is a self-billed invoice for a VAT-registered handyman, with the wording that makes it one', () => {
    const joiner = { ...handyman, legalName: 'Test Joiner', vatNumber: 'GB000000001' };
    const charged = jobStatement(
      payout({
        subcontractor: joiner,
        cisInScope: false,
        cisDeductionPence: 0,
        selfBilled: true,
        vatPence: 2020,
        netPence: 12120,
      }),
    );
    expect(charged.document).toBe('self_billed_invoice');
    expect(charged.wording).toEqual([SELF_BILLED_MARK, SELF_BILLED_OUTPUT_TAX]);
    const text = renderDocument(charged);
    expect(text).toContain('SELF-BILLED INVOICE 7');
    expect(text).toContain('Supplier VAT number: GB000000001');
    expect(text).toContain('Customer VAT number: GB000000000');
    expect(text).toMatch(/VAT at 20%\s+£20\.20/);
    expect(text).toContain('The VAT shown is your output tax due to HMRC.');
  });

  it('carries the reverse-charge wording where he charges no VAT', () => {
    const joiner = { ...handyman, vatNumber: 'GB000000001' };
    const reversed = jobStatement(
      payout({
        subcontractor: joiner,
        cisStatus: 'registered_gross',
        cisDeductionBps: 0,
        cisDeductionPence: 0,
        selfBilled: true,
        reverseCharge: true,
        reverseChargeVatPence: 2020,
        netPence: 10100,
      }),
    );
    expect(reversed.wording).toEqual([SELF_BILLED_MARK, REVERSE_CHARGE_WORDING]);
    const text = renderDocument(reversed);
    expect(text).toMatch(/VAT at 20% \(reverse charge\)\s+£20\.20/);
    expect(text).toContain('Reverse charge: customer to pay the VAT to HMRC.');
    expect(text).toMatch(/Paid to you\s+£101\.00/);
  });

  it('will not make a self-billed invoice without both VAT numbers', () => {
    const selfBilled = payout({ selfBilled: true, vatPence: 2020, netPence: 10400 });
    expect(() => jobStatement(selfBilled)).toThrow(MissingDocumentFactError);
    expect(() =>
      jobStatement({
        ...selfBilled,
        issuer: { ...issuer, vatNumber: null },
        subcontractor: { ...handyman, vatNumber: 'GB000000001' },
      }),
    ).toThrow(/the business's VAT number/);
  });

  it('refuses, before approval, a payout whose documents would lack a fact they must show', () => {
    expect(() => requireDocumentFacts(payout())).not.toThrow();
    expect(() => requireDocumentFacts(payout({ selfBilled: true }))).toThrow(/his VAT number/);
    expect(() =>
      requireDocumentFacts(
        payout({
          cisInScope: false,
          issuer: { ...issuer, cisEmployerReference: null },
          subcontractor: { ...handyman, utr: null },
        }),
      ),
    ).not.toThrow();
    expect(() => requireDocumentFacts(payout({ issuer: { ...issuer, cisEmployerReference: null } }))).toThrow(
      /cis\.employer_reference/,
    );
    expect(() => requireDocumentFacts(payout({ subcontractor: { ...handyman, utr: null } }))).toThrow(
      /Unique Taxpayer Reference/,
    );
    const unverified = { cisStatus: 'unverified', cisDeductionBps: 3000 } as const;
    expect(() => requireDocumentFacts(payout(unverified))).not.toThrow();
    expect(() =>
      requireDocumentFacts(
        payout({ ...unverified, subcontractor: { ...handyman, cisVerificationReference: null } }),
      ),
    ).toThrow(/verification number/);
  });

  it('tells a VAT-registered handyman to invoice himself while the business cannot self-bill', () => {
    const statement = jobStatement(
      payout({
        issuer: { ...issuer, vatNumber: null },
        subcontractor: { ...handyman, vatNumber: 'GB000000001' },
        vatPence: 2020,
        netPence: 10400,
      }),
    );
    expect(statement.document).toBe('job_statement');
    expect(statement.wording).toEqual([NOT_A_VAT_INVOICE]);
  });

  const month = [
    payout(),
    payout({ payoutId: 'p2', jobId: 'j2', statementNumber: 8, paidOn: '2026-11-05' }),
    // The next tax month.
    payout({ payoutId: 'p3', jobId: 'j3', statementNumber: 9, paidOn: '2026-11-06' }),
    // Outside the scheme: not a scheme payment.
    payout({
      payoutId: 'p4',
      jobId: 'j4',
      statementNumber: 10,
      cisInScope: false,
      cisDeductionPence: 0,
      netPence: 10100,
    }),
    // Signed off but not yet paid.
    payout({ payoutId: 'p5', jobId: 'j5', statementNumber: 11, paidOn: null }),
  ];

  it('gives the tax month’s payment and deduction statement with what the scheme requires on it', () => {
    const statement = monthlyCisStatement(issuer, handyman, month, '2026-10-20');
    expect(statement).toMatchObject({
      document: 'cis_payment_deduction_statement',
      taxMonth: { startsOn: '2026-10-06', endsOn: '2026-11-05' },
      grossPence: 20200,
      materialsPence: 3000,
      liableToDeductionPence: 17200,
      deductedPence: 3440,
      payablePence: 16760,
      deductionRatesBps: [2000],
      verificationReference: null,
    });
    expect(statement.payments.map((p) => p.statementNumber)).toEqual([7, 8]);
    const text = renderDocument(statement);
    expect(text).toContain('Tax month: 6 October 2026 to 5 November 2026');
    expect(text).toContain('Contractor: Test Trading Ltd trading as Handy Services');
    expect(text).toContain('Employer reference: 000/XX00000');
    expect(text).toContain('Subcontractor: Test Handyman');
    expect(text).toContain('Unique Taxpayer Reference: 0000000000');
    expect(text).toMatch(/Gross amount paid \(before VAT\)\s+£202\.00/);
    expect(text).toMatch(/Less cost of materials\s+£30\.00/);
    expect(text).toMatch(/Amount deducted at 20%\s+£34\.40/);
    expect(text).not.toContain('Verification number');
  });

  it('shows the verification number where 30% was taken', () => {
    const statement = monthlyCisStatement(
      issuer,
      handyman,
      [payout({ cisStatus: 'unverified', cisDeductionBps: 3000, cisDeductionPence: 2580, netPence: 7520 })],
      '2026-10-12',
    );
    expect(statement.verificationReference).toBe('V0000000000');
    expect(statement.deductionRatesBps).toEqual([3000]);
    expect(renderDocument(statement)).toContain('Verification number: V0000000000');
  });

  it('cannot be produced without the business’s employer reference or his taxpayer reference', () => {
    const noReference = { ...issuer, cisEmployerReference: null };
    expect(() =>
      monthlyCisStatement(issuer, handyman, [payout({ issuer: noReference })], '2026-10-20'),
    ).toThrow(/cis\.employer_reference/);
    expect(() => monthlyCisStatement(noReference, handyman, [], '2026-10-20')).toThrow(
      /cis\.employer_reference/,
    );
    const noUtr = { ...handyman, utr: null };
    expect(() =>
      monthlyCisStatement(issuer, handyman, [payout({ subcontractor: noUtr })], '2026-10-20'),
    ).toThrow(/Unique Taxpayer Reference/);
    expect(() => monthlyCisStatement(issuer, noUtr, [], '2026-10-20')).toThrow(MissingDocumentFactError);
  });

  it('cannot be produced without the verification number where 30% was taken', () => {
    const unverified = payout({
      cisStatus: 'unverified',
      cisDeductionBps: 3000,
      cisDeductionPence: 2580,
      netPence: 7520,
      subcontractor: { ...handyman, cisVerificationReference: null },
    });
    expect(() => monthlyCisStatement(issuer, handyman, [unverified], '2026-10-12')).toThrow(
      /verification number/,
    );
  });

  it('names both sides as they stood when he was paid, not as they stand now', () => {
    const then = payout({
      cisStatus: 'unverified',
      cisDeductionBps: 3000,
      cisDeductionPence: 2580,
      netPence: 7520,
      subcontractor: { ...handyman, legalName: 'Old Name', cisVerificationReference: 'V0000000000/AA' },
    });
    const now = { ...handyman, legalName: 'New Name', cisVerificationReference: 'V0000000009' };
    const statement = monthlyCisStatement({ ...issuer, vatNumber: null }, now, [then], '2026-10-12');
    expect(statement.subcontractor.legalName).toBe('Old Name');
    expect(statement.verificationReference).toBe('V0000000000/AA');
    expect(statement.issuer.vatNumber).toBe('GB000000000');
    expect(yearSummary(issuer, now, [then], '2026-10-12').subcontractor.legalName).toBe('Old Name');
    expect(yearSummary(issuer, now, [], '2026-10-12').subcontractor.legalName).toBe('New Name');
  });

  it('sums the tax year: total paid, total deducted, materials and jobs', () => {
    const summary = yearSummary(
      issuer,
      handyman,
      [...month, payout({ payoutId: 'p6', jobId: 'j6', statementNumber: 1, paidOn: '2026-04-05' })],
      '2026-10-20',
    );
    expect(summary).toMatchObject({
      document: 'year_summary',
      taxYear: { startsOn: '2026-04-06', endsOn: '2027-04-05', label: '2026-27' },
      jobs: 4,
      grossPaidPence: 40400,
      labourPence: 34400,
      materialsPence: 6000,
      cisDeductedPence: 5160,
      netPaidPence: 35240,
    });
    const text = renderDocument(summary);
    expect(text).toContain('YEAR SUMMARY 2026-27');
    expect(text).toContain('Jobs paid: 4');
    expect(text).toMatch(/Total paid to you before deductions\s+£404\.00/);
    expect(text).toMatch(/Deducted under the CIS\s+£51\.60/);
  });
});

describe('the contractor agreement', () => {
  it('carries the clauses the system relies on, in every version', () => {
    expect(CURRENT_AGREEMENT_VERSION.version).toBe(1);
    expect(agreementVersion(1)).toBe(CURRENT_AGREEMENT_VERSION);
    expect(agreementVersion(99)).toBeUndefined();
    expect(Object.keys(CURRENT_AGREEMENT_VERSION.clauses)).toEqual([
      'statements',
      'self_billing',
      'substitute_or_helper',
    ]);
  });
});

describe('the fake payment provider', () => {
  const request = {
    idempotencyKey: 'k1',
    amountPence: 4100,
    currency: 'GBP',
    invoiceId: 'i',
    jobId: 'j',
  } as const;

  it('takes nothing until the customer pays, then reports when', async () => {
    const provider = createFakePaymentProvider();
    const asked = await provider.requestPayment(request);
    expect(asked).toMatchObject({ status: 'pending', amountPence: 4100, succeededAt: null });
    expect(asked.payUrl).toMatch(/^https:\/\/pay\.example\.invalid\//);
    const at = new Date('2026-10-12T10:00:00Z');
    provider.settlePayment(asked.reference, at);
    expect(await provider.getPayment(asked.reference)).toMatchObject({
      status: 'succeeded',
      succeededAt: at,
    });
    expect(() => provider.failPayment(asked.reference)).toThrow(/already succeeded/);
    expect(await provider.getPayment('nope')).toBeNull();
  });

  it('answers a retried request with the first one', async () => {
    const provider = createFakePaymentProvider();
    const first = await provider.requestPayment(request);
    expect((await provider.requestPayment(request)).reference).toBe(first.reference);
    expect((await provider.requestPayment({ ...request, idempotencyKey: 'k2' })).reference).not.toBe(
      first.reference,
    );
  });

  it('moves whole pence only', async () => {
    const provider = createFakePaymentProvider();
    await expect(provider.requestPayment({ ...request, amountPence: 41.5 })).rejects.toThrow(NotPenceError);
    await expect(provider.requestPayment({ ...request, amountPence: 0 })).rejects.toThrow(RangeError);
  });

  it('sends a payout, or fails to, and says which', async () => {
    const now = new Date('2026-10-12T16:00:00Z');
    const provider = createFakePaymentProvider({ now: () => now });
    const transfer = {
      idempotencyKey: 'p1',
      amountPence: 8380,
      currency: 'GBP',
      payoutId: 'p',
      recipient: 'r',
    } as const;
    const sent = await provider.sendPayout(transfer);
    expect(sent).toMatchObject({ status: 'succeeded', amountPence: 8380, succeededAt: now });
    expect((await provider.sendPayout(transfer)).reference).toBe(sent.reference);
    expect(await provider.getPayout(sent.reference)).toEqual(sent);
    provider.failPayouts(true);
    expect(await provider.sendPayout({ ...transfer, idempotencyKey: 'p2' })).toMatchObject({
      status: 'failed',
      succeededAt: null,
    });
  });
});

it('the blinds job and the repair job cost the same and differ only in the scheme', () => {
  expect(lineTotals(BLINDS_LINES, STANDARD).grossPence).toBe(lineTotals(REPAIR_LINES, STANDARD).grossPence);
  expect([jobWithinCis(REPAIR_LINES), jobWithinCis(BLINDS_LINES)]).toEqual([true, false]);
});
