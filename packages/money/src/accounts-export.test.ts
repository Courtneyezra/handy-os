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
 *
 * April 2027: a £101 repair (VAT inside £16.83) paid 10 Apr 2027, and a VAT-registered handyman self-billed with the
 * construction reverse charge on £50 labour + £12 materials = £12.40 VAT, approved 12 Apr, paid 13 Apr,
 * reversed 15 Jul. The April quarter's box 1 = £16.83 + £12.40, box 4 = £12.40, box 5 = £16.83 payable, box 6 = £101 -
 * £16.83 = £84.17, box 7 = £62. The July quarter undoes the reverse charge: boxes 1 and 4 both -£12.40, box 7 -£62.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { partyActor } from '@handy-os/contracts';
import { bookkeepingExportFor, vatQuarterEnd, vatReturnFor } from './accounts-export';
import { credit, debit, postEntry } from './ledger';
import { issueInvoice } from './invoices';
import { setMoneySetting } from './settings';
import { reversePayout } from './payout-reversal';
import { approvePayout, markPayoutPaid } from './payouts';
import { refundCustomer } from './refund';
import { newJob, pay, signedOffJob, TEST, useVat } from './test-support';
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

/** Dated `vat.scheme` history, written straight to the record so a switch can sit at a chosen date. */
async function seedSchemeHistory(businessId: string, changes: [at: string, scheme: string][]) {
  await t.admin('SET session_replication_role = replica');
  const [setting] = await t.admin<{ id: string; version: number }>(
    `SELECT s.id, coalesce(max(v.version), 0)::int AS version FROM settings s
     LEFT JOIN setting_versions v ON v.business_id = s.business_id AND v.setting_id = s.id
     WHERE s.business_id = $1 AND s.key = 'vat.scheme' GROUP BY s.id`,
    [businessId],
  );
  for (const [i, [at, scheme]] of changes.entries())
    await t.admin(
      `INSERT INTO setting_versions (id, business_id, setting_id, key, version, value, changed_by, changed_at)
       VALUES ($1, $2, $3, 'vat.scheme', $4, $5::jsonb, 'system:test', $6)`,
      [randomUUID(), businessId, setting!.id, setting!.version + i + 1, JSON.stringify(scheme), at],
    );
  await t.admin('SET session_replication_role = origin');
}
const csvRows = (csv: string) => csv.trimEnd().split('\r\n');
const ben = () => partyActor(seeded.first.parties.operator);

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
    expect(q1.schemeBasis).toBe('recorded');
    expect(q1.periodEnd).toBe('2026-03-31');
    expect(q1.boxes).toEqual({
      vatDueOnSalesPence: 600,
      totalVatDuePence: 600,
      vatReclaimedPence: 0,
      netVatPence: 600,
      salesPence: 3_000,
      purchasesPence: 0,
    });
    expect(q1.settlement).toBe('payable');
  });

  it('puts the balance taken at 23:30 UTC on 31 March in the second quarter, less the refund, with the payout reclaim', async () => {
    const q2 = await first((scope) => vatReturnFor(scope, '2026-04-01'));
    expect(q2.boxes).toEqual({
      vatDueOnSalesPence: 1_200,
      totalVatDuePence: 1_200,
      vatReclaimedPence: 1_000,
      netVatPence: 200,
      salesPence: 6_000,
      purchasesPence: 5_000,
    });
    expect(csvRows(q2.csv)).toEqual([
      'Period start,Period end,Scheme,Box,Pounds',
      '2026-04-01,2026-06-30,standard,Box 1 VAT due on sales,12.00',
      '2026-04-01,2026-06-30,standard,Box 3 Total VAT due,12.00',
      '2026-04-01,2026-06-30,standard,Box 4 VAT reclaimed on purchases,10.00',
      '2026-04-01,2026-06-30,standard,Box 5 Net VAT to pay to HMRC,2.00',
      '2026-04-01,2026-06-30,standard,Box 6 Total value of sales,60.00',
      '2026-04-01,2026-06-30,standard,Box 7 Total value of purchases,50.00',
      '2026-04-01,2026-06-30,standard,Box 2 not supplied,',
      '2026-04-01,2026-06-30,standard,Box 8 not supplied,',
      '2026-04-01,2026-06-30,standard,Box 9 not supplied,',
    ]);
  });

  it('exports sales, refund, payout and the booked CIS deduction as separate cash and non-cash columns', async () => {
    const book = await first((scope) => bookkeepingExportFor(scope, '2026-03-01', '2026-05-31'));
    expect(book.csv.replaceAll(jobId, 'JOB')).toBe(
      [
        'Date,Type,Reference,Cash,"Booked, no cash moved",CIS withheld,VAT charged,VAT owed to HMRC,VAT reclaimed,Reverse charge VAT',
        '2026-03-28,Sale,JOB,36.00,0.00,0.00,6.00,6.00,0.00,0.00',
        '2026-04-01,Sale,JOB,84.00,0.00,0.00,14.00,14.00,0.00,0.00',
        '2026-04-10,Refund,JOB,-12.00,0.00,0.00,-2.00,-2.00,0.00,0.00',
        '2026-05-20,CIS deduction booked,JOB,0.00,10.00,0.00,0.00,0.00,0.00,0.00',
        '2026-05-20,Payout VAT,JOB,0.00,0.00,0.00,10.00,0.00,10.00,0.00',
        '2026-05-22,Payout,JOB,-50.00,0.00,0.00,0.00,0.00,0.00,0.00',
        '',
      ].join('\r\n'),
    );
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

describe('the construction reverse charge, and its reversal in a later quarter', () => {
  beforeAll(async () => {
    await first(async (scope) => {
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
      const { jobId } = await signedOffJob(scope, seeded.first, {
        contractorPartyId: seeded.first.parties.vatContractor,
        paidAt: new Date('2027-04-10T12:00:00Z'),
      });
      const payout = await approvePayout(scope, {
        jobId,
        contractorPartyId: seeded.first.parties.vatContractor,
        labourPence: 5_000,
        materialsPence: 1_200,
        signedOffAt: new Date('2027-04-12T10:00:00Z'),
        by: TEST,
      });
      await markPayoutPaid(scope, {
        payoutId: payout.payoutId,
        paidAt: new Date('2027-04-13T10:00:00Z'),
        provider: 'manual_bank_transfer',
        providerReference: `Handy payout ${payout.payoutId.slice(0, 8)}`,
        by: TEST,
      });
      await reversePayout(scope, {
        payoutId: payout.payoutId,
        reason: 'paid_in_error',
        by: ben(),
        at: new Date('2027-07-15T10:00:00Z'),
      });
    });
  });

  it('puts the reverse-charge VAT in boxes 1 and 4, and its purchase in box 7', async () => {
    const q4 = await first((scope) => vatReturnFor(scope, '2027-04-01'));
    expect(q4.boxes).toEqual({
      vatDueOnSalesPence: 2_923,
      totalVatDuePence: 2_923,
      vatReclaimedPence: 1_240,
      netVatPence: 1_683,
      salesPence: 8_417,
      purchasesPence: 6_200,
    });
    expect(q4.settlement).toBe('payable');
  });

  it('takes it back out in the quarter the payout is reversed, leaving nothing to pay', async () => {
    const q1 = await first((scope) => vatReturnFor(scope, '2027-07-01'));
    expect(q1.boxes).toEqual({
      vatDueOnSalesPence: -1_240,
      totalVatDuePence: -1_240,
      vatReclaimedPence: -1_240,
      netVatPence: 0,
      salesPence: 0,
      purchasesPence: -6_200,
    });
    expect(q1.settlement).toBe('nil');
    // A quarter holding only a purchase's reversal still names the scheme that purchase proves.
    expect(q1.scheme).not.toBe('unknown');
  });

  it('names the reverse-charge VAT on the payout row, with the cash of payout and reversal', async () => {
    const book = await first((scope) => bookkeepingExportFor(scope, '2027-04-11', '2027-07-31'));
    expect(
      book.rows.map((r) => [
        r.date,
        r.type,
        r.cashPence,
        r.bookedPence,
        r.cisWithheldPence,
        r.vatChargedPence,
        r.reverseChargeVatPence,
      ]),
    ).toEqual([
      ['2027-04-12', 'Payout VAT', 0, 0, 0, 0, 1_240],
      ['2027-04-13', 'Payout', -6_200, 0, 0, 0, 0],
      ['2027-07-15', 'Payout', 6_200, 0, 0, 0, 0],
      ['2027-07-15', 'Payout VAT', 0, 0, 0, 0, -1_240],
    ]);
  });
});

describe('money paid for nothing, and a fee', () => {
  it('exports an expired checkout’s receipt and its refund as their own rows, never as a sale', async () => {
    const jobId = await first(async (scope) => {
      const id = await newJob(scope, seeded.first);
      await postEntry(scope, {
        kind: 'unallocated_receipt',
        jobId: id,
        occurredAt: new Date('2025-11-03T10:00:00Z'),
        postings: [debit('provider_clearing', 4_100), credit('unallocated_receipts', 4_100)],
        by: TEST,
        idempotencyKey: `unallocated:${id}`,
      });
      await refundCustomer(scope, {
        jobId: id,
        amountPence: 4_100,
        by: TEST,
        at: new Date('2025-11-20T10:00:00Z'),
        idempotencyKey: `unallocated-refund:${id}`,
      });
      await postEntry(scope, {
        kind: 'provider_fee',
        occurredAt: new Date('2025-11-25T10:00:00Z'),
        postings: [debit('payment_fees', 29), credit('provider_clearing', 29)],
        by: TEST,
        idempotencyKey: `fee:${id}`,
      });
      return id;
    });
    const book = await first((scope) => bookkeepingExportFor(scope, '2025-10-01', '2025-12-31'));
    expect(book.rows.map((r) => [r.date, r.type, r.cashPence, r.vatLiabilityPence])).toEqual([
      ['2025-11-03', 'Unallocated receipt', 4_100, 0],
      ['2025-11-20', 'Unallocated refund', -4_100, 0],
      ['2025-11-25', 'Fee', -29, 0],
    ]);
    expect(book.rows[0]!.reference).toBe(jobId);
    const q4 = await first((scope) => vatReturnFor(scope, '2025-10-01'));
    expect(q4.boxes.salesPence).toBe(0);
    expect(q4.boxes.vatDueOnSalesPence).toBe(0);
    // The refund has no payment of its job before it to say which scheme it was under.
    expect(q4.schemeBasis).toBe('current_fallback');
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
      totalVatDuePence: 0,
      vatReclaimedPence: 0,
      netVatPence: 0,
      salesPence: 0,
      purchasesPence: 0,
    });
    expect(q3.settlement).toBe('nil');
  });

  it('owes the flat percentage of the whole payment, with all of it as turnover', async () => {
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
      totalVatDuePence: 1_140,
      vatReclaimedPence: 0,
      netVatPence: 1_140,
      salesPence: 12_000,
      purchasesPence: 0,
    });
  });

  it('reads an earlier quarter under the scheme its payments were taken under, after the business changes', async () => {
    const q3 = await second((scope) => vatReturnFor(scope, '2026-07-01'));
    expect([q3.scheme, q3.schemeBasis, q3.boxes.salesPence, q3.boxes.vatDueOnSalesPence]).toEqual([
      'not_registered',
      'recorded',
      0,
      0,
    ]);
    await first((scope) => useVat(scope, 'not_registered'));
    const firstQ1 = await first((scope) => vatReturnFor(scope, '2026-01-01'));
    expect([firstQ1.scheme, firstQ1.boxes.vatDueOnSalesPence, firstQ1.boxes.salesPence]).toEqual([
      'standard',
      600,
      3_000,
    ]);
  });

  it('keeps each business to its own ledger in the same quarter', async () => {
    const firstBook = await first((scope) => bookkeepingExportFor(scope, '2026-01-01', '2026-03-31'));
    const secondBook = await second((scope) => bookkeepingExportFor(scope, '2026-01-01', '2026-03-31'));
    expect(firstBook.rows.map((r) => r.cashPence)).toEqual([3_600]);
    expect(secondBook.rows.map((r) => [r.type, r.cashPence, r.vatChargedPence, r.vatLiabilityPence])).toEqual(
      [['Sale', 12_000, 2_000, 1_140]],
    );
  });
});

