import type { CisStatus, DocumentIssuer, DocumentSubcontractor } from '@handy-os/contracts';
import { addDays, taxMonthOf, taxYearOf, withinSpan, type DateSpan, type TaxYear } from './dates';
import { MissingDocumentFactError } from './errors';

/**
 * The handyman's paperwork, as data. The business produces every document he needs, so he raises no
 * invoice and keeps no ledger of his own for this work. Each builder here is pure: payouts and names
 * in, a document out. render.ts turns a document into the words he reads.
 *
 * Every document is built from the payout rows, whose tax facts, VAT rate and the names, addresses
 * and references of both sides were fixed on the day each was approved, so a statement produced
 * again later says what it said the first time.
 */

export type Issuer = DocumentIssuer;
export type Subcontractor = DocumentSubcontractor;

/** One payout, as the documents need it. */
export interface PayoutRecord {
  payoutId: string;
  /** What was paid for: a job, or a home visit, whose payout has `homeVisitId` and a null `jobId`. */
  jobId: string | null;
  homeVisitId?: string;
  statementNumber: number;
  labourPence: number;
  materialsPence: number;
  cisInScope: boolean;
  cisStatus: CisStatus;
  cisDeductionBps: number;
  cisDeductionPence: number;
  selfBilled: boolean;
  vatPence: number;
  reverseCharge: boolean;
  reverseChargeVatPence: number;
  netPence: number;
  vatRateBps: number;
  /** The business and the handyman as they stood on the day it was approved. */
  issuer: Issuer;
  subcontractor: Subcontractor;
  /** The UK date the job was signed off. */
  signedOffOn: string;
  /** The UK date he was paid; null while the payout is still due. */
  paidOn: string | null;
}

// ---------------------------------------------------------------- the per-job statement

/** The words a self-billed invoice must carry (VAT Notice 700/62). The tax adviser reviews these. */
export const SELF_BILLED_MARK = 'Self-billed invoice';
export const SELF_BILLED_OUTPUT_TAX = 'The VAT shown is your output tax due to HMRC.';
export const REVERSE_CHARGE_WORDING = 'Reverse charge: customer to pay the VAT to HMRC.';
const notAVatInvoice = (work: 'job' | 'visit') =>
  `This statement is not a VAT invoice. As you are VAT registered, raise your own VAT invoice to us for this ${work}.`;
export const NOT_A_VAT_INVOICE = notAVatInvoice('job');

export interface JobStatement {
  /** A statement of payment, or its self-billed VAT invoice variant for a VAT-registered handyman. */
  document: 'job_statement' | 'self_billed_invoice';
  number: number;
  issuer: Issuer;
  subcontractor: Subcontractor;
  jobId: string | null;
  homeVisitId?: string;
  /** The date of the statement, and the tax point of a self-billed invoice: the day of sign-off. */
  date: string;
  labourPence: number;
  materialsPence: number;
  /** Labour and materials, before VAT and before any deduction. */
  grossPence: number;
  vatRateBps: number;
  vatPence: number;
  reverseCharge: boolean;
  reverseChargeVatPence: number;
  cisInScope: boolean;
  cisDeductionBps: number;
  cisDeductionPence: number;
  /** What he is paid. */
  netPence: number;
  /** The statements the document must carry, in order. */
  wording: string[];
}

const SELF_BILLED_INVOICE = 'self-billed invoice';
const CIS_STATEMENT = 'payment and deduction statement';
const HIGHER_RATE: CisStatus = 'unverified';
const VERIFICATION_NUMBER = 'the verification number the higher rate was taken under';

function requireSelfBillingFacts(issuer: Issuer, subcontractor: Subcontractor): void {
  if (!subcontractor.vatNumber) throw new MissingDocumentFactError(SELF_BILLED_INVOICE, 'his VAT number');
  if (!issuer.vatNumber) throw new MissingDocumentFactError(SELF_BILLED_INVOICE, "the business's VAT number");
}

function requireCisStatementFacts(issuer: Issuer, subcontractor: Subcontractor): string {
  if (!issuer.cisEmployerReference)
    throw new MissingDocumentFactError(
      CIS_STATEMENT,
      "the business's employer reference (setting cis.employer_reference)",
    );
  if (!subcontractor.utr) throw new MissingDocumentFactError(CIS_STATEMENT, 'his Unique Taxpayer Reference');
  return issuer.cisEmployerReference;
}

