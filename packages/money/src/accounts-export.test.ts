/**
 * The accountant's figures (the captain's plan for the one-agent build, part vat-figures-now): each
 * expectation below is worked by hand from the payments, never read back from the code.
 *
 * Standard accounting, one job of £120 with 20% VAT inside it:
 *   deposit £36 on 28 Mar            VAT inside £6   -> Q1
 *   balance £84 at 23:30 UTC 31 Mar  London is already 1 Apr (BST), VAT inside £14 -> Q2
 *   refund £12 on 10 Apr             VAT given back 12 x 20/120 = £2 -> Q2
 *   a handyman's payout due 20 May   £50 of labour plus £10 VAT he charged, £10 CIS withheld
 * Q1 box 1 = £6, box 6 = £36 - £6 = £30.
 * Q2 box 1 = £14 - £2 = £12, box 4 = £10, box 5 = £2, box 6 = (£84 - £12) - £12 = £60, box 7 = £50.
 *
 * Flat Rate Scheme at 9.5%: a £120 payment owes 9.5% of £120 = £11.40, box 6 is the whole £120.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { bookkeepingExportFor, vatQuarterEnd, vatReturnFor } from './accounts-export';
import { credit, debit, postEntry } from './ledger';
import { issueInvoice } from './invoices';
import { refundCustomer } from './refund';
import { newJob, pay, TEST, useVat } from './test-support';
import { pricedLine } from './vat';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const second = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.second, work);

const LINE = [pricedLine('general_repairs', 'labour', 12_000)];

async function pricedInvoice(scope: BusinessScope, business: SeededBusiness) {
  const jobId = await newJob(scope, business);
  const invoice = await issueInvoice(scope, {
    jobId,
    lines: LINE,
    paymentOption: 'deposit_then_balance',
    by: TEST,
  });
  return { jobId, invoiceId: invoice.invoiceId };
}

describe('the quarter', () => {
  it('ends the day before three months on, and starts on the first of a month', () => {
    expect(vatQuarterEnd('2026-01-01')).toBe('2026-03-31');
    expect(vatQuarterEnd('2026-02-01')).toBe('2026-04-30');
    expect(vatQuarterEnd('2026-10-01')).toBe('2026-12-31');
    expect(() => vatQuarterEnd('2026-04-15')).toThrow(RangeError);
  });
});

describe('standard accounting across a quarter end, a refund and a payout', () => {
  let jobId: string;
  beforeAll(async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const made = await pricedInvoice(scope, seeded.first);
      jobId = made.jobId;
      await pay(scope, made.invoiceId, 3_600, new Date('2026-03-28T12:00:00Z'));
      await pay(scope, made.invoiceId, 8_400, new Date('2026-03-31T23:30:00Z'));
      await refundCustomer(scope, {
        jobId,
        amountPence: 1_200,
        by: TEST,
        at: new Date('2026-04-10T12:00:00Z'),
        idempotencyKey: `refund:${jobId}`,
      });
      await postEntry(scope, {
        kind: 'contractor_payout_due',
        jobId,
        occurredAt: new Date('2026-05-20T09:00:00Z'),
        postings: [
          debit('subcontract_labour', 5_000),
          debit('vat_control', 1_000),
          credit('cis_control', 1_000),
          credit('contractor_payable', 5_000, seeded.first.parties.contractor),
        ],
        by: TEST,
        idempotencyKey: `payout-due:${jobId}`,
      });
      await postEntry(scope, {
        kind: 'contractor_payout_paid',
        jobId,
        occurredAt: new Date('2026-05-22T09:00:00Z'),
        postings: [
          debit('contractor_payable', 5_000, seeded.first.parties.contractor),
          credit('provider_clearing', 5_000),
        ],
        by: TEST,
        idempotencyKey: `payout-paid:${jobId}`,
      });
    });
  });

  it('puts the deposit in the first quarter', async () => {
    const q1 = await first((scope) => vatReturnFor(scope, '2026-01-01'));
    expect(q1.scheme).toBe('standard');
    expect(q1.periodEnd).toBe('2026-03-31');
    expect(q1.boxes).toEqual({
      vatDueOnSalesPence: 600,
      vatReclaimedPence: 0,
      netVatPence: 600,
      salesPence: 3_000,
      purchasesPence: 0,
    });
  });

  it('puts the balance taken at 23:30 UTC on 31 March in the second quarter, less the refund, with the payout reclaim', async () => {
    const q2 = await first((scope) => vatReturnFor(scope, '2026-04-01'));
    expect(q2.boxes).toEqual({
      vatDueOnSalesPence: 1_200,
      vatReclaimedPence: 1_000,
      netVatPence: 200,
      salesPence: 6_000,
      purchasesPence: 5_000,
    });
    expect(q2.csv.split('\r\n')[0]).toBe('Period start,Period end,Scheme,Box,Pounds');
    expect(q2.csv).toContain('2026-04-01,2026-06-30,standard,Box 5 Net VAT to pay (negative is repaid),2.00');
  });

  it('exports sales, refund, payout, CIS deduction and VAT for the period, signed', async () => {
    const book = await first((scope) => bookkeepingExportFor(scope, '2026-03-01', '2026-05-31'));
    expect(
      book.rows.map(({ date, type, amountPence, vatPence }) => [date, type, amountPence, vatPence]),
    ).toEqual([
      ['2026-03-28', 'Sale', 3_600, 600],
      ['2026-04-01', 'Sale', 8_400, 1_400],
      ['2026-04-10', 'Refund', -1_200, -200],
      ['2026-05-20', 'CIS deduction', 1_000, 0],
      ['2026-05-20', 'VAT reclaimed', 0, 1_000],
      ['2026-05-22', 'Payout', -5_000, 0],
    ]);
    expect(book.csv.split('\r\n').slice(0, 3)).toEqual([
      'Date,Type,Reference,Amount,VAT',
      `2026-03-28,Sale,${jobId},36.00,6.00`,
      `2026-04-01,Sale,${jobId},84.00,14.00`,
    ]);
  });

  it('leaves out what falls outside the period', async () => {
    const book = await first((scope) => bookkeepingExportFor(scope, '2026-04-02', '2026-04-30'));
    expect(book.rows.map((r) => r.type)).toEqual(['Refund']);
  });

  it('refuses a period that ends before it starts', async () => {
    await expect(first((scope) => bookkeepingExportFor(scope, '2026-05-01', '2026-04-30'))).rejects.toThrow(
      RangeError,
    );
  });
});

describe('unregistered, then the Flat Rate Scheme, beside the first business', () => {
  it('owes nothing while the business is not registered, even with a payment in the quarter', async () => {
    await second(async (scope) => {
      await useVat(scope, 'not_registered');
      const made = await pricedInvoice(scope, seeded.second);
      await pay(scope, made.invoiceId, 5_000, new Date('2026-07-10T12:00:00Z'));
    });
    const q3 = await second((scope) => vatReturnFor(scope, '2026-07-01'));
    expect(q3.scheme).toBe('not_registered');
    expect(q3.boxes).toEqual({
      vatDueOnSalesPence: 0,
      vatReclaimedPence: 0,
      netVatPence: 0,
      salesPence: 0,
      purchasesPence: 0,
    });
  });

  it('owes the flat percentage of the whole payment, with all of it as turnover, and no reclaim', async () => {
    await second(async (scope) => {
      await useVat(scope, 'flat_rate');
      const made = await pricedInvoice(scope, seeded.second);
      await pay(scope, made.invoiceId, 12_000, new Date('2026-02-10T12:00:00Z'));
    });
    const q1 = await second((scope) => vatReturnFor(scope, '2026-01-01'));
    expect(q1.scheme).toBe('flat_rate');
    expect(q1.flatRateBps).toBe(950);
    expect(q1.boxes).toEqual({
      vatDueOnSalesPence: 1_140,
      vatReclaimedPence: 0,
      netVatPence: 1_140,
      salesPence: 12_000,
      purchasesPence: 0,
    });
  });

  it('keeps each business to its own ledger in the same quarter', async () => {
    const firstQ1 = await first((scope) => vatReturnFor(scope, '2026-01-01'));
    expect(firstQ1.boxes.vatDueOnSalesPence).toBe(600);
    const firstBook = await first((scope) => bookkeepingExportFor(scope, '2026-01-01', '2026-03-31'));
    const secondBook = await second((scope) => bookkeepingExportFor(scope, '2026-01-01', '2026-03-31'));
    expect(firstBook.rows.map((r) => r.amountPence)).toEqual([3_600]);
    expect(secondBook.rows.map((r) => [r.type, r.amountPence, r.vatPence])).toEqual([
      ['Sale', 12_000, 1_140],
    ]);
  });
});