describe('the Flat Rate Scheme with an ordinary payout, a reverse-charge payout and its reversal', () => {
  // Hand-worked, April 2028 (second business at 9.5%): £120 paid 5 Apr owes £11.40 and all £120 is turnover.
  // An ordinary £50 handyman's payout is no Box 7 purchase on this scheme. The VAT-registered handyman's
  // £50 + £12 reverse-charge job adds £12.40 to boxes 1 and 4 and £62 to Box 7, and its reversal in July takes all three back.
  beforeAll(async () => {
    await second(async (scope) => {
      await useVat(scope, 'flat_rate');
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00001', TEST);
      const ordinary = await signedOffJob(scope, seeded.second, {
        paidAt: new Date('2028-04-05T12:00:00Z'),
      });
      const plain = await approvePayout(scope, {
        jobId: ordinary.jobId,
        contractorPartyId: seeded.second.parties.contractor,
        labourPence: 5_000,
        materialsPence: 0,
        signedOffAt: new Date('2028-04-28T10:00:00Z'),
        by: TEST,
      });
      await markPayoutPaid(scope, {
        payoutId: plain.payoutId,
        paidAt: new Date('2028-05-03T10:00:00Z'),
        provider: 'manual_bank_transfer',
        providerReference: `Handy payout ${plain.payoutId.slice(0, 8)}`,
        by: TEST,
      });
      const { jobId } = await signedOffJob(scope, seeded.second, {
        contractorPartyId: seeded.second.parties.vatContractor,
        paidAt: new Date('2028-04-07T12:00:00Z'),
      });
      const payout = await approvePayout(scope, {
        jobId,
        contractorPartyId: seeded.second.parties.vatContractor,
        labourPence: 5_000,
        materialsPence: 1_200,
        signedOffAt: new Date('2028-04-12T10:00:00Z'),
        by: TEST,
      });
      await markPayoutPaid(scope, {
        payoutId: payout.payoutId,
        paidAt: new Date('2028-04-13T10:00:00Z'),
        provider: 'manual_bank_transfer',
        providerReference: `Handy payout ${payout.payoutId.slice(0, 8)}`,
        by: TEST,
      });
      await reversePayout(scope, {
        payoutId: payout.payoutId,
        reason: 'paid_in_error',
        by: partyActor(seeded.second.parties.operator),
        at: new Date('2028-07-15T10:00:00Z'),
      });
    });
  });

  it('counts only the reverse-charge purchase in box 7', async () => {
    const q2 = await second((scope) => vatReturnFor(scope, '2028-04-01'));
    expect(q2.scheme).toBe('flat_rate');
    expect(q2.boxes.purchasesPence).toBe(6_200);
    expect(q2.boxes.vatReclaimedPence).toBe(1_240);
  });

  // CIS is booked when the payout is approved (28 April) but withheld, as the monthly return counts it,
  // when it is paid (3 May): £50 labour at 20% is £10, in the May row and not the April one.
  it('shows CIS withheld in the month the payout is paid, apart from when it was booked', async () => {
    const book = await second((scope) => bookkeepingExportFor(scope, '2028-04-28', '2028-05-03'));
    expect(
      book.rows
        .filter((r) => r.type === 'CIS deduction booked' || r.type === 'Payout')
        .map((r) => [r.date, r.type, r.bookedPence, r.cisWithheldPence, r.cashPence]),
    ).toEqual([
      ['2028-04-28', 'CIS deduction booked', 1_000, 0, 0],
      ['2028-05-03', 'Payout', 0, 1_000, -4_000],
    ]);
    // The serialized file carries it too: the CIS withheld column is the sixth.
    const payoutLine = book.csv.split('\r\n').find((line) => line.includes(',Payout,'))!;
    expect(payoutLine.split(',')[5]).toBe('10.00');
  });

  it('takes the purchase and its reverse charge back out in the quarter of the reversal', async () => {
    const q3 = await second((scope) => vatReturnFor(scope, '2028-07-01'));
    expect([q3.boxes.purchasesPence, q3.boxes.vatDueOnSalesPence, q3.boxes.vatReclaimedPence]).toEqual([
      -6_200, -1_240, -1_240,
    ]);
  });

  // A plan fee has no payment row: it is read under the scheme the dated history shows at its tax point
  // (flat rate here), so its £120 is turnover in box 6 and its £11.40 flat-rate VAT is box 1.
  it('reads a receipt no payment explains under the scheme in force at its date', async () => {
    await second(async (scope) => {
      await postEntry(scope, {
        kind: 'customer_payment',
        occurredAt: new Date('2028-10-05T10:00:00Z'),
        taxPoint: '2028-10-05',
        postings: [debit('provider_clearing', 12_000), credit('sales', 10_860), credit('vat_control', 1_140)],
        by: TEST,
        idempotencyKey: 'plan-fee-2028-10',
      });
    });
    const q4 = await second((scope) => vatReturnFor(scope, '2028-10-01'));
    expect([q4.scheme, q4.schemeBasis, q4.boxes.salesPence, q4.boxes.vatDueOnSalesPence]).toEqual([
      'flat_rate',
      'recorded',
      12_000,
      1_140,
    ]);
    const book = await second((scope) => bookkeepingExportFor(scope, '2028-10-01', '2028-10-31'));
    // Flat rate posts the percentage owed, not the invoice's VAT, so what was charged is unknown.
    expect(book.rows.map((r) => [r.type, r.cashPence, r.vatChargedPence, r.vatLiabilityPence])).toEqual([
      ['Sale', 12_000, null, 1_140],
    ]);
  });

  // Notice 700/12: a Flat Rate purchase counts in Box 7 only when reverse-charged, judged at the purchase.
  // The ordinary £50 payout of April 2028 was approved while flat rate, so July's quarter, now standard
  // for the reversal's own date, still must not count it; an ordinary payout is never reversed here, so the
  // purchase scheme itself is read straight from the April entries.
  it('judges a purchase by the scheme at the purchase, not by the quarter', async () => {
    const q2 = await second((scope) => vatReturnFor(scope, '2028-04-01'));
    expect(q2.boxes.purchasesPence).toBe(6_200);
  });

  // The customer paid under standard accounting; the ordinary £50 payout is approved on Flat Rate (1 Jan to 31 May
  // 2031) and reversed after the switch to standard accounting. Notice 700/12 keeps both legs out of Box 7,
  // because both follow the scheme at the purchase, not the customer's payment and not the reversal's date.
  it('judges an ordinary payout and its later reversal by the scheme when it was approved', async () => {
    await seedSchemeHistory(seeded.second.businessId, [
      ['2031-01-01T00:00:00Z', 'flat_rate'],
      ['2031-06-01T00:00:00Z', 'standard'],
    ]);
    await second(async (scope) => {
      await useVat(scope, 'standard');
      const { jobId } = await signedOffJob(scope, seeded.second, {
        paidAt: new Date('2031-02-05T12:00:00Z'),
      });
      const payout = await approvePayout(scope, {
        jobId,
        contractorPartyId: seeded.second.parties.contractor,
        labourPence: 5_000,
        materialsPence: 0,
        signedOffAt: new Date('2031-03-20T10:00:00Z'),
        by: TEST,
      });
      await markPayoutPaid(scope, {
        payoutId: payout.payoutId,
        paidAt: new Date('2031-03-25T10:00:00Z'),
        provider: 'manual_bank_transfer',
        providerReference: `Handy payout ${payout.payoutId.slice(0, 8)}`,
        by: TEST,
      });
      await reversePayout(scope, {
        payoutId: payout.payoutId,
        reason: 'paid_in_error',
        by: partyActor(seeded.second.parties.operator),
        at: new Date('2031-08-15T10:00:00Z'),
      });
      await useVat(scope, 'flat_rate');
    });
    const q1 = await second((scope) => vatReturnFor(scope, '2031-01-01'));
    const q3 = await second((scope) => vatReturnFor(scope, '2031-07-01'));
    expect([q1.boxes.purchasesPence, q3.boxes.purchasesPence]).toEqual([0, 0]);
  });

  // A £120 plan receipt is taken on Flat Rate (10 March 2032) and given back after the switch to standard
  // accounting (10 August 2032). The refund follows its receipt: -£120 turnover and -£11.40 VAT, with the VAT
  // charged left blank as unknown for both rows.
  it('takes a plan refund under the scheme of the receipt it gives back', async () => {
    await seedSchemeHistory(seeded.second.businessId, [
      ['2032-01-01T00:00:00Z', 'flat_rate'],
      ['2032-06-01T00:00:00Z', 'standard'],
    ]);
    const receiptAt = new Date('2032-03-10T10:00:00Z');
    const refundAt = new Date('2032-08-10T10:00:00Z');
    const ids = await second(async (scope) => {
      const receipt = await postEntry(scope, {
        kind: 'plan_fee',
        occurredAt: receiptAt,
        taxPoint: '2032-03-10',
        postings: [debit('provider_clearing', 12_000), credit('vat_control', 1_140), credit('sales', 10_860)],
        by: TEST,
        idempotencyKey: 'plan-receipt-switch',
      });
      const refund = await postEntry(scope, {
        kind: 'plan_fee_refund',
        occurredAt: refundAt,
        taxPoint: '2032-08-10',
        postings: [credit('provider_clearing', 12_000), debit('vat_control', 1_140), debit('sales', 10_860)],
        by: TEST,
        idempotencyKey: 'plan-refund-switch',
      });
      return { receipt: receipt.entryId, refund: refund.entryId };
    });
    const plan = randomUUID();
    await t.admin('SET session_replication_role = replica');
    await t.admin(
      `INSERT INTO landlord_plans (id, business_id, landlord_id, status, agreement_version, agreed_at, agreed_by, spending_limit_pence, emergency_limit_pence)
       VALUES ($1, $2, $3, 'joining', 1, now(), 'system:test', 0, 0)`,
      [plan, seeded.second.businessId, randomUUID()],
    );
    await t.admin(
      `INSERT INTO landlord_charges (id, business_id, plan_id, period_number, period_start, pence, homes, home_pence, status, provider, provider_reference, paid_at, ledger_entry_id, refund_reference, refunded_at, refund_entry_id)
       VALUES ($1, $2, $3, 0, '2032-03-10', 12000, '{}', '{}', 'refunded', 'fake', 'plan-ref-1', $4, $5, 'refund-1', $6, $7)`,
      [randomUUID(), seeded.second.businessId, plan, receiptAt, ids.receipt, refundAt, ids.refund],
    );
    await t.admin('SET session_replication_role = origin');
    const received = await second((scope) => vatReturnFor(scope, '2032-01-01'));
    const given = await second((scope) => vatReturnFor(scope, '2032-07-01'));
    expect([received.boxes.salesPence, received.boxes.vatDueOnSalesPence]).toEqual([12_000, 1_140]);
    expect([given.boxes.salesPence, given.boxes.vatDueOnSalesPence]).toEqual([-12_000, -1_140]);
    const book = await second((scope) => bookkeepingExportFor(scope, '2032-03-10', '2032-08-10'));
    expect(book.rows.map((r) => [r.date, r.type, r.cashPence, r.vatChargedPence])).toEqual([
      ['2032-03-10', 'Sale', 12_000, null],
      ['2032-08-10', 'Refund', -12_000, null],
    ]);
  });

  // The reversal quarter has no payment, so the reclaim it takes back is read as registered by the payout
  // itself: deregistering afterwards must not drop it.
  it('still takes the reversed reclaim back out after the business deregisters', async () => {
    await second((scope) => useVat(scope, 'not_registered'));
    const q3 = await second((scope) => vatReturnFor(scope, '2028-07-01'));
    expect([q3.boxes.vatDueOnSalesPence, q3.boxes.vatReclaimedPence, q3.boxes.purchasesPence]).toEqual([
      -1_240, -1_240, -6_200,
    ]);
  });
});

