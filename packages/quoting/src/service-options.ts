/**
 * The priced service options remain available to anyone who chooses them. Confirmed commercial
 * adjustments are separate from these published option rules. A photo report, tenant liaison and access, a
 * guaranteed two-hour arrival window, key collection, a smoke and CO alarm check.
 *
 * Each one's price is the business's setting (`quoting.service_options`): a fixed amount, plus a
 * percentage of what the work the customer keeps comes to at their date tier. The page shows them
 * before booking; the checkout prices the ones chosen again, and the price writer makes each one a
 * line of the approved version (`addServiceOptionLines`), on the `service_option` basis, recorded
 * in the version's price factors. Nothing here reads who the customer is: the inputs are the
 * version, its lines and the business's settings.
 *
 * Options are offered on a version priced at Handy's price card (`pricing.factorBasis`), the quote
 * agent's drafts and every edit of them, because that is the version whose pay is the handyman's
 * own card on the time kept (call C5a): an option's minutes pay him as any line's do.
 */
import { SERVICE_OPTIONS, type PricedLine, type ServiceOption } from '@handy-os/contracts';
import { isTenantsRepair, schema, type BusinessScope } from '@handy-os/db';
import { serviceOptionPence, type ChosenServiceOption } from '@handy-os/domain';
import { landlordOwnJobOf } from '@handy-os/identity';
import { activePlanHomeIds, pricedLinesOfQuote } from '@handy-os/money';
import { and, eq, ne } from 'drizzle-orm';
import {
  CommercialSnapshotSchema,
  loadServiceOptionsConfig,
  type ServiceOptionsConfig,
} from './quote-agent-settings';
import type { EconomicsLine } from './economics';
import type { QuoteLineView, QuoteVersionView } from './quotes';
import { settingsVersionOf } from './rate-card-pricing';

/** One option on offer, at the business's price for it. */
export interface ServiceOptionOffered {
  option: ServiceOption;
  label: string;
  summary: string;
  fixedPence: number;
  percentBps: number;
  minutes: number;
  /** Why it costs nothing to this landlord, when it does (`tenantPickerTerms`). */
  free?: 'first_job' | 'plan';
}

/** One option chosen, priced on the work it is added to. */
export interface PricedServiceOption extends ChosenServiceOption {
  option: ServiceOption;
  label: string;
  summary: string;
  minutes: number;
}

/** A service option named that the quote does not offer. */
export class ServiceOptionUnavailableError extends Error {
  constructor(readonly option: string) {
    super(`the service option ${option} is not on offer for this quote`);
    this.name = 'ServiceOptionUnavailableError';
  }
}

/** The key of the line a chosen option is on the quote: its identity across the quote's versions. */
export const serviceOptionLineKey = (option: ServiceOption): string => `service_option:${option}`;

/** Whether a line of a version is a service option the customer chose. */
export const isServiceOptionLine = (line: Pick<QuoteLineView, 'priceBasis'>): boolean =>
  line.priceBasis === 'service_option';

/** Which option a line is, or null for a line of the work. */
export function serviceOptionOfLine(
  line: Pick<QuoteLineView, 'priceBasis' | 'lineKey'>,
): ServiceOption | null {
  if (!isServiceOptionLine(line)) return null;
  const option = line.lineKey.slice('service_option:'.length);
  return (SERVICE_OPTIONS as readonly string[]).includes(option) ? (option as ServiceOption) : null;
}

/** Whether a version is priced at Handy's price card: the one whose pay a service option's time follows. */
const pricedAtPriceCard = (version: Pick<QuoteVersionView, 'pricing'>): boolean => {
  const pricing = version.pricing as { factorBasis?: unknown } | null;
  return typeof pricing?.factorBasis === 'object' && pricing.factorBasis !== null;
};

/** What a landlord is not charged for on a repair their tenant reported: both come with it. */
export const TENANT_REPAIR_INCLUDED = ['photo_report', 'tenant_liaison'] as const satisfies ServiceOption[];

/** Free on every job: never sold, whatever the business's settings say (the pricing review, HAO-1046). */
export const INCLUDED_ON_EVERY_JOB = ['photo_report'] as const satisfies ServiceOption[];

/** The options switched on, in the vocabulary's order. */
const enabledOf = (config: ServiceOptionsConfig): ServiceOptionOffered[] =>
  SERVICE_OPTIONS.flatMap((option) => {
    const rule = config[option];
    return rule.enabled
      ? [
          {
            option,
            label: rule.label,
            summary: rule.summary,
            fixedPence: rule.fixedPence,
            percentBps: rule.percentBps,
            minutes: rule.minutes,
          },
        ]
      : [];
  });

