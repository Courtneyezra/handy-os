import { formatDate } from './dates';
import type { JobStatement, MonthlyCisStatement, Subcontractor, YearSummary } from './documents';
import { formatPounds } from './pence';
import type { ThresholdWatch } from './threshold-watch';

/**
 * Documents as the words a handyman reads: plain text, one fact to a line, the same every time for
 * the same document. No screen is built on these yet; a message, a PDF or a page can each wrap them.
 */

export type MoneyDocument = JobStatement | MonthlyCisStatement | YearSummary | ThresholdWatch;

const percent = (bps: number) => `${bps / 100}%`;
const row = (label: string, amountPence: number) =>
  `${label.padEnd(34)}${formatPounds(amountPence).padStart(12)}`;
const address = (s: Subcontractor) =>
  [s.address.line1, s.address.line2, s.address.town, s.address.postcode].filter(Boolean).join(', ');
const issuerName = (issuer: { tradingName: string; legalEntity: string | null }) =>
  issuer.legalEntity && issuer.legalEntity !== issuer.tradingName
    ? `${issuer.legalEntity} trading as ${issuer.tradingName}`
    : issuer.tradingName;

function renderJobStatement(d: JobStatement): string {
  const selfBilled = d.document === 'self_billed_invoice';
  const lines = [
    selfBilled ? `SELF-BILLED INVOICE ${d.number}` : `STATEMENT OF PAYMENT ${d.number}`,
    `Date: ${formatDate(d.date)}`,
    d.homeVisitId ? `Home visit: ${d.homeVisitId}` : `Job: ${d.jobId}`,
    '',
    `${selfBilled ? 'Supplier' : 'To'}: ${d.subcontractor.legalName}, ${address(d.subcontractor)}`,
  ];
  if (selfBilled) lines.push(`Supplier VAT number: ${d.subcontractor.vatNumber}`);
  lines.push(`${selfBilled ? 'Customer (issuing this invoice)' : 'From'}: ${issuerName(d.issuer)}`);
  if (selfBilled) lines.push(`Customer VAT number: ${d.issuer.vatNumber}`);
  lines.push('', row('Labour', d.labourPence));
  if (d.materialsPence > 0) lines.push(row('Materials you paid for', d.materialsPence));
  lines.push(row(d.vatPence > 0 || d.reverseCharge ? 'Total before VAT' : 'Total', d.grossPence));
  if (d.reverseCharge) {
    lines.push(row(`VAT at ${percent(d.vatRateBps)} (reverse charge)`, d.reverseChargeVatPence));
    lines.push('  not charged to us and not paid to you: we account for it to HMRC');
  } else if (d.vatPence > 0) {
    lines.push(row(`VAT at ${percent(d.vatRateBps)}`, d.vatPence));
  }
  if (d.cisInScope) {
    lines.push(
      row(`CIS deduction at ${percent(d.cisDeductionBps)} of labour`, -d.cisDeductionPence),
      '  paid to HMRC on account of your tax; nothing is deducted from materials',
    );
  } else {
    lines.push('This job is outside the Construction Industry Scheme: nothing is deducted.');
  }
  lines.push(row('Paid to you', d.netPence));
  if (d.wording.length) lines.push('', ...d.wording);
  return lines.join('\n');
}

function renderMonthlyCisStatement(d: MonthlyCisStatement): string {
  const lines = [
    'CONSTRUCTION INDUSTRY SCHEME',
    'Statement of payment and deduction',
    `Tax month: ${formatDate(d.taxMonth.startsOn)} to ${formatDate(d.taxMonth.endsOn)}`,
    '',
    `Contractor: ${issuerName(d.issuer)}`,
    `Employer reference: ${d.issuer.cisEmployerReference}`,
    `Subcontractor: ${d.subcontractor.legalName}`,
    `Unique Taxpayer Reference: ${d.subcontractor.utr}`,
  ];
  if (d.verificationReference) lines.push(`Verification number: ${d.verificationReference}`);
  lines.push(
    '',
    row('Gross amount paid (before VAT)', d.grossPence),
    row('Less cost of materials', d.materialsPence),
    row('Amount liable to deduction', d.liableToDeductionPence),
    row(
      `Amount deducted${d.deductionRatesBps.length ? ` at ${d.deductionRatesBps.map(percent).join(' and ')}` : ''}`,
      d.deductedPence,
    ),
    row('Amount payable', d.payablePence),
  );
  if (d.payments.length) {
    lines.push('', 'Payments in the month:');
    for (const p of d.payments)
      lines.push(
        `  ${formatDate(p.paidOn)}  statement ${p.statementNumber}  gross ${formatPounds(p.grossPence)}  deducted ${formatPounds(p.deductedPence)}`,
      );
  } else {
    lines.push('', 'No payment within the scheme was made to you in this tax month.');
  }
  return lines.join('\n');
}

function renderYearSummary(d: YearSummary): string {
  return [
    `YEAR SUMMARY ${d.taxYear.label}`,
    `Tax year: ${formatDate(d.taxYear.startsOn)} to ${formatDate(d.taxYear.endsOn)}`,
    `For: ${d.subcontractor.legalName}`,
    `From: ${issuerName(d.issuer)}`,
    '',
    `Jobs paid: ${d.jobs}`,
    ...(d.homeVisits ? [`Home visits paid: ${d.homeVisits}`] : []),
    row('Total paid to you before deductions', d.grossPaidPence),
    row('  of which labour', d.labourPence),
    row('  of which materials repaid', d.materialsPence),
    row('Deducted under the CIS', d.cisDeductedPence),
    ...(d.vatPence > 0 ? [row('VAT paid to you', d.vatPence)] : []),
    row('Reached your account', d.netPaidPence),
    '',
    'Your tax return asks for two of these: the total paid before deductions, and the amount deducted under the CIS.',
  ].join('\n');
}

function renderThresholdWatch(d: ThresholdWatch): string {
  return [
    `THRESHOLD WATCH as of ${formatDate(d.asOf)}`,
    `Counting ${formatDate(d.period.startsOn)} to ${formatDate(d.period.endsOn)}`,
    row('Paid to you before deductions', d.turnoverPence),
    '',
    ...d.readings.map((r) => `[${r.level.toUpperCase()}] ${r.message}`),
    '',
    d.caveat,
  ].join('\n');
}

/** A document as plain text. */
export function renderDocument(document: MoneyDocument): string {
  switch (document.document) {
    case 'job_statement':
    case 'self_billed_invoice':
      return renderJobStatement(document);
    case 'cis_payment_deduction_statement':
      return renderMonthlyCisStatement(document);
    case 'year_summary':
      return renderYearSummary(document);
    case 'threshold_watch':
      return renderThresholdWatch(document);
  }
}
