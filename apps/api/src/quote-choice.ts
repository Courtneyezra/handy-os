/**
 * The customer's choice on the quote page, in order (PRD requirements 20 and 21):
 *
 *   lines   each line approved or declined. The lines kept are the job and the price; at least one is kept.
 *   tier    Pick a Day at the quote's price; Flex and Relax at their discount; Priority at its
 *           published premium on labour, from config
 *   days    Pick a Day and Priority: the day and part the customer picked. Priority's days are the
 *           diary's within its reach (the next working day, within 48 hours): offered only while
 *           the diary has one, and no other tier's for the customer to pick. Flex: the days they offered, and the
 *           route picks the first of them the diary can take. Relax: the route's days in the
 *           window, then any other day in it, soonest first; the business picks.
 *
 * The place found is held while the customer pays (a soft hold, `holdSlot`), and the deposit
 * confirms it. Whether the days keep to the tier is `checkFlexChoice` (@handy-os/domain). Nothing
 * here prices anything: what a choice costs is what `QuoteChoices.charge` says, and the deposit is
 * the money package's rule over those lines. Proved by `quote-choice.test.ts` and the journeys
 * `customer-accepts-two-of-three-lines-and-pays-deposit` and `customer-picks-flex-and-hold-confirms`
 * (packages/evals/v1).
 */
import type {
  DiarySlot,
  FlexTier,
  QuoteCheckoutRefusal,
  QuoteCheckoutRequest,
  QuoteDateTier,
  QuotePageLine,
} from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { checkFlexChoice } from '@handy-os/domain';
import { lineTotals, loadVatAccounting, paymentPlan, sumPence, type PaymentTerms } from '@handy-os/money';
import type { QuoteVersionView } from '@handy-os/quoting';
import { addDays } from '@handy-os/scheduling';
import {
  acceptedKeys,
  LinesFixedError,
  TierUnavailableError,
  type ChargedChoice,
  type DateTierRule,
  type LineAnswers,
  type QuoteChoices,
} from './quote-choices';

/** A day the diary offers, with its parts: the page's `dates`. */
export interface DiaryDate {
  day: string;
  slots: DiarySlot[];
}

/** Refused for a reason the page words to the customer. */
export class ChoiceRefused extends Error {
  constructor(readonly refusal: QuoteCheckoutRefusal) {
    super(refusal);
    this.name = 'ChoiceRefused';
  }
}

/** The quote's lines as the page shows them: each with its key and, once given, the customer's answer. */
export const linesOnPage = (version: QuoteVersionView, answers: LineAnswers): QuotePageLine[] =>
  version.lines.map((line) => ({
    key: line.lineKey,
    answer: answers.get(line.lineKey) ?? null,
    description: line.description,
    pricePence: line.linePence,
    includesMaterials: line.materialsPence > 0,
    notIncluded: wordsIn(line.notIncluded),
    category: line.category,
    assumptions: wordsIn(line.assumptions),
    // Name and quantity only: the material's cost, supplier, code and receipt stay inside.
    materials: line.materials
      .filter((material) => material.name.trim() !== '' && material.quantity > 0)
      .map((material) => ({ name: material.name.trim(), quantity: material.quantity })),
    materialsPence: line.materialsPence,
  }));

/** The non-blank words of a stored list. */
const wordsIn = (value: unknown): string[] =>
  (Array.isArray(value) ? value : []).filter(
    (item): item is string => typeof item === 'string' && item.trim() !== '',
  );

/** The keys of the lines declined in recorded answers. */
const declinedIn = (answers: LineAnswers): string[] =>
  [...answers].filter(([, answer]) => answer === 'declined').map(([key]) => key);

/**
 * The lines the customer keeps for a set of declines: refused when a key is not a line of the
 * quote, when nothing would be kept, or when the lines are answered already and differently. With
 * no answers recorded, every line may still be answered.
 */
export function keptFor(
  version: QuoteVersionView,
  declined: readonly string[],
  answers: LineAnswers,
): string[] {
  const keys = new Set(version.lines.map((line) => line.lineKey));
  const wanted = [...new Set(declined)];
  if (wanted.some((key) => !keys.has(key))) throw new ChoiceRefused('lines_fixed');
  if ([...answers].some(([key, answer]) => wanted.includes(key) !== (answer === 'declined')))
    throw new ChoiceRefused('lines_fixed');
  const kept = acceptedKeys(version, wanted);
  if (!kept.length) throw new ChoiceRefused('lines_fixed');
  return kept;
}

