import { CommercialEnvelopeError } from '@handy-os/domain';
import { CommercialScopeError, isInstantFeeLine } from '@handy-os/quoting';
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
 *   options the priced service options added, each at the business's one price for it on the work
 *           kept at the tier (`priceServiceOptions`, @handy-os/quoting), charged after the tier
 *
 * The place found is held while the customer pays (a soft hold, `holdSlot`), and the deposit
 * confirms it. Whether the days keep to the tier is `checkFlexChoice` (@handy-os/domain). Nothing
 * here prices anything: what a choice costs is what `QuoteChoices.charge` says, and the deposit is
 * the money package's rule over those lines. Proved by `quote-choice.test.ts` and the journeys
 * `customer-accepts-two-of-three-lines-and-pays-deposit` and `customer-books-handy-ai-into-the-pool`
 * (packages/evals/v1).
 */
import type {
  DiarySlot,
  FlexTier,
  PricedLine,
  QuoteCheckoutRefusal,
  QuoteCheckoutRequest,
  QuoteDateTier,
  QuotePageLine,
  ServiceOption,
} from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { checkFlexChoice } from '@handy-os/domain';
import {
  lineTotals,
  loadVatAccounting,
  paymentPlan,
  pricedLinesOfQuote,
  sumPence,
  type PaymentTerms,
} from '@handy-os/money';
import {
  addServiceOptionLines,
  customerContribution,
  quotePaymentTerms,
  QuoteEconomicsError,
  type EconomicsGift,
  type EconomicsCommitment,
  type EconomicsLine,
  isServiceOptionLine,
  priceServiceOptions,
  priorityReachEnds,
  QuoteLinesFixedError,
  serviceOptionOfLine,
  serviceOptionQuotedLines,
  serviceOptionsOffered,
  serviceOptionVatRateBps,
  ServiceOptionUnavailableError,
  type PricedServiceOption,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { addDays } from '@handy-os/scheduling';
import {
  acceptedKeys,
  DayUnpricedError,
  keptLines,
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
    ...optionOf(line),
    key: line.lineKey,
    answer: answers.get(line.lineKey) ?? null,
    description: line.description,
    pricePence: line.linePence,
    includesMaterials: line.materialsPence > 0,
    notIncluded: wordsIn(line.notIncluded),
    category: line.category,
    steps: wordsIn(line.scopeSteps),
    assumptions: wordsIn(line.assumptions),
    // Name and quantity only: the material's cost, supplier, code and receipt stay inside. An
    // allowance says it is an estimate, and one the customer supplies says so.
    materials: line.materials
      .filter((material) => material.name.trim() !== '' && material.quantity > 0)
      .map((material) => ({
        name: material.name.trim(),
        quantity: material.quantity,
        ...(material.estimate ? { estimate: true } : {}),
        ...(material.customerSupplies ? { customerSupplies: true } : {}),
      })),
    // The page shows a labour figure beside this one on every line: the rest of the line's price.
    // The line's own stored labour stays inside.
    materialsPence: line.materialsPence,
  }));

/** The service option a line is, for the page to show it as one. */
const optionOf = (line: QuoteVersionView['lines'][number]): Pick<QuotePageLine, 'serviceOption'> => {
  const option = serviceOptionOfLine(line);
  return option ? { serviceOption: option } : {};
};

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

/** The service options already lines of the version: chosen with the customer's answers. */
export const recordedOptions = (version: QuoteVersionView): ServiceOption[] =>
  version.lines.flatMap((line) => {
    const option = serviceOptionOfLine(line);
    return option ? [option] : [];
  });

/**
 * The service options a choice adds to the version: those named, while none is chosen yet. Once
 * they are lines, a choice names the same ones, or it is refused as the lines are (`lines_fixed`),
 * and adds nothing.
 */
export function optionsToAdd(version: QuoteVersionView, named: readonly ServiceOption[]): ServiceOption[] {
  const recorded = recordedOptions(version);
  const wanted = [...new Set(named)];
  if (!recorded.length) return wanted;
  if (wanted.length !== recorded.length || wanted.some((option) => !recorded.includes(option)))
    throw new ChoiceRefused('lines_fixed');
  return [];
}

/** The work's own lines kept: what a service option is added to. */
const keptWork = (version: QuoteVersionView, accepted: readonly string[]) =>
  keptLines(version, accepted).filter((line) => !isServiceOptionLine(line));

/** The options a choice adds, each priced on the work it charges, with the lines they are charged as. */
export interface ChargedOptions {
  priced: PricedServiceOption[];
  lines: PricedLine[];
}

/**
 * The options named, priced on what the work kept comes to as charged (`workLines`, at the tier),
 * and charged at the work's VAT rate. Refused as `option_unavailable` for one the quote does not
 * offer. Nothing about the customer goes in: the same work and options are the same price for anyone.
 */
