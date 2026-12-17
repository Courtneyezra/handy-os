/**
 * The priced service options (the pricing-strategy calls of 22 Oct 2026): what EVE's segments tried
 * to guess, that different customers value different things, sold to anyone who wants it at one
 * price. A photo report, tenant liaison, a guaranteed arrival window, key collection, a smoke and CO alarm check.
 *
 * An option's price is the business's rule for it, and the work it is added to: a fixed amount, plus
 * a percentage of what the work the customer keeps comes to at their date tier. Nothing about the
 * customer is an input, so two customers adding the same option to the same work pay the same.
 * Proved by `service-options.test.ts`.
 */
import { formatPence } from './money';
import { PRICE_FACTOR_VERSIONS } from './price-factors';

/** The business's price for one option. */
export interface ServiceOptionRule {
  fixedPence: number;
  /** A percentage of the work kept, in basis points: the old app's firm-slot premium was 6% on top of £30. */
  percentBps: number;
}

/** What an option costs on this work: the fixed amount, plus its percentage of the work, to the penny. */
export function serviceOptionPence(rule: ServiceOptionRule, workPence: number): number {
  const { fixedPence, percentBps } = rule;
  if (!Number.isInteger(fixedPence) || fixedPence < 0)
    throw new RangeError("a service option's fixed price is whole pence, never negative");
  if (!Number.isInteger(percentBps) || percentBps < 0 || percentBps > 10_000)
    throw new RangeError("a service option's percentage is whole basis points from 0 to 10,000");
  if (!Number.isInteger(workPence) || workPence < 0)
    throw new RangeError('the work an option is priced on is whole pence, never negative');
  return fixedPence + Math.round((workPence * percentBps) / 10_000);
}

/** One option the customer chose, as it is priced onto the quote. */
export interface ChosenServiceOption extends ServiceOptionRule {
  option: string;
  /** The key of the line it is on the quote. */
  lineKey: string;
  /** What the work kept came to at the tier, VAT included: the percentage's base. */
  workPence: number;
  pricePence: number;
  /** Why it costs nothing here, when it does: a landlord's first job, or their plan. */
  free?: 'first_job' | 'plan';
}

/**
 * The options' entry on a version's price record, beside the date tier's: the customer's choice, at
 * the stage after the tier. Each option is a line of its own, so its effect is on that line alone;
 * `lineKeys` is the version's lines in order.
 */
export function serviceOptionEntry(
  chosen: readonly ChosenServiceOption[],
  lineKeys: readonly string[],
  settingsVersion: string,
) {
  const effect = chosen.reduce((sum, option) => sum + option.pricePence, 0);
  return {
    name: 'service_option' as const,
    version: PRICE_FACTOR_VERSIONS.service_option,
    stage: 'customer_choice' as const,
    appliesTo: 'total' as const,
    inputs: {
      options: chosen.map(({ option, lineKey, fixedPence, percentBps, workPence, free }) => ({
        option,
        lineKey,
        fixedPence,
        percentBps,
        workPence,
        ...(free ? { free } : {}),
      })),
    },
    effectPence: effect,
    perLinePence: lineKeys.map((key) => chosen.find((option) => option.lineKey === key)?.pricePence ?? 0),
    label: chosen
      .map((option) =>
        option.free
          ? `${option.option.replaceAll('_', ' ')} free (${option.free === 'plan' ? 'on the plan' : 'first job'})`
          : `${option.option.replaceAll('_', ' ')} +${formatPence(option.pricePence)}`,
      )
      .join('; '),
    settingsVersion,
  };
}