/** What a choice is charged as, with the tier refused as the page words it. */
export async function chargeFor(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  accepted: readonly string[],
  tier: FlexTier | null,
): Promise<ChargedChoice> {
  try {
    return await choices.charge(scope, version, { accepted, tier });
  } catch (error) {
    if (error instanceof TierUnavailableError) throw new ChoiceRefused('tier_unavailable');
    throw error;
  }
}

/** The totals of charged lines: what they come to, the VAT inside, and the deposit and balance. */
export async function totalsOf(scope: BusinessScope, lines: ChargedChoice['lines'], terms: PaymentTerms) {
  const plan = paymentPlan(lines, 'deposit_then_balance', terms);
  return {
    totalPence: sumPence(lines.map((line) => line.grossPence)),
    vatPence: lineTotals(lines, await loadVatAccounting(scope)).vatPence,
    deposit: { duePence: plan.dueOnAcceptancePence, balancePence: plan.balancePence },
  };
}

/**
 * The last day of Priority's reach where the quote offers Priority, else null: its horizon from the
 * first bookable day (within 48 hours), or the handyman's next working day where that is later (a
 * Friday's Priority is Monday). A day in it is Priority's: Pick a Day and Flex offer the customer
 * none of it, so the premium is never the dearer way to the same day.
 */
export function priorityReachEnds(
  rules: readonly DateTierRule[],
  firstDay: string,
  nextWorkingDay: string | null = null,
): string | null {
  const priority = rules.find((rule) => rule.premium);
  if (!priority) return null;
  const horizon = addDays(firstDay, priority.horizonDays - 1);
  return nextWorkingDay && nextWorkingDay > horizon ? nextWorkingDay : horizon;
}

/**
 * The days a tier offers on the page: the diary's days within the tier's reach, each with the
 * route's reason where the route suggested it. Pick a Day and Priority offer every such day; Flex
 * only the days the route suggested, best first; Relax the route's days, for the customer to see the
 * window. Past `priorityEnds`, the days the customer picks for any tier but Priority begin.
 */
export function tierDays(
  rule: DateTierRule,
  dates: readonly DiaryDate[],
  firstDay: string,
  priorityEnds: string | null = null,
): QuoteDateTier['days'] {
  const lastDay = rule.premium && priorityEnds ? priorityEnds : addDays(firstDay, rule.horizonDays - 1);
  const reserved = (day: string) =>
    !rule.premium && rule.chooser !== 'business_picks' && priorityEnds !== null && day <= priorityEnds;
  const inReach = dates.filter((date) => date.day >= firstDay && date.day <= lastDay && !reserved(date.day));
  const reasons = new Map(rule.days.map((d) => [d.date, d.routeReason]));
  if (rule.chooser === 'exact_date')
    return inReach.map((date) => ({ ...date, reason: reasons.get(date.day) ?? null }));
  const diary = new Map(inReach.map((date) => [date.day, date.slots]));
  return rule.days.flatMap((suggested) => {
    const slots = diary.get(suggested.date);
    return slots ? [{ day: suggested.date, slots, reason: suggested.routeReason }] : [];
  });
}

/**
 * The tiers as the page offers them, each priced for every line (or the lines already kept).
 * Priority is left off while the diary has no day in its reach.
 */
export async function tiersOnPage(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  accepted: readonly string[],
  dates: readonly DiaryDate[],
  firstDay: string,
  terms: PaymentTerms,
  nextWorkingDay: string | null = null,
): Promise<QuoteDateTier[]> {
  const rules = await choices.tiersOf(scope, version);
  const priorityEnds = priorityReachEnds(rules, firstDay, nextWorkingDay);
  const tiers: QuoteDateTier[] = [];
  for (const rule of rules) {
    const days = tierDays(rule, dates, firstDay, priorityEnds);
    if (rule.premium && days.length === 0) continue;
    const charged = await choices.charge(scope, version, { accepted, tier: rule.tier });
    const totals = await totalsOf(scope, charged.lines, terms);
    tiers.push({
      tier: rule.tier,
      label: rule.label,
      summary: rule.summary,
      chooser: rule.chooser,
      discountBps: rule.discountBps,
      discountLabel: rule.discountLabel,
      maxDates: rule.maxDates,
      windowDays: rule.windowDays,
      confirmNoticeHours: rule.confirmNoticeHours,
      popular: rule.popular,
      totalPence: totals.totalPence,
      discountPence: charged.discountPence,
      ...(rule.premium ? { premiumPence: charged.premiumPence, premiumLabel: rule.premiumLabel } : {}),
      depositPence: totals.deposit.duePence,
      days,
    });
  }
  return tiers;
}

/** A place to hold: a day and its part. */
export interface Place {
  day: string;
  slot: DiarySlot;
}