/**
 * Refuses a payout whose documents could never be issued, before its facts are fixed on it: on a job
 * within the scheme, the business's employer reference, his taxpayer reference and, at the higher
 * rate, his verification number; on a self-billed invoice, both VAT numbers.
 */
export function requireDocumentFacts(
  payout: Pick<PayoutRecord, 'cisInScope' | 'cisStatus' | 'selfBilled' | 'issuer' | 'subcontractor'>,
): void {
  if (payout.selfBilled) requireSelfBillingFacts(payout.issuer, payout.subcontractor);
  if (!payout.cisInScope) return;
  requireCisStatementFacts(payout.issuer, payout.subcontractor);
  if (payout.cisStatus === HIGHER_RATE && !payout.subcontractor.cisVerificationReference)
    throw new MissingDocumentFactError(CIS_STATEMENT, VERIFICATION_NUMBER);
}

/**
 * The statement for one job or home visit, issued at sign-off: his labour, any materials he paid for, what was
 * withheld under the scheme and what he is paid. For a VAT-registered handyman it is the self-billed
 * invoice, with the wording that makes it one.
 */
export function jobStatement(payout: PayoutRecord): JobStatement {
  const { issuer, subcontractor } = payout;
  const wording: string[] = [];
  if (payout.selfBilled) {
    requireSelfBillingFacts(issuer, subcontractor);
    wording.push(SELF_BILLED_MARK);
    wording.push(payout.reverseCharge ? REVERSE_CHARGE_WORDING : SELF_BILLED_OUTPUT_TAX);
  } else if (payout.vatPence > 0) {
    wording.push(notAVatInvoice(payout.homeVisitId ? 'visit' : 'job'));
  }
  return {
    document: payout.selfBilled ? 'self_billed_invoice' : 'job_statement',
    number: payout.statementNumber,
    issuer,
    subcontractor,
    jobId: payout.jobId,
    ...(payout.homeVisitId ? { homeVisitId: payout.homeVisitId } : {}),
    date: payout.signedOffOn,
    labourPence: payout.labourPence,
    materialsPence: payout.materialsPence,
    grossPence: payout.labourPence + payout.materialsPence,
    vatRateBps: payout.vatRateBps,
    vatPence: payout.vatPence,
    reverseCharge: payout.reverseCharge,
    reverseChargeVatPence: payout.reverseChargeVatPence,
    cisInScope: payout.cisInScope,
    cisDeductionBps: payout.cisDeductionBps,
    cisDeductionPence: payout.cisDeductionPence,
    netPence: payout.netPence,
    wording,
  };
}

// ---------------------------------------------------------------- the monthly scheme statement

export interface CisStatementPayment {
  payoutId: string;
  /** Null on a visit's payment, which names the visit instead. A job's payment has no `homeVisitId`. */
  jobId: string | null;
  homeVisitId?: string;
  statementNumber: number;
  paidOn: string;
  grossPence: number;
  materialsPence: number;
  deductedPence: number;
}

/**
 * The Construction Industry Scheme payment and deduction statement for one tax month (the 6th to the
 * 5th), which a contractor must give each subcontractor it paid under deduction by the 19th. It shows
 * what CIS 340 para 3.15 requires: the contractor's name and employer reference, the tax month, the
 * subcontractor's name and taxpayer reference, the gross amount, the cost of materials, the amount
 * deducted, and the verification number where the higher rate was used.
 */
export interface MonthlyCisStatement {
  document: 'cis_payment_deduction_statement';
  issuer: Issuer & { cisEmployerReference: string };
  subcontractor: Subcontractor;
  taxMonth: DateSpan;
  /** Everything paid for jobs within the scheme in the month, before VAT. */
  grossPence: number;
  /** The cost of materials inside that: never liable to deduction. */
  materialsPence: number;
  /** The labour: the amount the deduction was worked on. */
  liableToDeductionPence: number;
  deductedPence: number;
  /** The gross less the deduction. */
  payablePence: number;
  /** The rates deductions were made at in the month. */
  deductionRatesBps: number[];
  /** Shown only where a deduction was made at the higher rate, as the guide requires. */
  verificationReference: string | null;
  payments: CisStatementPayment[];
}

