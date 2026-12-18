import { CIS_DEDUCTION_BPS, type LineCategory, type PricedLine } from '@handy-os/contracts';
import { pence, portion } from './pence';

/**
 * The Construction Industry Scheme. As the seller of the job the business is a contractor under the
 * scheme and each handyman its subcontractor: on a job within the scheme it withholds part of his
 * labour, pays it to HMRC on account of his tax, and tells him so.
 *
 * The scheme is applied per job, not per handyman, and to labour only.
 */

/**
 * Which kinds of work are construction operations. PROVISIONAL: this is a reading of HMRC's guide
 * (CIS 340, Appendix A) that the tax adviser has yet to confirm; a category that moves is a one-word
 * change here.
 */
export const CIS_TREATMENT = {
  general_repairs: 'construction',
  sealant: 'construction',
  plastering: 'construction',
  painting_decorating: 'construction',
  carpentry: 'construction',
  door_fitting: 'construction',
  kitchen_fitting: 'construction',
  bathroom_fitting: 'construction',
  tiling: 'construction',
  hard_flooring: 'construction',
  fencing: 'construction',
  curtain_blind_fitting: 'outside',
  carpet_fitting: 'outside',
  flat_pack_assembly: 'outside',
  furniture_repair: 'outside',
  garden_maintenance: 'outside',
  waste_removal: 'outside',
  pressure_washing: 'outside',
  /** A repair or small addition to a system that is already there: a new tap, an extra radiator. */
  system_small_addition: 'outside',
  reschedule_fee: 'outside',
  fast_track_fee: 'outside',
  fixed_price_cover_fee: 'outside',
  evening_fee: 'outside',
  window_refund: 'outside',
} as const satisfies Record<LineCategory, 'construction' | 'outside'>;

/**
 * Whether a job is within the scheme. A job with any construction operation in it is wholly within,
 * "even if shown on separate invoices"; a job with none is wholly outside and nothing is withheld.
 */
export function jobWithinCis(lines: readonly Pick<PricedLine, 'category'>[]): boolean {
  return lines.some((line) => CIS_TREATMENT[line.category] === 'construction');
}

/** What is withheld from labour for each standing: 30% unverified, 20% registered, nothing with gross payment status. The table is the contract's (`CIS_DEDUCTION_BPS`). */
export { CIS_DEDUCTION_BPS };

export interface CisDeduction {
  /** The rate that applies to this handyman, whether or not this job is within the scheme. */
  bps: number;
  pence: number;
}

/**
 * The deduction from one payment. It is worked on the labour alone: this function is never given the
 * materials, so it cannot take anything from them.
 */
export function cisDeduction(payment: {
  labourPence: number;
  cisInScope: boolean;
  cisStatus: keyof typeof CIS_DEDUCTION_BPS;
}): CisDeduction {
  const bps = CIS_DEDUCTION_BPS[payment.cisStatus];
  return { bps, pence: payment.cisInScope ? portion(pence(payment.labourPence, 'labour'), bps) : 0 };
}
