import type { JobCategory, LineCategory, PricedLine, ServiceOption, VatRate } from '@handy-os/contracts';
import { pence } from './pence';
import { TODAYS_VAT_RATE_BPS } from './vat';

/**
 * A quote's lines as money sees them. The quote is priced in the job vocabulary (what the work is);
 * money needs each line as labour or materials in the category the Construction Industry Scheme is
 * judged on. This is the one place the two vocabularies meet.
 *
 * PROVISIONAL, like `CIS_TREATMENT` beside it: which kind of work a job category is for the scheme
 * is a reading the tax adviser has yet to confirm. Where a job category could be either, it is
 * mapped to the one within the scheme, because one construction line brings a whole job in and the
 * cost of wrongly leaving a job out falls on the business.
 */
export const JOB_CATEGORY_LINE = {
  general_fixing: 'general_repairs',
  flat_pack: 'flat_pack_assembly',
  tv_mounting: 'general_repairs',
  carpentry: 'carpentry',
  plumbing_minor: 'system_small_addition',
  electrical_minor: 'system_small_addition',
  painting: 'painting_decorating',
  tiling: 'tiling',
  plastering: 'plastering',
  lock_change: 'general_repairs',
  guttering: 'general_repairs',
  pressure_washing: 'pressure_washing',
  fencing: 'fencing',
  garden_maintenance: 'garden_maintenance',
  bathroom_fitting: 'bathroom_fitting',
  kitchen_fitting: 'kitchen_fitting',
  door_fitting: 'door_fitting',
  flooring: 'hard_flooring',
  curtain_blinds: 'curtain_blind_fitting',
  silicone_sealant: 'sealant',
  shelving: 'general_repairs',
  furniture_repair: 'furniture_repair',
  waste_removal: 'waste_removal',
  windows: 'general_repairs',
  appliances: 'general_repairs',
  paving_decking: 'general_repairs',
  garden_buildings: 'general_repairs',
  other: 'general_repairs',
} as const satisfies Record<JobCategory, LineCategory>;

/** One line of a quote version, as the price writer stored it. */
export interface QuotedLine {
  category: JobCategory;
  /** Labour after the guardrails. */
  labourPence: number;
  /** Materials at margin: what the customer pays for them. */
  materialsPence: number;
  /** The line's share of what moved the total after its labour and materials were priced. */
  adjustmentPence: number;
  /** The VAT rate the line was priced under; 0 while the business was not registered. */
  vatRateBps: number;
  /** A moved-over line is judged for the scheme as the old app charged it, whatever it is filed as now. */
  flags?: readonly string[];
  /** The service option the line sells, carried onto the priced line. */
  option?: ServiceOption;
  /** The quote line's key, which every version that keeps the line keeps: how a later version knows it. */
  lineKey?: string;
}

/** One line as money charges it, with the key of the quote line it charges for. */
export interface KeyedPricedLine {
  lineKey: string | undefined;
  line: PricedLine;
}

/** `pricedLinesOfQuote`, each priced line paired with its quote line's key, in the same order. */
export const keyedLinesOfQuote = (lines: readonly QuotedLine[]): KeyedPricedLine[] =>
  lines.flatMap((quoted) => pricedLinesOfQuote([quoted]).map((line) => ({ lineKey: quoted.lineKey, line })));

/** The name of a rate: none is zero, the reduced rate is reduced, anything else is the standard rate of its day. */
const vatRateOf = (bps: number): VatRate =>
  bps === 0 ? 'zero' : bps === TODAYS_VAT_RATE_BPS.reduced ? 'reduced' : 'standard';

/** Set only by the cutover import, never by a model: the trusted mark of a moved-over line whose CIS and VAT treatment stays what it was agreed under, whatever it is later filed as. */
export const IMPORTED_FLAG = 'imported';

/**
 * The lines of an accepted quote as money charges them: each quote line as its labour and its
 * materials, adding up to exactly what the quote came to. A line's adjustment (its share of a
 * discount, a structural cost, a reissue) is labour's: the materials stay what the customer pays
 * for them, so the deposit still covers them in full. Only an adjustment bigger than the labour it
 * sits on comes off the materials.
 */
export function pricedLinesOfQuote(lines: readonly QuotedLine[]): PricedLine[] {
  const priced: PricedLine[] = [];
  for (const line of lines) {
    const total = pence(line.labourPence + line.materialsPence + line.adjustmentPence, 'a quote line');
    const materialsPence = Math.min(pence(line.materialsPence, 'a line’s materials'), total);
    const labourPence = total - materialsPence;
    const rate = {
      vatRate: vatRateOf(line.vatRateBps),
      vatRateBps: line.vatRateBps,
      ...(line.option ? { option: line.option } : {}),
    };
    const category = line.flags?.includes(IMPORTED_FLAG)
      ? JOB_CATEGORY_LINE.other
      : JOB_CATEGORY_LINE[line.category];
    if (labourPence > 0) priced.push({ category, kind: 'labour', grossPence: labourPence, ...rate });
    if (materialsPence > 0) priced.push({ category, kind: 'materials', grossPence: materialsPence, ...rate });
  }
  return priced;
}