/**
 * One paid payout as the monthly statement lists it. A held statement is compared with these field
 * for field to decide whether to issue it again, so both are built here. A job's payment has no
 * `homeVisitId` key: one issued without it would otherwise be issued again with nothing changed.
 */
export const cisStatementPayment = (p: PayoutRecord): CisStatementPayment => ({
  payoutId: p.payoutId,
  jobId: p.jobId,
  ...(p.homeVisitId ? { homeVisitId: p.homeVisitId } : {}),
  statementNumber: p.statementNumber,
  paidOn: p.paidOn!,
  grossPence: p.labourPence + p.materialsPence,
  materialsPence: p.materialsPence,
  deductedPence: p.cisDeductionPence,
});

/**
 * Who a statement over several payouts names: both sides as they stood at the last payment on it, or,
 * for a statement that covers no payment, as they stand now.
 */
const namedOn = (paid: readonly PayoutRecord[], issuer: Issuer, subcontractor: Subcontractor) =>
  paid.at(-1) ?? { issuer, subcontractor };

/**
 * The statement for the tax month that `dateInMonth` falls in. Only what was paid in that month for
 * jobs within the scheme is on it: a job outside the scheme is not a scheme payment at all.
 * `issuer` and `subcontractor` are both sides as they stand now, named only on a month with no payment.
 */
export function monthlyCisStatement(
  issuer: Issuer,
  subcontractor: Subcontractor,
  payouts: readonly PayoutRecord[],
  dateInMonth: string,
): MonthlyCisStatement {
  const taxMonth = taxMonthOf(dateInMonth);
  const paid = payouts
    .filter((p) => p.cisInScope && p.paidOn !== null && withinSpan(taxMonth, p.paidOn))
    .sort((a, b) => a.statementNumber - b.statementNumber);
  const named = namedOn(paid, issuer, subcontractor);
  const cisEmployerReference = requireCisStatementFacts(named.issuer, named.subcontractor);
  const higherRate = paid.filter((p) => p.cisStatus === HIGHER_RATE);
  const verificationReference = higherRate.at(-1)?.subcontractor.cisVerificationReference ?? null;
  if (higherRate.length && !verificationReference)
    throw new MissingDocumentFactError(CIS_STATEMENT, VERIFICATION_NUMBER);
  const sum = (of: (p: PayoutRecord) => number) => paid.reduce((total, p) => total + of(p), 0);
  const grossPence = sum((p) => p.labourPence + p.materialsPence);
  const deductedPence = sum((p) => p.cisDeductionPence);
  return {
    document: 'cis_payment_deduction_statement',
    issuer: { ...named.issuer, cisEmployerReference },
    subcontractor: named.subcontractor,
    taxMonth,
    grossPence,
    materialsPence: sum((p) => p.materialsPence),
    liableToDeductionPence: sum((p) => p.labourPence),
    deductedPence,
    payablePence: grossPence - deductedPence,
    deductionRatesBps: [...new Set(paid.map((p) => p.cisDeductionBps))].sort((a, b) => a - b),
    verificationReference,
    payments: paid.map(cisStatementPayment),
  };
}

// ---------------------------------------------------------------- the year summary

/**
 * A tax year (6 April to 5 April) in one page: the two figures his Self Assessment return asks for,
 * what he was paid and what was deducted under the scheme, with the materials repaid and the numbers
 * of jobs and home visits.
 */
export interface YearSummary {
  document: 'year_summary';
  issuer: Issuer;
  subcontractor: Subcontractor;
  taxYear: TaxYear;
  jobs: number;
  /** Left off a year with none. */
  homeVisits?: number;
  /** Labour and materials paid in the year, before VAT and deductions: his turnover from the business. */
  grossPaidPence: number;
  labourPence: number;
  materialsPence: number;
  /** Deducted under the scheme and paid to HMRC on account of his tax. */
  cisDeductedPence: number;
  vatPence: number;
  /** What reached him. */
  netPaidPence: number;
}

/**
 * The summary for the tax year that `dateInYear` falls in, over every payout paid in it. `issuer` and
 * `subcontractor` are both sides as they stand now, named only on a year with no payment.
 */
