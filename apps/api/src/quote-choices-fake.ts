/**
 * A stand-in for the quote's own records of the customer's choices, for tests and the browser lane
 * only, until WP5's are on main: line answers kept in memory, answered once, as WP7's
 * `decideQuoteLines` will keep them in WP5's `quote_lines.status`; and the date tiers of WP5's
 * `flex-tiers.json`, priced as its `flexTierPrices` prices them (the discount on the whole price,
 * rounded to the pound; Pick a Day at the quote's own price). It is never wired into production.
 */
import type { QuoteLineAnswer } from '@handy-os/contracts';
import { allocate, pricedLinesOfQuote, sumPence } from '@handy-os/money';
import {
  keptLines,
  LinesFixedError,
  TierUnavailableError,
  type DateTierRule,
  type QuoteChoices,
} from './quote-choices';

/** WP5's three tiers (`packages/quoting/flex-tiers.json` on its branch), with no days. */
export const WP5_TIERS: ReadonlyArray<Omit<DateTierRule, 'days'>> = [
  {
    tier: 'pick_a_day',
    label: 'Pick a Day',
    summary: 'Pick the exact date',
    chooser: 'exact_date',
    discountBps: 0,
    maxDates: 1,
    windowDays: 1,
    horizonDays: 14,
    confirmNoticeHours: 0,
    popular: false,
  },
  {
    tier: 'flex',
    label: 'Flex',
    summary: 'Up to 3 dates within 7 days',
    chooser: 'up_to_dates',
    discountBps: 1000,
    maxDates: 3,
    windowDays: 7,
    horizonDays: 7,
    confirmNoticeHours: 0,
    popular: true,
  },
  {
    tier: 'relax',
    label: 'Relax',
    summary: 'Any 14-day window, we pick the day',
    chooser: 'business_picks',
    discountBps: 1500,
    maxDates: 1,
    windowDays: 14,
    horizonDays: 14,
    confirmNoticeHours: 24,
    popular: false,
  },
];

export interface FakeQuoteChoicesOptions {
  /** The days the route suggests for each tier, best first, or how to read them when asked. A tier given none offers no suggested day. */
  days?:
    Partial<Record<string, DateTierRule['days']>> | (() => Partial<Record<string, DateTierRule['days']>>);
  explanation?: string;
}

export function createFakeQuoteChoices(options: FakeQuoteChoicesOptions = {}): QuoteChoices & {
  answers: Map<string, Map<string, QuoteLineAnswer>>;
} {
  const answers = new Map<string, Map<string, QuoteLineAnswer>>();
  const tiers = (): DateTierRule[] => {
    const days = typeof options.days === 'function' ? options.days() : options.days;
    return WP5_TIERS.map((rule) => ({ ...rule, days: [...(days?.[rule.tier] ?? [])] }));
  };
  return {
    answers,
    answersLines: true,
    explanationOf: () => options.explanation ?? null,
    lineAnswersOf: async (_scope, version) => new Map(answers.get(version.id) ?? []),
    answerLines: async (_scope, { version, declined }) => {
      const wanted = new Map<string, QuoteLineAnswer>(
        version.lines.map((line) => [
          line.lineKey,
          declined.includes(line.lineKey) ? 'declined' : 'accepted',
        ]),
      );
      if (declined.some((key) => !wanted.has(key))) throw new LinesFixedError('the quote has no such line');
      if (![...wanted.values()].includes('accepted')) throw new LinesFixedError('no line would be kept');
      const recorded = answers.get(version.id);
      if (recorded) {
        if ([...wanted].some(([key, answer]) => recorded.get(key) !== answer))
          throw new LinesFixedError('the lines are answered already');
        return;
      }
      answers.set(version.id, wanted);
    },
    tiersOf: async () => tiers(),
    charge: async (_scope, version, { accepted, tier }) => {
      const lines = pricedLinesOfQuote(keptLines(version, accepted));
      const rule = tier === null ? null : tiers().find((t) => t.tier === tier);
      if (tier !== null && !rule) throw new TierUnavailableError(tier);
      const base = sumPence(lines.map((line) => line.grossPence));
      if (!rule || rule.discountBps === 0 || base === 0) return { lines, discountPence: 0 };
      const discounted = Math.round((base * (10_000 - rule.discountBps)) / 10_000);
      const discountPence = base - Math.round(discounted / 100) * 100;
      const off = allocate(
        discountPence,
        lines.map((line) => line.grossPence),
      );
      return {
        lines: lines.map((line, i) => ({ ...line, grossPence: line.grossPence - off[i]! })),
        discountPence,
      };
    },
  };
}