export interface ResolvedChoice {
  tier: FlexTier | null;
  /** The keys of the lines kept, and of those declined. */
  accepted: string[];
  declined: string[];
  charged: ChargedChoice;
  /** Where the job may be held, in the order to try: the first the diary can take is held. */
  places: Place[];
}

/** The part of a day to hold: the one the route gave, where the diary still has it, else the diary's first. */
const partOf = (slots: readonly DiarySlot[], wanted?: DiarySlot): DiarySlot =>
  wanted && slots.includes(wanted) ? wanted : slots[0]!;

/**
 * The customer's choice made concrete: the lines kept, what they are charged as, and the places to
 * try holding, in order. Refused, as the page words it, for lines that cannot be kept, a tier not
 * on offer, or days that are not the tier's.
 */
export async function resolveChoice(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  request: QuoteCheckoutRequest,
  dates: readonly DiaryDate[],
  firstDay: string,
  nextWorkingDay: string | null = null,
): Promise<ResolvedChoice> {
  const answers = await choices.lineAnswersOf(scope, version);
  const declined = [...new Set(request.declined ?? [])];
  const accepted = keptFor(version, declined, answers);
  const rules = await choices.tiersOf(scope, version);
  // A request that names no tier, on a quote that offers them, is Pick a Day: a day at the full price.
  const rule = request.tier
    ? rules.find((r) => r.tier === request.tier)
    : rules.find((r) => r.chooser === 'exact_date' && r.discountBps === 0 && !r.premium);
  if (request.tier && !rule) throw new ChoiceRefused('tier_unavailable');
  const tier = rule?.tier ?? null;
  const charged = await chargeFor(scope, choices, version, accepted, tier);

  const priorityEnds = priorityReachEnds(rules, firstDay, nextWorkingDay);
  const offered = rule ? tierDays(rule, dates, firstDay, priorityEnds) : [];
  if (rule) {
    const days =
      rule.chooser === 'exact_date'
        ? request.day
          ? [request.day]
          : []
        : rule.chooser === 'up_to_dates'
          ? (request.days ?? [])
          : [...(request.days ?? []), ...(request.day ? [request.day] : [])];
    // Priority's reach runs to the next working day where that is past its horizon.
    const reach =
      rule.premium && priorityEnds
        ? { ...rule, horizonDays: (Date.parse(priorityEnds) - Date.parse(firstDay)) / 86_400_000 + 1 }
        : rule;
    const check = checkFlexChoice(
      reach,
      { tier: rule.tier, dates: days },
      offered.map((d) => d.day),
      firstDay,
    );
    if (!check.ok) throw new ChoiceRefused('tier_unavailable');
  }

  let places: Place[];
  if (!rule || rule.chooser === 'exact_date') {
    if (!request.day || !request.slot) throw new ChoiceRefused('tier_unavailable');
    places = [{ day: request.day, slot: request.slot }];
  } else {
    const suggested = new Map(rule.days.map((d) => [d.date, d.slot]));
    if (rule.chooser === 'up_to_dates') {
      const chosen = new Set(request.days);
      // The route picks: the customer's days in the order it ranks them.
      places = offered
        .filter((o) => chosen.has(o.day))
        .map((o) => ({ day: o.day, slot: partOf(o.slots, suggested.get(o.day)) }));
    } else {
      // The business picks: the route's days first, then any other day the window has, soonest first.
      const lastDay = addDays(firstDay, rule.windowDays - 1);
      const rest = dates.filter(
        (d) => d.day >= firstDay && d.day <= lastDay && !offered.some((o) => o.day === d.day),
      );
      places = [...offered, ...rest.map((d) => ({ ...d, reason: null }))].map((o) => ({
        day: o.day,
        slot: partOf(o.slots, suggested.get(o.day)),
      }));
      if (!places.length) throw new ChoiceRefused('slot_unavailable');
    }
  }
  return { tier, accepted, declined, charged, places };
}

/** The recorded answers, or none: what the page reads to say whether lines can still be declined. */
export async function answersOf(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
): Promise<{ answers: LineAnswers; answerable: boolean; accepted: string[] }> {
  const answers = await choices.lineAnswersOf(scope, version);
  return {
    answers,
    answerable: version.lines.some((line) => !answers.has(line.lineKey)),
    accepted: acceptedKeys(version, declinedIn(answers)),
  };
}

/** Record the answers as the choice made them: a `LinesFixedError` is the page's `lines_fixed`. */
export async function recordAnswers(
  scope: BusinessScope,
  choices: QuoteChoices,
  input: Parameters<QuoteChoices['answerLines']>[1],
): Promise<void> {
  try {
    await choices.answerLines(scope, input);
  } catch (error) {
    if (error instanceof LinesFixedError) throw new ChoiceRefused('lines_fixed');
    throw error;
  }
}