// Intent: the downloaded return says when a scheme could not be proved. 2024 predates every scheme history in this
// file, which is what leaves the plan fee undated by any record.
describe('the warning for a scheme no record proves', () => {
  const warns = (csv: string) => csvRows(csv).some((row) => row.includes('Warning:'));
  beforeAll(async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const sold = await pricedInvoice(scope, seeded.first);
      await pay(scope, sold.invoiceId, 12_000, new Date('2024-01-12T12:00:00Z'));
      const mixed = await pricedInvoice(scope, seeded.first);
      await pay(scope, mixed.invoiceId, 12_000, new Date('2024-04-12T12:00:00Z'));
      await postEntry(scope, {
        kind: 'plan_fee',
        occurredAt: new Date('2024-05-03T10:00:00Z'),
        taxPoint: '2024-05-03',
        postings: [debit('provider_clearing', 6_000), credit('vat_control', 1_000), credit('sales', 5_000)],
        by: TEST,
        idempotencyKey: 'warning-plan-fee-without-receipt',
      });
      await postEntry(scope, {
        kind: 'plan_fee',
        occurredAt: new Date('2024-11-03T10:00:00Z'),
        taxPoint: '2024-11-03',
        postings: [debit('provider_clearing', 6_000), credit('vat_control', 1_000), credit('sales', 5_000)],
        by: TEST,
        idempotencyKey: 'warning-plan-fee-only-sale',
      });
      const bought = await signedOffJob(scope, seeded.first, {
        paidAt: new Date('2024-05-10T12:00:00Z'),
      });
      await approvePayout(scope, {
        jobId: bought.jobId,
        contractorPartyId: seeded.first.parties.contractor,
        labourPence: 5_000,
        materialsPence: 0,
        signedOffAt: new Date('2024-05-20T10:00:00Z'),
        by: TEST,
      });
    });
  });

  it('carries no warning when every entry is proved by its own payment', async () => {
    const q = await first((scope) => vatReturnFor(scope, '2024-01-01'));
    expect([q.schemeBasis, q.boxes.salesPence, warns(q.csv)]).toEqual(['recorded', 10_000, false]);
  });

  it('warns when a quarter holds a proved sale and one entry no record explains', async () => {
    const q = await first((scope) => vatReturnFor(scope, '2024-04-01'));
    expect([q.schemeBasis, warns(q.csv)]).toEqual(['current_fallback', true]);
  });

  it('withholds sales and purchases the records cannot establish, and leaves them blank in the CSV', async () => {
    const q = await first((scope) => vatReturnFor(scope, '2024-04-01'));
    expect(q.unprovenBoxes.map((u) => u.box)).toEqual(['Box 6', 'Box 7']);
    const row = (label: string) => csvRows(q.csv).find((r) => r.includes(label));
    expect([row('Box 6 Total value of sales'), row('Box 7 Total value of purchases')]).toEqual([
      '2024-04-01,2024-06-30,standard,Box 6 Total value of sales,',
      '2024-04-01,2024-06-30,standard,Box 7 Total value of purchases,',
    ]);
    expect(row('Box 6 unavailable')).toBeDefined();
  });

  it('states no scheme for a quarter whose only sale no record explains, and keeps its posted VAT', async () => {
    const q = await first((scope) => vatReturnFor(scope, '2024-10-01'));
    expect([q.schemes, q.flatRateBps]).toEqual([[], null]);
    expect([q.scheme, q.schemeBasis, q.boxes.vatDueOnSalesPence, q.boxes.salesPence]).toEqual([
      'unknown',
      'current_fallback',
      1_000,
      null,
    ]);
  });

  // Intent: a job paid under two schemes is refunded from pooled VAT, so no single scheme gives Box 6.
  it('withholds Box 6 for a refund of a job paid under two schemes, and blanks its charged VAT', async () => {
    const jobId = await first(async (scope) => {
      await useVat(scope, 'flat_rate');
      const made = await pricedInvoice(scope, seeded.first);
      await pay(scope, made.invoiceId, 6_000, new Date('2035-02-10T12:00:00Z'));
      await useVat(scope, 'standard');
      await pay(scope, made.invoiceId, 6_000, new Date('2035-03-10T12:00:00Z'));
      await refundCustomer(scope, {
        jobId: made.jobId,
        amountPence: 12_000,
        by: TEST,
        at: new Date('2035-05-10T12:00:00Z'),
        idempotencyKey: `mixed-refund:${made.jobId}`,
      });
      return made.jobId;
    });
    const q = await first((scope) => vatReturnFor(scope, '2035-04-01'));
    const book = await first((scope) => bookkeepingExportFor(scope, '2035-05-10', '2035-05-10'));
    const refund = book.rows.find((r) => r.reference === jobId)!;
    expect([q.boxes.salesPence, q.unprovenBoxes.map((u) => u.box)]).toEqual([null, ['Box 6']]);
    expect([refund.type, refund.cashPence, refund.vatChargedPence]).toEqual(['Refund', -12_000, null]);
    // £60 under Flat Rate at 9.5% (£5.70) plus £60 under standard (£10.00): the refund reverses the pooled £15.70.
    expect([refund.vatLiabilityPence, q.boxes.vatDueOnSalesPence]).toEqual([-1_570, -1_570]);
    const line = csvRows(book.csv)
      .find((l) => l.split(',')[2] === jobId)!
      .split(',');
    expect([line[1], line[3], line[6], line[7]]).toEqual(['Refund', '-120.00', '', '-15.70']);
  });

  // Intent: a plan receipt is taxed under the scheme at settlement, which can differ from its provider date.
  it('withholds Box 6 for a plan receipt settled after the scheme changed, and blanks its charged VAT', async () => {
    await second((scope) => useVat(scope, 'standard'));
    await seedSchemeHistory(seeded.second.businessId, [
      ['2037-01-01T00:00:00Z', 'flat_rate'],
      ['2037-06-01T00:00:00Z', 'standard'],
    ]);
    const entryId = await second(
      async (scope) =>
        (
          await postEntry(scope, {
            kind: 'plan_fee',
            occurredAt: new Date('2037-03-10T10:00:00Z'),
            taxPoint: '2037-03-10',
            // What the plan writer posts when it settles under standard accounting: £20 on £120.
            postings: [
              debit('provider_clearing', 12_000),
              credit('vat_control', 2_000),
              credit('sales', 10_000),
            ],
            by: TEST,
            idempotencyKey: 'plan-receipt-settled-after-switch',
          })
        ).entryId,
    );
    await t.admin('SET session_replication_role = replica');
    await t.admin('UPDATE ledger_entries SET created_at = $1 WHERE id = $2', [
      '2037-07-10T10:00:00Z',
      entryId,
    ]);
    await t.admin('SET session_replication_role = origin');
    const q = await second((scope) => vatReturnFor(scope, '2037-01-01'));
    const book = await second((scope) => bookkeepingExportFor(scope, '2037-03-10', '2037-03-10'));
    expect([q.boxes.salesPence, q.boxes.vatDueOnSalesPence]).toEqual([null, 2_000]);
    const line = csvRows(book.csv)[1]!.split(',');
    expect([line[0], line[1], line[3], line[6], line[7]]).toEqual([
      '2037-03-10',
      'Sale',
      '120.00',
      '',
      '20.00',
    ]);
  });

  it('carries no warning for a quarter with no entries', async () => {
    const q = await first((scope) => vatReturnFor(scope, '2019-01-01'));
    expect([q.schemeBasis, warns(q.csv)]).toEqual(['recorded', false]);
  });

  it('withholds nothing in a quarter every record proves', async () => {
    const q = await first((scope) => vatReturnFor(scope, '2024-01-01'));
    expect(q.unprovenBoxes).toEqual([]);
  });
});
