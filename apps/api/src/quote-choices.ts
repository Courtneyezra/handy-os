/**
 * What the customer chooses on the quote page, and where each choice is kept: the seam between the
 * page (WP7) and the quote's own records (WP5).
 *
 *   explanationOf   the plain-English explanation the page leads with (PRD requirement 20)
 *   lineAnswersOf   each line's answer, accepted or declined, once the customer has given it
 *   answerLines     record the customer's answers: the lines they keep are the job
 *   tiersOf         the date tiers on offer, Pick a Day, Flex and Relax, with their days (requirement 21)
 *   charge          the priced lines a choice is charged as: the lines kept, at the tier's discount
 *
 * The page decides none of it. A line's standing (`quote_lines.status`), the tiers' config and the
 * discount belong to the quote and its one price writer (`packages/quoting`); this file only names
 * what the page needs of them. `currentQuoteChoices` is what the quote holds today: no line answers
 * are recorded, so every line stands; no tiers, so the customer picks a day at the quote's price.
 * The WP5 records are wired in through this one interface (apps/api README, "The customer's
 * choices").
 */
import type { Actor, DiarySlot, PricedLine, QuoteLineAnswer } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { pricedLinesOfQuote } from '@handy-os/money';
import type { QuoteVersionView } from '@handy-os/quoting';

/** Each answered line's answer, by its key. A line with none is not answered yet. */
export type LineAnswers = ReadonlyMap<string, QuoteLineAnswer>;

/** One date tier's rule and days, as the quote offers it (`quote_versions.flex_options`, WP5). */
export interface DateTierRule {
  tier: string;
  label: string;
  summary: string;
  chooser: 'exact_date' | 'up_to_dates' | 'business_picks';
  discountBps: number;
  maxDates: number;
  windowDays: number;
  /** How far ahead, from the first bookable day, the tier's days reach. */
  horizonDays: number;
  confirmNoticeHours: number;
  popular: boolean;
  /** The days the route suggests, best first, each with its reason and, where it gave one, its part of the day. */
  days: Array<{ date: string; slot?: DiarySlot; routeReason: string }>;
}

/** What a choice is charged as: priced lines that add up to what the customer pays, and what the tier took off. */
export interface ChargedChoice {
  lines: PricedLine[];
  discountPence: number;
}

/** The tier is not one the quote offers. */
export class TierUnavailableError extends Error {
  constructor(readonly tier: string) {
    super(`the quote offers no ${tier} tier`);
    this.name = 'TierUnavailableError';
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
  /** Whether line answers are recorded at all. Without, every line stands and none can be declined. */
  readonly answersLines: boolean;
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
   * tier). Throws `TierUnavailableError` for a tier the quote does not offer.
   */
  charge(
    scope: BusinessScope,
    version: QuoteVersionView,
    choice: { accepted: readonly string[]; tier: string | null },
  ): Promise<ChargedChoice>;
}

/** The lines of a version the customer keeps, in the quote's order. */
export const keptLines = (version: QuoteVersionView, accepted: readonly string[]) =>
  version.lines.filter((line) => accepted.includes(line.lineKey));

/** The keys of the lines kept: every line not declined. */
export const acceptedKeys = (version: QuoteVersionView, declined: readonly string[]): string[] =>
  version.lines.map((line) => line.lineKey).filter((key) => !declined.includes(key));

/**
 * What the quote records today: no line answers and no tiers. Every line stands, and the customer
 * pays the approved version's price.
 */
export const currentQuoteChoices: QuoteChoices = {
  answersLines: false,
  explanationOf: () => null,
  lineAnswersOf: async () => new Map(),
  answerLines: async (_scope, { declined }) => {
    if (declined.length) throw new LinesFixedError('line answers are not recorded for this quote');
  },
  tiersOf: async () => [],
  charge: async (_scope, version, { accepted, tier }) => {
    if (tier !== null) throw new TierUnavailableError(tier);
    return { lines: pricedLinesOfQuote(keptLines(version, accepted)), discountPence: 0 };
  },
};
