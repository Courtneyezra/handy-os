import type { CisStatus, InvoiceStatus } from '@handy-os/contracts';
import { cisDeduction } from './cis';
import { pence, portion } from './pence';
import { TODAYS_VAT_RATE_BPS } from './vat';

/**
 * What a handyman is paid for a job, and when. Pure rules.
 *
 * His pay is his labour, plus any materials he bought himself at cost. From the labour, on a job
 * within the Construction Industry Scheme, the scheme deduction is withheld. If he is VAT registered
 * he charges VAT on what he supplies, unless the construction reverse charge moves that VAT to the
 * business.
 */
export interface PayoutFacts {
  labourPence: number;
  /** Materials he paid for, repaid at cost. Nothing is ever withheld from these. */
  materialsPence: number;
  cisInScope: boolean;
  cisStatus: CisStatus;
  contractorVatRegistered: boolean;
  businessVatRegistered: boolean;
}

export interface PayoutAmounts {
  /** The standard VAT rate his VAT is worked at. */
  vatRateBps: number;
  cisDeductionBps: number;
  cisDeductionPence: number;
  /** His statement is a self-billed VAT invoice: he and the business are both VAT registered. */
  selfBilled: boolean;
  /** VAT he charges and is paid. */
  vatPence: number;
  /** He charges no VAT; the business accounts for it to HMRC itself. */
  reverseCharge: boolean;
  reverseChargeVatPence: number;
  /** What reaches him: labour and materials, plus VAT, less the deduction. */
  netPence: number;
}

export function payoutAmounts(facts: PayoutFacts): PayoutAmounts {
  const labourPence = pence(facts.labourPence, 'labour');
  const materialsPence = pence(facts.materialsPence, 'materials');
  const deduction = cisDeduction({ labourPence, cisInScope: facts.cisInScope, cisStatus: facts.cisStatus });

  const vatRateBps = TODAYS_VAT_RATE_BPS.standard;
  const vatOnSupply = facts.contractorVatRegistered ? portion(labourPence + materialsPence, vatRateBps) : 0;
  // A self-billed invoice is a VAT invoice raised by the customer, so both sides must be registered.
  // While the business is not, a VAT-registered handyman still charges his VAT and invoices it himself.
  const selfBilled = facts.contractorVatRegistered && facts.businessVatRegistered;
  // The reverse charge applies to a supply within the scheme between two VAT-registered businesses.
  // The business is not an "end user" merely because its own customer is a householder.
  const reverseCharge = selfBilled && facts.cisInScope;
  const vatPence = reverseCharge ? 0 : vatOnSupply;

  return {
    vatRateBps,
    cisDeductionBps: deduction.bps,
    cisDeductionPence: deduction.pence,
    selfBilled,
    vatPence,
    reverseCharge,
    reverseChargeVatPence: reverseCharge ? vatOnSupply : 0,
    netPence: labourPence + materialsPence + vatPence - deduction.pence,
  };
}

/** Why a payout is not yet due. */
export const PAYOUT_BLOCKERS = ['no_invoice', 'balance_unpaid', 'no_completion_photos'] as const;
export type PayoutBlocker = (typeof PAYOUT_BLOCKERS)[number];

/**
 * A job is signed off, and its payout due, when there are completion photos and the customer has
 * paid the balance. This answers what is still missing; an empty answer means pay him.
 */
export function payoutBlockers(job: {
  /** The job's invoice, if it has one. */
  invoiceStatus: InvoiceStatus | null;
  completionPhotos: number;
}): PayoutBlocker[] {
  const blockers: PayoutBlocker[] = [];
  if (job.invoiceStatus === null || job.invoiceStatus === 'void') blockers.push('no_invoice');
  else if (job.invoiceStatus !== 'paid') blockers.push('balance_unpaid');
  if (job.completionPhotos < 1) blockers.push('no_completion_photos');
  return blockers;
}