/** The options the business has on for a version, as its price was frozen, before any gate on its state. */
async function enabledFor(scope: BusinessScope, version: QuoteVersionView): Promise<ServiceOptionOffered[]> {
  const frozen = CommercialSnapshotSchema.safeParse(
    (version.pricing as { factorBasis?: { inputs?: { commercial?: unknown } } }).factorBasis?.inputs
      ?.commercial,
  );
  const offered =
    frozen.success && frozen.data.serviceOptions
      ? frozen.data.serviceOptions
      : enabledOf(await loadServiceOptionsConfig(scope));
  const sold = offered.filter((o) => !(INCLUDED_ON_EVERY_JOB as readonly ServiceOption[]).includes(o.option));
  if (await isTenantsRepair(scope, version.jobId))
    return sold.filter((o) => !(TENANT_REPAIR_INCLUDED as readonly ServiceOption[]).includes(o.option));
  const picker = await tenantPickerTerms(scope, version);
  return sold.flatMap((o) => {
    if (o.option !== 'tenant_liaison') return [o];
    if (!picker) return [];
    return [
      {
        ...o,
        label: TENANT_PICKER_LABEL,
        summary: TENANT_PICKER_SUMMARY,
        ...(picker.free ? { fixedPence: 0, percentBps: 0, free: picker.free } : {}),
      },
    ];
  });
}

/**
 * What tenant liaison is: the tenant's day picker. The meaning is the code's, so these words
 * replace the ones a version froze before it.
 */
const TENANT_PICKER_LABEL = 'Your tenant picks the day';
const TENANT_PICKER_SUMMARY =
  'We text your tenant a link with no price on it. They can move your visit to any weekday within three days, and are told the day and when we arrive.';

/**
 * Whether the day picker is on offer for this version's job, and whether it costs this landlord
 * nothing. It is offered only on a landlord's own job at a home on their record: nobody else has a
 * tenant to give a day to. It is free on a home of their running plan, and on the first job of a
 * landlord who has not yet paid for it on another job (the trial); otherwise the option's own price.
 */
async function tenantPickerTerms(
  scope: BusinessScope,
  version: Pick<QuoteVersionView, 'jobId'>,
): Promise<{ free: 'plan' | 'first_job' | null } | null> {
  if (!(await landlordOwnJobOf(scope, version.jobId))) return null;
  const { jobs, landlords, quoteLines, quoteVersions, quotes, checkouts } = schema;
  const [job] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      propertyId: jobs.propertyId,
      landlordId: landlords.id,
    })
    .from(jobs)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, jobs.businessId), eq(landlords.partyId, jobs.customerPartyId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, version.jobId)));
  if (!job) return null;
  if (job.propertyId && (await activePlanHomeIds(scope, job.landlordId)).includes(job.propertyId))
    return { free: 'plan' };
  // A choice that was never paid for does not use the trial up.
  const [used] = await scope.tx
    .select({ id: quoteLines.id })
    .from(quoteLines)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quoteLines.businessId),
        eq(quoteVersions.id, quoteLines.quoteVersionId),
      ),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .innerJoin(
      checkouts,
      and(
        eq(checkouts.businessId, jobs.businessId),
        eq(checkouts.jobId, jobs.id),
        eq(checkouts.status, 'paid'),
      ),
    )
    .where(
      and(
        eq(quoteLines.businessId, scope.businessId),
        eq(quoteLines.lineKey, serviceOptionLineKey('tenant_liaison')),
        eq(jobs.customerPartyId, job.customerPartyId),
        ne(jobs.id, version.jobId),
      ),
    )
    .limit(1);
  return { free: used ? null : 'first_job' };
}

/**
 * The options a version offers: every one the business has on, the same for every customer, on an
 * approved version priced at Handy's price card that has none chosen yet. Empty otherwise.
 */
