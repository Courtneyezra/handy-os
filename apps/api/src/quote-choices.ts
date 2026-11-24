import { assertCommercialSelection } from '@handy-os/quoting';
/**
 * What the customer chooses on the quote page, and where each choice is kept: the seam between the
 * page (WP7) and the quote's own records (WP5).
 *
 *   explanationOf   the plain-English explanation the page leads with (PRD requirement 20)
 *   lineAnswersOf   each line's answer, accepted or declined, once the customer has given it
 *   answerLines     record the customer's answers: the lines they keep are the job
 *   tiersOf         the date tiers on offer, Priority, Pick a Day, Flex and Relax, with their days (requirement 21)
 *   charge          the priced lines a choice is charged as: the lines kept, at the tier's discount
 *                   or Priority's premium
 *                   and any service options chosen at their own price, then the fast-track
 *                   booking's own line where Handy's instant price is sold fast-track
 *
 * The page decides none of it. A line's standing (`quote_lines.status`), the tiers' config and the
 * discount belong to the quote and its one price writer (`packages/quoting`); this file only names
 * what the page needs of them. `recordedQuoteChoices` reads and writes them where WP5 keeps them
 * (apps/api README, "The customer's choices").
 */
import {
  DIARY_SLOTS,
  type Actor,
  type DiarySlot,
  type FlexTier,
  type PricedLine,
  type QuoteLineAnswer,
} from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { routeBandLabel, type RouteBand, type RouteBands, type TierPremium } from '@handy-os/domain';
import { allocate, pricedLinesOfQuote, sumPence } from '@handy-os/money';
import {
  assertAcceptedCommercialEnvelope,
  decideQuoteLines,
  emergencyChargeLines,
  instantFeeLinesOf,
  isFastTrackLine,
  isFixedPriceCoverLine,
  flexOptionsOf,
  flexConfigForPricing,
  isServiceOptionLine,
  keptLinesPriced,
  keptTierPrice,
  loadFlexConfig,
  routeBanded,
  routeBandFor,
  QuoteLinesFixedError,
  type QuoteVersionView,
} from '@handy-os/quoting';

/** Each answered line's answer, by its key. A line with none is not answered yet. */
export type LineAnswers = ReadonlyMap<string, QuoteLineAnswer>;

/** One date tier's rule and days, as the quote offers it (`quote_versions.flex_options`, WP5). */
export interface DateTierRule {
  tier: FlexTier;
  label: string;
  summary: string;
  chooser: 'exact_date' | 'up_to_dates' | 'business_picks';
  discountBps: number;
  discountLabel: string;
  maxDates: number;
  windowDays: number;
  /** How far ahead, from the first bookable day, the tier's days reach. */
  horizonDays: number;
  confirmNoticeHours: number;
  popular: boolean;
  /** Priority's published premium on labour; absent on every other tier. */
  premium?: TierPremium;
  premiumLabel: string;
  /** Pick a Day's published route bands: each day is offered only with its band. Absent otherwise. */
  routeBands?: RouteBands;
  /**
   * The days the route suggests, best first, each with its reason and, where it gave one, its part
   * of the day; on a tier with route bands, each day's band and how it reads.
   */
  days: Array<{
    date: string;
    slot?: DiarySlot;
    routeReason: string;
    band?: RouteBand & { label: string };
  }>;
}

/** What a choice is charged as: priced lines that add up to what the customer pays, and what the tier took off or added. */
export interface ChargedChoice {
  lines: PricedLine[];
  discountPence: number;
  /** Priority's premium, on the labour lines; 0 at any other tier. */
  premiumPence: number;
  /** Pick a Day's route band for the day picked, on the labour lines; 0 otherwise. */
  routeBandPence: number;
  /** The fast-track booking's own line, on Handy's instant price sold fast-track; absent or 0 otherwise. */
  fastTrackPence?: number;
  /** The fixed-price guarantee's own line, on Handy's instant price sold checked first; absent or 0 otherwise. */
  fixedPriceCoverPence?: number;
}

/** The tier is not one the quote offers. */
export class TierUnavailableError extends Error {
  constructor(readonly tier: FlexTier) {
    super(`the quote offers no ${tier} tier`);
    this.name = 'TierUnavailableError';
  }
}