export async function chargeOptions(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
  workLines: readonly PricedLine[],
  options: readonly ServiceOption[],
): Promise<ChargedOptions> {
  if (!options.length) return { priced: [], lines: [] };
  // An option is priced on the work: never on the fast-track or fixed-price guarantee's own line.
  const workPence = sumPence(
    workLines.filter((line) => !isInstantFeeLine(line)).map((line) => line.grossPence),
  );
  let priced: PricedServiceOption[];
  try {
    priced = priceServiceOptions(await serviceOptionsOffered(scope, version), options, workPence);
  } catch (error) {
    if (error instanceof ServiceOptionUnavailableError) throw new ChoiceRefused('option_unavailable');
    throw error;
  }
  const vatRateBps = serviceOptionVatRateBps(keptWork(version, accepted));
  return { priced, lines: pricedLinesOfQuote(serviceOptionQuotedLines(priced, vatRateBps)) };
}

/** The time the options named add to the visit, booked with the work. Refused as `option_unavailable` for one not on offer. */
export async function optionMinutes(
  scope: BusinessScope,
  version: QuoteVersionView,
  options: readonly ServiceOption[],
): Promise<number> {
  if (!options.length) return 0;
  const offered = await serviceOptionsOffered(scope, version);
  let minutes = 0;
  for (const option of options) {
    const found = offered.find((o) => o.option === option);
    if (!found) throw new ChoiceRefused('option_unavailable');
    minutes += found.minutes;
  }
  return minutes;
}

/**
 * Make the options a choice adds lines of the version, with the answers it was given with: the
 * price writer prices them again on the same work, so they are the lines the checkout charged.
 */
export async function recordOptions(
  scope: BusinessScope,
  version: QuoteVersionView,
  options: readonly PricedServiceOption[],
  by: Parameters<QuoteChoices['answerLines']>[1]['by'],
): Promise<void> {
  if (!options.length) return;
  try {
    const written = await addServiceOptionLines(scope, {
      versionId: version.id,
      options: options.map((option) => option.option),
      workPence: options[0]!.workPence,
      by,
    });
    if (written.some((option, i) => option.pricePence !== options[i]?.pricePence))
      throw new ChoiceRefused('quote_changed');
  } catch (error) {
    if (error instanceof QuoteLinesFixedError) throw new ChoiceRefused('lines_fixed');
    if (error instanceof ServiceOptionUnavailableError) throw new ChoiceRefused('option_unavailable');
    throw error;
  }
}

/** What a choice is charged as, with the tier refused as the page words it. */
export async function chargeFor(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  accepted: readonly string[],
  tier: FlexTier | null,
  day: string | null = null,
): Promise<ChargedChoice> {
  try {
    return await choices.charge(scope, version, { accepted, tier, day });
  } catch (error) {
    if (error instanceof CommercialScopeError || error instanceof CommercialEnvelopeError)
      throw new ChoiceRefused('scope_requote_needed');
    if (error instanceof TierUnavailableError) throw new ChoiceRefused('tier_unavailable');
    // A banded Pick a Day day the version holds no band for: the day is no longer on offer.
    if (error instanceof DayUnpricedError) throw new ChoiceRefused('slot_unavailable');
    throw error;
  }
}

export function optionEconomicsLines(
  options: readonly PricedServiceOption[],
  vatRateBps: number,
): EconomicsLine[] {
  return options.map((option) => ({
    category: 'other',
    minutes: option.minutes,
    materials: [],
    labourPence: option.pricePence,
    materialsPence: 0,
    adjustmentPence: 0,
    vatRateBps,
  }));
}