export async function serviceOptionsOffered(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<ServiceOptionOffered[]> {
  if (version.status !== 'approved' || !pricedAtPriceCard(version)) return [];
  if (version.lines.some(isServiceOptionLine)) return [];
  return enabledFor(scope, version);
}

/** The options already lines of a version, whenever they were added. */
export const recordedServiceOptions = (version: Pick<QuoteVersionView, 'lines'>): ServiceOption[] =>
  version.lines.flatMap((line) => {
    const option = serviceOptionOfLine(line);
    return option ? [option] : [];
  });

/**
 * The options a customer added after booking, as the price record keeps them: the lines the
 * checkout charged are the others.
 */
export const optionsAddedAfterBooking = (version: Pick<QuoteVersionView, 'pricing'>): ServiceOption[] => {
  const added = (version.pricing as { optionsAddedAfterBooking?: unknown } | null)?.optionsAddedAfterBooking;
  return (Array.isArray(added) ? added : []).filter((option): option is ServiceOption =>
    (SERVICE_OPTIONS as readonly unknown[]).includes(option),
  );
};

/**
 * What the work was charged when it was booked, the base of every option's percentage: the one the
 * options chosen with it were priced on, or, with none, the charged lines but for the instant-price fees.
 */
export const optionWorkPence = (
  version: Pick<QuoteVersionView, 'pricing'>,
  chargedLines: ReadonlyArray<{ category: string; grossPence: number }>,
): number => {
  const factors = (version.pricing as { factors?: unknown } | null)?.factors;
  const entry = (Array.isArray(factors) ? factors : []).find(
    (factor: { name?: unknown }) => factor?.name === 'service_option',
  ) as { inputs?: { options?: Array<{ workPence?: unknown }> } } | undefined;
  const recorded = entry?.inputs?.options?.[0]?.workPence;
  if (typeof recorded === 'number') return recorded;
  return chargedLines
    .filter((line) => line.category !== 'fast_track_fee' && line.category !== 'fixed_price_cover_fee')
    .reduce((sum, line) => sum + line.grossPence, 0);
};

/**
 * The options still on offer to a customer who has booked: those of the same offer that are not
 * lines of the version yet, at the price they would have paid before booking.
 */
export async function serviceOptionsLeft(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<ServiceOptionOffered[]> {
  if (version.status !== 'approved' || !pricedAtPriceCard(version)) return [];
  const chosen = recordedServiceOptions(version);
  return (await enabledFor(scope, version)).filter((o) => !chosen.includes(o.option));
}

/** The settings version the options were priced at, for the price record. */
export async function serviceOptionsSettingsVersion(
  scope: BusinessScope,
  pricing?: unknown,
): Promise<string> {
  const frozen = CommercialSnapshotSchema.safeParse(
    (pricing as { factorBasis?: { inputs?: { commercial?: unknown } } } | undefined)?.factorBasis?.inputs
      ?.commercial,
  );
  return `service_option:${settingsVersionOf(frozen.success && frozen.data.serviceOptions ? frozen.data.serviceOptions : await loadServiceOptionsConfig(scope))}`;
}

/**
 * The options named, priced on the work kept: `workPence` is what the work lines kept come to at
 * the customer's tier, VAT included. Refused when one is not on offer. In the vocabulary's order,
 * whatever order they were named in.
 */
export function priceServiceOptions(
  offered: readonly ServiceOptionOffered[],
  chosen: readonly ServiceOption[],
  workPence: number,
): PricedServiceOption[] {
  for (const option of chosen)
    if (!offered.some((o) => o.option === option)) throw new ServiceOptionUnavailableError(option);
  return offered
    .filter((o) => chosen.includes(o.option))
    .map((o) => ({
      ...o,
      lineKey: serviceOptionLineKey(o.option),
      workPence,
      pricePence: serviceOptionPence(o, workPence),
    }));
}

/**
 * The VAT rate an option is sold under: the work's own, as the quote's lines were priced (the
 * highest of the lines kept, as for the welcome gift).
 */
export const serviceOptionVatRateBps = (kept: ReadonlyArray<Pick<QuoteLineView, 'vatRateBps'>>): number =>
  Math.max(0, ...kept.map((line) => line.vatRateBps));

/** Chosen options as lines money can charge: all of each option's price is its labour, in the work's category vocabulary. */
export const serviceOptionQuotedLines = (priced: readonly PricedServiceOption[], vatRateBps: number) =>
  priced.map((option) => ({
    category: SERVICE_OPTION_CATEGORY,
    labourPence: option.pricePence,
    materialsPence: 0,
    adjustmentPence: 0,
    vatRateBps,
    option: option.option,
  }));

/** The job category an option's line is in: none of the trades, so the price list's "other". */
export const SERVICE_OPTION_CATEGORY = 'other' as const;

/** The extras a customer added after paying, as invoice lines, so the page shows them with the job. */
export const addedAfterBooking = (version: QuoteVersionView): PricedLine[] => {
  const added = optionsAddedAfterBooking(version);
  return pricedLinesOfQuote(
    version.lines
      .filter((line) => isServiceOptionLine(line) && added.some((o) => line.lineKey.endsWith(`:${o}`)))
      .map((line) => ({
        category: SERVICE_OPTION_CATEGORY,
        labourPence: line.labourPence,
        materialsPence: 0,
        adjustmentPence: 0,
        vatRateBps: line.vatRateBps,
      })),
  );
};

/** What chosen options add to a choice's cost check: each is work at its own price and minutes. */
export const optionEconomicsLines = (
  options: readonly PricedServiceOption[],
  vatRateBps: number,
): EconomicsLine[] =>
  options.map((option) => ({
    category: 'other',
    minutes: option.minutes,
    materials: [],
    labourPence: option.pricePence,
    materialsPence: 0,
    adjustmentPence: 0,
    vatRateBps,
  }));