/** Pick a Day has route bands, and none for the day picked: the version does not offer that day. */
export class DayUnpricedError extends Error {
  constructor(readonly day: string | null) {
    super(`Pick a Day offers no band for ${day ?? 'no day'}`);
    this.name = 'DayUnpricedError';
  }
}

/** The lines cannot take these answers: they are answered already, or none would be kept. */
export class LinesFixedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'LinesFixedError';
  }
}

export interface QuoteChoices {
  explanationOf(version: QuoteVersionView): string | null;
  lineAnswersOf(scope: BusinessScope, version: QuoteVersionView): Promise<LineAnswers>;
  /**
   * Record the customer's answers to every line of an approved version: the `declined` keys
   * declined, the rest accepted. A line is answered once; the same answers again change nothing.
   * Throws `LinesFixedError` for answers that differ from those recorded, or that keep no line.
   */
  answerLines(
    scope: BusinessScope,
    input: { version: QuoteVersionView; declined: readonly string[]; by: Actor },
  ): Promise<void>;
  /** The tiers on offer, in config order. Empty when the quote offers none. */
  tiersOf(scope: BusinessScope, version: QuoteVersionView): Promise<DateTierRule[]>;
  /**
   * The lines a choice is charged as: the `accepted` lines, at the tier's discount (none for a null
   * tier), with Pick a Day's route band for the `day` picked where the tier has bands, then the
   * service options among them at their own price: the tier is on the work only. Throws
   * `TierUnavailableError` for a tier the quote does not offer, and `DayUnpricedError` for a banded
   * Pick a Day with no band stored for the day.
   */
  charge(
    scope: BusinessScope,
    version: QuoteVersionView,
    choice: { accepted: readonly string[]; tier: FlexTier | null; day?: string | null },
  ): Promise<ChargedChoice>;
}

/** The lines of a version the customer keeps, in the quote's order. */
export const keptLines = (version: QuoteVersionView, accepted: readonly string[]) =>
  version.lines.filter((line) => accepted.includes(line.lineKey));

/** The keys of the lines kept: every line not declined. */
export const acceptedKeys = (version: QuoteVersionView, declined: readonly string[]): string[] =>
  version.lines.map((line) => line.lineKey).filter((key) => !declined.includes(key));

/** A stored day's part, when it is one the diary knows. */
const slotOf = (slot: string | undefined): { slot?: DiarySlot } =>
  slot && (DIARY_SLOTS as readonly string[]).includes(slot) ? { slot: slot as DiarySlot } : {};

/**
 * The quote's own records (WP5): the explanation and the date tiers stored on the version by the
 * one price writer, each line's standing in `quote_lines.status`, and the customer's answers
 * recorded there by `decideQuoteLines`. A version that offers no tiers (an engine draft, Ben's own
 * quote) is booked on a day at its own price; every approved version's lines can be answered.
 */