/** The totals of charged lines: what they come to, the VAT inside, and the deposit and balance. */
export async function totalsOf(
  scope: BusinessScope,
  lines: ChargedChoice['lines'],
  terms: PaymentTerms,
  economics: {
    version: QuoteVersionView;
    accepted: readonly string[];
    options?: readonly PricedServiceOption[];
    routeBandPence?: number;
    gift?: EconomicsGift | null;
    historical?: boolean;
    commitment?: EconomicsCommitment | null;
  },
) {
  terms = await quotePaymentTerms(scope, economics.version.pricing);
  for (const paymentOption of economics.historical
    ? []
    : economics.commitment
      ? [economics.commitment.paymentOption]
      : (['deposit_then_balance', 'pay_in_full'] as const))
    await customerContribution(scope, economics.version, economics.accepted, lines, {
      paymentOption,
      commitment: economics.commitment,
      routeBandPence: economics.routeBandPence,
      gift: economics.gift,
      extraLines: optionEconomicsLines(
        economics.options ?? [],
        serviceOptionVatRateBps(
          economics.version.lines.filter((line) => economics.accepted.includes(line.lineKey)),
        ),
      ),
    });
  const plan = paymentPlan(lines, 'deposit_then_balance', terms);
  const full = paymentPlan(lines, 'pay_in_full', terms);
  return {
    payInFull: { duePence: full.dueOnAcceptancePence, discountPence: full.discountPence },
    totalPence: sumPence(lines.map((line) => line.grossPence)),
    vatPence: lineTotals(lines, await loadVatAccounting(scope)).vatPence,
    deposit: { duePence: plan.dueOnAcceptancePence, balancePence: plan.balancePence },
  };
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
  if (rule.chooser === 'exact_date' && rule.routeBands) {
    // Pick a Day's route bands: a day is offered only with the band the version holds for it.
    const bands = new Map(rule.days.flatMap((d) => (d.band ? [[d.date, d.band] as const] : [])));
    return inReach.flatMap((date) => {
      const band = bands.get(date.day);
      return band ? [{ ...date, reason: reasons.get(date.day) ?? null, band }] : [];
    });
  }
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
 * The service options added are priced on that tier's work.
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
  options: readonly ServiceOption[] = [],
): Promise<QuoteDateTier[]> {
  const rules = await choices.tiersOf(scope, version);
  const priorityEnds = priorityReachEnds(rules, firstDay, nextWorkingDay);
  const tiers: QuoteDateTier[] = [];
  for (const rule of rules) {
    const days = tierDays(rule, dates, firstDay, priorityEnds);
    if (rule.premium && days.length === 0) continue;
    const charged = await choices.charge(scope, version, { accepted, tier: rule.tier });
    const added = await chargeOptions(scope, version, accepted, charged.lines, options);
    let totals;
    try {
      totals = await totalsOf(scope, [...charged.lines, ...added.lines], terms, {
        version,
        accepted,
        options: added.priced,
        routeBandPence: charged.routeBandPence,
      });
    } catch (error) {
      if (error instanceof QuoteEconomicsError) continue;
      throw error;
    }
    const pricedDays: QuoteDateTier['days'] = [];
    for (const day of days) {
      if (rule.tier !== 'pick_a_day' || !day.band?.pence) {
        pricedDays.push({ ...day, totalPence: totals.totalPence });
        continue;
      }
      try {
        const work = await chargeFor(scope, choices, version, accepted, rule.tier, day.day);
        const extra = await chargeOptions(scope, version, accepted, work.lines, options);
        const price = await totalsOf(scope, [...work.lines, ...extra.lines], terms, {
          version,
          accepted,
          options: extra.priced,
          routeBandPence: work.routeBandPence,
        });
        pricedDays.push({ ...day, totalPence: price.totalPence });
      } catch (error) {
        if (error instanceof QuoteEconomicsError) continue;
        throw error;
      }
    }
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
      ...(charged.fastTrackPence ? { fastTrackPence: charged.fastTrackPence } : {}),
      ...(charged.fixedPriceCoverPence ? { fixedPriceCoverPence: charged.fixedPriceCoverPence } : {}),
      payInFull: totals.payInFull,
      depositPence: totals.deposit.duePence,
      serviceOptions: added.priced.map(({ option, pricePence }) => ({ option, pricePence })),
      days: pricedDays,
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
  /** What it is charged as: the work at the tier, then the service options it adds. */
  charged: ChargedChoice;
  /** The service options it adds to the version, priced as charged. Empty once they are lines. */
  options: PricedServiceOption[];
  /** Where the job may be held, in the order to try: the first the diary can take is held. */
  places: Place[];
}

/** The part of a day to hold: the one the route gave, where the diary still has it, else the diary's first. */
const partOf = (slots: readonly DiarySlot[], wanted?: DiarySlot): DiarySlot =>
  wanted && slots.includes(wanted) ? wanted : slots[0]!;

/**
 * What a choice is charged, before any day is resolved: the lines kept (refused as `lines_fixed` for a
 * key the version does not have, or one against her recorded answers), the tier (Pick a Day at the
 * full price when none is named), and the charged lines with the service options added. The checkout
 * charges exactly these lines, and the picks view prices an offer on the kept jobs with them.
 */
export async function chargeChoice(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  request: Pick<QuoteCheckoutRequest, 'declined' | 'tier' | 'day' | 'options'>,
) {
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
  const work = await chargeFor(
    scope,
    choices,
    version,
    accepted,
    tier,
    tier === 'pick_a_day' ? (request.day ?? null) : null,
  );
  const added = await chargeOptions(
    scope,
    version,
    accepted,
    work.lines,
    optionsToAdd(version, request.options ?? []),
  );
  const charged = { ...work, lines: [...work.lines, ...added.lines] };
  return { declined, accepted, rules, rule, tier, charged, added };
}

/**
 * What booking charged lines comes to, and the deposit the checkout takes for them: the same payment
 * plan, on the version's own terms, that the checkout's economics check hands it.
 */
export async function chargedDue(
  scope: BusinessScope,
  version: QuoteVersionView,
  lines: readonly PricedLine[],
): Promise<{ totalPence: number; depositPence: number }> {
  const terms = await quotePaymentTerms(scope, version.pricing);
  return {
    totalPence: sumPence(lines.map((line) => line.grossPence)),
    depositPence: paymentPlan([...lines], 'deposit_then_balance', terms).dueOnAcceptancePence,
  };
}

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
  const { declined, accepted, rules, rule, tier, charged, added } = await chargeChoice(
    scope,
    choices,
    version,
    request,
  );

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
  return { tier, accepted, declined, charged, options: added.priced, places };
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
    if (error instanceof CommercialScopeError || error instanceof CommercialEnvelopeError)
      throw new ChoiceRefused('scope_requote_needed');
    if (error instanceof LinesFixedError) throw new ChoiceRefused('lines_fixed');
    throw error;
  }
}