export function yearSummary(
  issuer: Issuer,
  subcontractor: Subcontractor,
  payouts: readonly PayoutRecord[],
  dateInYear: string,
): YearSummary {
  const taxYear = taxYearOf(dateInYear);
  const paid = payouts
    .filter((p) => p.paidOn !== null && withinSpan(taxYear, p.paidOn))
    .sort((a, b) => a.statementNumber - b.statementNumber);
  const named = namedOn(paid, issuer, subcontractor);
  const sum = (of: (p: PayoutRecord) => number) => paid.reduce((total, p) => total + of(p), 0);
  const visits = paid.filter((p) => p.homeVisitId).length;
  return {
    document: 'year_summary',
    issuer: named.issuer,
    subcontractor: named.subcontractor,
    taxYear,
    jobs: new Set(paid.flatMap((p) => p.jobId ?? [])).size,
    ...(visits ? { homeVisits: visits } : {}),
    grossPaidPence: sum((p) => p.labourPence + p.materialsPence),
    labourPence: sum((p) => p.labourPence),
    materialsPence: sum((p) => p.materialsPence),
    cisDeductedPence: sum((p) => p.cisDeductionPence),
    vatPence: sum((p) => p.vatPence),
    netPaidPence: sum((p) => p.netPence),
  };
}

// ---------------------------------------------------------------- the monthly return

/** One payment as the return counts it: who, when, and the three figures. */
export interface CisReturnPayment {
  partyId: string;
  paidOn: string;
  cisStatus: CisStatus;
  labourPence: number;
  materialsPence: number;
  cisDeductionPence: number;
  /** The handyman as he stood when paid. */
  subcontractor: Subcontractor;
}

export interface CisReturnRow {
  partyId: string;
  legalName: string;
  utr: string | null;
  /** Shown where a payment in the month was made at the higher rate. */
  verificationReference: string | null;
  grossPence: number;
  materialsPence: number;
  deductedPence: number;
}

/**
 * The contractor's monthly return (CIS300) for a tax month: one line per subcontractor paid under
 * the scheme in it, with the total payments, the cost of materials and the total deducted, and the
 * contractor's totals. Due to HMRC by the 19th. An export of the figures; nothing here files it.
 */
export interface CisReturn {
  document: 'cis_monthly_return';
  issuer: Issuer;
  taxMonth: DateSpan;
  dueOn: string;
  rows: CisReturnRow[];
  totals: { grossPence: number; materialsPence: number; deductedPence: number };
  csv: string;
}

const csvCell = (value: string | number | null) => {
  const text = value === null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function cisReturn(
  issuer: Issuer,
  payments: readonly CisReturnPayment[],
  taxMonth: DateSpan,
): CisReturn {
  const inMonth = payments.filter((p) => withinSpan(taxMonth, p.paidOn));
  const byParty = new Map<string, CisReturnRow>();
  for (const p of inMonth) {
    const row = byParty.get(p.partyId) ?? {
      partyId: p.partyId,
      legalName: p.subcontractor.legalName,
      utr: p.subcontractor.utr,
      verificationReference: null,
      grossPence: 0,
      materialsPence: 0,
      deductedPence: 0,
    };
    row.legalName = p.subcontractor.legalName;
    row.utr = p.subcontractor.utr;
    if (p.cisStatus === HIGHER_RATE) row.verificationReference = p.subcontractor.cisVerificationReference;
    row.grossPence += p.labourPence + p.materialsPence;
    row.materialsPence += p.materialsPence;
    row.deductedPence += p.cisDeductionPence;
    byParty.set(p.partyId, row);
  }
  const rows = [...byParty.values()].sort((a, b) => a.legalName.localeCompare(b.legalName));
  const totals = rows.reduce(
    (sum, row) => ({
      grossPence: sum.grossPence + row.grossPence,
      materialsPence: sum.materialsPence + row.materialsPence,
      deductedPence: sum.deductedPence + row.deductedPence,
    }),
    { grossPence: 0, materialsPence: 0, deductedPence: 0 },
  );
  const csv = [
    [
      'subcontractor',
      'utr',
      'verification_number',
      'total_payments_pence',
      'cost_of_materials_pence',
      'total_deducted_pence',
    ],
    ...rows.map((row) => [
      row.legalName,
      row.utr,
      row.verificationReference,
      row.grossPence,
      row.materialsPence,
      row.deductedPence,
    ]),
  ]
    .map((cells) => cells.map(csvCell).join(','))
    .join('\n');
  return {
    document: 'cis_monthly_return',
    issuer,
    taxMonth,
    dueOn: addDays(taxMonth.endsOn, 14),
    rows,
    totals,
    csv,
  };
}