export const recordedQuoteChoices: QuoteChoices = {
  explanationOf: (version) => version.explanation,
  lineAnswersOf: async (_scope, version) =>
    new Map(
      version.lines.flatMap((line): Array<[string, QuoteLineAnswer]> =>
        line.status === 'accepted' || line.status === 'declined' ? [[line.lineKey, line.status]] : [],
      ),
    ),
  answerLines: async (scope, { version, declined, by }) => {
    try {
      await decideQuoteLines(scope, { versionId: version.id, declined, by });
    } catch (error) {
      if (error instanceof QuoteLinesFixedError) throw new LinesFixedError(error.message);
      throw error;
    }
  },
  tiersOf: async (_scope, version) =>
    (flexOptionsOf(version.flexOptions)?.tiers ?? []).map((option) => ({
      tier: option.tier,
      label: option.label,
      summary: option.summary,
      chooser: option.chooser,
      discountBps: option.discountBps,
      discountLabel: option.discountLabel,
      maxDates: option.maxDates,
      windowDays: option.windowDays,
      horizonDays: option.horizonDays,
      confirmNoticeHours: option.confirmNoticeHours,
      popular: option.popular,
      ...(option.premium ? { premium: option.premium } : {}),
      premiumLabel: option.premiumLabel,
      ...(routeBanded(option) ? { routeBands: option.routeBands } : {}),
      days: option.days.map((day) => ({
        date: day.date,
        routeReason: day.routeReason,
        ...slotOf(day.slot),
        ...(routeBanded(option) && day.band
          ? { band: { ...day.band, label: routeBandLabel(day.band) } }
          : {}),
      })),
    })),
  charge: async (scope, version, { accepted, tier, day }) => {
    assertCommercialSelection(version, accepted);
    // The lines kept, priced as if they were the whole quote (the price writer's figures).
    const kept = keptLinesPriced(version, accepted);
    const added = pricedLinesOfQuote(kept.filter(isServiceOptionLine));
    const work = kept.filter((line) => !isServiceOptionLine(line));
    const emergency = emergencyChargeLines({ ...version, lines: work }, accepted);
    const lines = pricedLinesOfQuote(emergency ?? work);
    const charged = await chargeWork(scope, version, lines, tier, emergency !== null, day ?? null);
    const option = flexOptionsOf(version.flexOptions)?.tiers.find((o) => o.tier === tier);
    const band = option && day ? routeBandFor(option, day) : null;
    assertAcceptedCommercialEnvelope(
      version.pricing,
      accepted,
      sumPence(charged.lines.map((line) => line.grossPence)),
      tier,
      band && band !== 'unpriced' ? band.kind : undefined,
    );
    // Fast-track and the fixed-price guarantee: on Handy's instant price, each is its own line on
    // the work, after the envelope is checked on the work alone.
    const fees = await instantFeeLinesOf(scope, version, charged.lines);
    const fastTrack = fees.find(isFastTrackLine);
    const cover = fees.find(isFixedPriceCoverLine);
    return {
      ...charged,
      lines: [...charged.lines, ...added, ...fees],
      ...(fastTrack ? { fastTrackPence: fastTrack.grossPence } : {}),
      ...(cover ? { fixedPriceCoverPence: cover.grossPence } : {}),
    };
  },
};

/** A sum added to the labour: shared over the labour lines, or every line where none is labour. */
function onLabour(lines: PricedLine[], addPence: number): PricedLine[] {
  const weights = lines.map((line) => (line.kind === 'labour' ? line.grossPence : 0));
  const on = allocate(
    addPence,
    weights.some((w) => w > 0) ? weights : lines.map((line) => line.grossPence || 1),
  );
  return lines.map((line, i) => ({ ...line, grossPence: line.grossPence + on[i]! }));
}

/** The work's lines at the tier's discount or published premium, and Pick a Day's route band for the day. */
async function chargeWork(
  scope: BusinessScope,
  version: QuoteVersionView,
  lines: PricedLine[],
  tier: FlexTier | null,
  emergency: boolean,
  day: string | null,
): Promise<ChargedChoice> {
  const none = { discountPence: 0, premiumPence: 0, routeBandPence: 0 };
  if (tier === null) return { lines, ...none };
  const options = flexOptionsOf(version.flexOptions);
  const option = options?.tiers.find((o) => o.tier === tier);
  if (!options || !option) throw new TierUnavailableError(tier);
  if (emergency) return { lines, ...none };
  if (tier === 'pick_a_day' && routeBanded(option)) {
    // Pick a Day is at full price; the day's band, as the version stored it, is what it adds. With
    // no day picked yet (the page's price before the tap) it adds nothing.
    const band = day ? routeBandFor(option, day) : null;
    if (band === 'unpriced') throw new DayUnpricedError(day);
    const routeBandPence = band?.pence ?? 0;
    return { lines: routeBandPence > 0 ? onLabour(lines, routeBandPence) : lines, ...none, routeBandPence };
  }
  const base = sumPence(lines.map((line) => line.grossPence));
  const labourPence = sumPence(lines.filter((line) => line.kind === 'labour').map((line) => line.grossPence));
  const { roundToWholePounds } = flexConfigForPricing(await loadFlexConfig(scope), version.pricing).config;
  const { discountPence, premiumPence } = keptTierPrice(
    options,
    option,
    base,
    labourPence,
    roundToWholePounds,
  );
  // The premium is on labour.
  if (premiumPence > 0) return { lines: onLabour(lines, premiumPence), ...none, premiumPence };
  if (discountPence === 0) return { lines, ...none };
  const off = allocate(
    discountPence,
    lines.map((line) => (option.discountBasis !== 'labour' || line.kind === 'labour' ? line.grossPence : 0)),
  );
  return {
    lines: lines.map((line, i) => ({ ...line, grossPence: line.grossPence - off[i]! })),
    ...none,
    discountPence,
  };
}
