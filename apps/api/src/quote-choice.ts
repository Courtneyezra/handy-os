import { CommercialEnvelopeError } from '@handy-os/domain';
import {
  CommercialScopeError,
  isEveningFeeLine,
  isInstantFeeLine,
  refuseUnderFloorLoneDate,
  letUsPickCost,
} from '@handy-os/quoting';
/**
 * The customer's choice on the quote page, in order (PRD requirements 20 and 21):
 *
 *   lines   each line approved or declined. The lines kept are the job and the price; at least one is kept.
 *   tier    Pick a Day at the quote's price; Flex and Relax at their discount; Priority at its
 *           published premium on labour, from config
 *   days    Pick a Day and Priority: the day and part the customer picked. Priority's days are the
 *           diary's within its reach (the next working day, within 48 hours): offered only while
 *           the diary has one, and no other tier's for the customer to pick. On Handy's price under
 *           customer picks, Priority takes no day (one sent is refused): every open place in its
 *           reach is tried, soonest first. Flex: the days they offered, and the route picks the
 *           first of them the diary can take. Relax: the route's days in the window, then any
 *           other day in it, soonest first; the business picks.
 *   options the priced service options added, each at the business's one price for it on the work
 *           kept at the tier (`priceServiceOptions`, @handy-os/quoting), charged after the tier
 *
 * The place found is held while the customer pays (a soft hold, `holdSlot`), and the deposit
 * confirms it. Whether the days keep to the tier is `checkFlexChoice` (@handy-os/domain). Nothing
 * here prices anything: what a choice costs is what `QuoteChoices.charge` says, and the deposit is
 * the money package's rule over those lines. Proved by `quote-choice.test.ts` and the journeys
 * `customer-accepts-two-of-three-lines-and-pays-deposit` and `customer-picks-flex-and-hold-confirms`
 * (packages/evals/v1).
 */
import {
  arrivalWindowStartsIn,
  type ArrivalTold,
  type ArrivalWindowStart,
  type DiarySlot,
  type FlexTier,
  type PricedLine,
  type QuoteCheckoutPrice,
  type SavedCheckoutPrice,
  type QuoteCheckoutRefusal,
  type QuoteCheckoutRequest,
  type QuoteDateTier,
  type QuotePageLine,
  type ServiceOption,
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
  daytimeOnly,
  flexOptionsOf,
  priorityPlaces,
  priorityReachEnds,
  tierDays,
  QuoteLinesFixedError,
  quoteAsPicked,
  serviceOptionOfLine,
  serviceOptionQuotedLines,
  serviceOptionsOffered,
  serviceOptionVatRateBps,
  steppedCharge,
  GiftOnLoneDateError,
  ServiceOptionUnavailableError,
  type PricedServiceOption,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { addDays, priorityWithheldOn } from '@handy-os/scheduling';
import { datesForTier } from '@handy-os/orchestration';
import {
  acceptedKeys,
  DayUnpricedError,
  keptLines,
  LinesFixedError,
  TierUnavailableError,
  type ChargedChoice,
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

/**
 * The quote's lines as the page shows them: each with its key and, once given, the customer's answer.
 * While an either-or pair is unanswered both of its options show, one after the other; answered, only
 * the option the customer kept does.
 */
export const linesOnPage = (version: QuoteVersionView, answers: LineAnswers): QuotePageLine[] =>
  version.lines.flatMap((line) => {
    const option = answers.has(line.lineKey)
      ? undefined
      : version.alternatives.find((other) => other.eitherOr === line.eitherOr);
    if (!option) return [lineOnPage(line, answers.get(line.lineKey) ?? null)];
    const group = option.eitherOr!;
    return [
      { ...lineOnPage(line, null), eitherOr: { group, counted: true } },
      { ...lineOnPage(option, null), eitherOr: { group, counted: false } },
    ];
  });

const lineOnPage = (
  line: QuoteVersionView['lines'][number],
  answer: QuotePageLine['answer'],
): QuotePageLine => ({
  ...optionOf(line),
  key: line.lineKey,
  answer,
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
});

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

/** The first offered option of each either-or pair the customer has answered with the other one. */
export const declinedOptions = (version: QuoteVersionView): string[] =>
  version.alternatives
    .filter((option) => option.status === 'declined' && option.lineKey === option.eitherOr)
    .map((option) => option.lineKey);

/**
 * The quote as picked for a set of declines, and the keys of the lines kept on it: leaving out the
 * counted option of an either-or pair keeps the other. Refused when a key is not a line of the quote,
 * when both options of a pair or nothing at all would be kept, or when the lines are answered already
 * and differently, which includes not naming a first offered option the customer declined: a page
 * still offering it must not be charged for the other. With no answers recorded, every line may still
 * be answered.
 */
export async function pickedFor(
  scope: BusinessScope,
  version: QuoteVersionView,
  declined: readonly string[],
  answers: LineAnswers,
): Promise<{ version: QuoteVersionView; accepted: string[] }> {
  const keys = new Set([...version.lines, ...version.alternatives].map((line) => line.lineKey));
  const wanted = [...new Set(declined)];
  if (wanted.some((key) => !keys.has(key))) throw new ChoiceRefused('lines_fixed');
  if (
    [...answers].some(([key, answer]) => wanted.includes(key) !== (answer === 'declined')) ||
    declinedOptions(version).some((key) => !wanted.includes(key))
  )
    throw new ChoiceRefused('lines_fixed');
  const picked = await quoteAsPicked(scope, version, wanted);
  if (!picked) throw new ChoiceRefused('lines_fixed');
  const accepted = acceptedKeys(picked, wanted);
  if (!accepted.length) throw new ChoiceRefused('lines_fixed');
  return { version: picked, accepted };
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
  // An option is priced on the work: never on the fast-track line, nor the retired guarantee's on a quote paid with it.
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
  slot: DiarySlot | null = null,
  gift: EconomicsGift | null = null,
): Promise<ChargedChoice> {
  try {
    return await choices.charge(scope, version, { accepted, tier, day, slot, gift });
  } catch (error) {
    if (error instanceof CommercialScopeError || error instanceof CommercialEnvelopeError)
      throw new ChoiceRefused('scope_requote_needed');
    if (error instanceof TierUnavailableError) throw new ChoiceRefused('tier_unavailable');
    // A banded Pick a Day day the version holds no band for: the day is no longer on offer.
    if (error instanceof DayUnpricedError) throw new ChoiceRefused('slot_unavailable');
    if (error instanceof GiftOnLoneDateError) throw new ChoiceRefused('gift_unavailable');
    throw error;
  }
}

/**
 * A choice's charge with the £50 step taken once (`steppedCharge`) on the work, the extras and the
 * fees that belong to the visit by day, so the extras are in the total the step looks at. The evening
 * fee is not: it is added after the step, so Evening is the daytime price plus the fee.
 */
export async function stepWhole(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
  work: ChargedChoice,
  added: ChargedOptions,
  context: { gift?: EconomicsGift | null; commitment?: EconomicsCommitment | null; probe?: boolean } = {},
): Promise<{ lines: PricedLine[]; stepPence: number; letUsPick?: ChargedChoice['letUsPick'] }> {
  // A Let us pick is costed on the work as sold, the options chosen included.
  const letUsPick =
    work.letUsPick && added.priced.length
      ? ((await letUsPickCost(
          scope,
          version,
          work.letUsPick.workLines,
          context.gift ?? null,
          added.priced,
        )) ?? work.letUsPick)
      : work.letUsPick;
  // The evening's fee is added after the step, so the step rounds the daytime price and is judged on
  // the daytime charge and costs, exactly as the same visit by day: Evening is never left unstepped
  // because of its own pay. The fee and the handyman's pay for it are checked on the final charge when the
  // checkout judges the price it writes.
  const evening = work.lines.filter(isEveningFeeLine);
  const daytime = work.lines.filter((line) => !isEveningFeeLine(line));
  const stepped = await steppedCharge(
    scope,
    version,
    accepted,
    [...daytime, ...added.lines],
    work.workCount,
    {
      routeBandPence: work.routeBandPence,
      letUsPick,
      flexible: work.flexible,
      ...context,
      extraLines: optionEconomicsLines(
        added.priced,
        serviceOptionVatRateBps(version.lines.filter((line) => accepted.includes(line.lineKey))),
      ),
    },
  );
  return { lines: [...stepped.lines, ...evening], stepPence: stepped.stepPence, letUsPick };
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
    letUsPick?: ChargedChoice['letUsPick'];
    gift?: EconomicsGift | null;
    historical?: boolean;
    commitment?: EconomicsCommitment | null;
    /** Only asking whether the choice would pass: no record is made of a committed price honoured. */
    probe?: boolean;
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
      probe: economics.probe,
      routeBandPence: economics.routeBandPence,
      letUsPick: economics.letUsPick,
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

/** What a gift or a payment in progress adds to a choice, as `/price` and checkout judge it. */
type ChoiceContext = {
  gift?: EconomicsGift | null;
  commitment?: EconomicsCommitment | null;
  /** No handyman is named on the job (Handy's price), so Priority offers no Evening: it needs a named one. */
  unnamed?: boolean;
  /** The days a team day adds on Handy's price (`teamDiaryDates`), which only Pick a Day offers. */
  teamDates?: readonly DiaryDate[];
};

/**
 * Whether the contribution floor takes an Evening at a tier (on an exact day for Pick a Day, whose
 * route band is that day's), judged on the whole charge as checkout judges it: the fee and its pay are
 * in it, which the daytime price passing does not show. A price already committed to the customer
 * keeps its evening, as at checkout, and this question leaves no record of that.
 */
async function eveningFits(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  accepted: readonly string[],
  tier: FlexTier | null,
  day: string | null,
  options: readonly ServiceOption[],
  terms: PaymentTerms,
  context: ChoiceContext,
): Promise<boolean> {
  try {
    const work = await chargeFor(scope, choices, version, accepted, tier, day, 'evening', context.gift);
    const added = await chargeOptions(scope, version, accepted, work.lines, options);
    const whole = await stepWhole(scope, version, accepted, work, added, { ...context, probe: true });
    await totalsOf(scope, whole.lines, terms, {
      version,
      accepted,
      options: added.priced,
      routeBandPence: work.routeBandPence + (work.eveningPence ?? 0),
      probe: true,
      ...context,
    });
    return true;
  } catch (error) {
    if (!(error instanceof QuoteEconomicsError || error instanceof ChoiceRefused)) throw error;
    return false;
  }
}

/**
 * Takes the Evening off each day of a tier whose evening charge the contribution floor would refuse, so
 * the page never advertises an evening the price or checkout then turns down. A day left with no part
 * is dropped. Days alike in their route band share one reading.
 */
async function bookableEvenings(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  accepted: readonly string[],
  rule: { tier: FlexTier; chooser: string },
  days: QuoteDateTier['days'],
  options: readonly ServiceOption[],
  terms: PaymentTerms,
  context: ChoiceContext,
): Promise<QuoteDateTier['days']> {
  const known = new Map<string, boolean>();
  const kept: QuoteDateTier['days'] = [];
  for (const day of days) {
    if (!day.slots.includes('evening')) {
      kept.push(day);
      continue;
    }
    // Pick a Day's banded days are priced on their own day; every other evening on the tier's one charge.
    const banded = rule.tier === 'pick_a_day' && !!day.band?.pence;
    const key = banded ? `${day.band!.kind}:${day.band!.pence}` : '';
    let fits = known.get(key);
    if (fits === undefined) {
      fits = await eveningFits(
        scope,
        choices,
        version,
        accepted,
        rule.tier,
        banded ? day.day : null,
        options,
        terms,
        context,
      );
      known.set(key, fits);
    }
    if (fits) {
      kept.push(day);
      continue;
    }
    const slots = day.slots.filter((slot) => slot !== 'evening');
    if (slots.length) kept.push({ ...day, slots });
  }
  return kept;
}

/**
 * The diary's dates as a customer can book them: an Evening stays only where the page offers it, so
 * the dates, the tiers and the promise that needs an evening to keep it all agree. With tiers it is
 * the evenings they sell; with none, the one untiered charge is judged.
 */
export async function bookableDates(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  accepted: readonly string[],
  dates: readonly DiaryDate[],
  tiers: readonly QuoteDateTier[],
  terms: PaymentTerms,
  options: readonly ServiceOption[] = [],
  context: ChoiceContext = {},
): Promise<DiaryDate[]> {
  if (!dates.some((date) => date.slots.includes('evening'))) return [...dates];
  const sold = new Set(
    tiers.flatMap((tier) => tier.days.filter((d) => d.slots.includes('evening')).map((d) => d.day)),
  );
  const untiered = (await choices.tiersOf(scope, version)).length === 0;
  const fits =
    untiered && (await eveningFits(scope, choices, version, accepted, null, null, options, terms, context));
  return dates.flatMap((date) => {
    if (!date.slots.includes('evening') || (untiered ? fits : sold.has(date.day))) return [date];
    const slots = date.slots.filter((slot) => slot !== 'evening');
    return slots.length ? [{ ...date, slots }] : [];
  });
}

/**
 * The tiers as the page offers them, each priced for every line (or the lines already kept).
 * Priority is left off while the diary has no day in its reach and `today` is false: on Handy's
 * price it is also what today is sold at (`picksToday`), which no tier's days hold.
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
  today = false,
  context: ChoiceContext = {},
): Promise<QuoteDateTier[]> {
  const rules = await choices.tiersOf(scope, version);
  const priorityEnds = priorityReachEnds(rules, firstDay, nextWorkingDay);
  // Withheld, its days stay out of the cheaper tiers: the work cannot be promised that soon.
  const withheld = await priorityWithheldOn(
    scope,
    version.lines.filter((line) => accepted.includes(line.lineKey)),
  );
  const tiers: QuoteDateTier[] = [];
  for (const rule of rules) {
    // Priority withheld is not priced at all.
    if (rule.premium && withheld) continue;
    const offered = tierDays(
      rule,
      datesForTier(rule.tier, dates, context.teamDates ?? []),
      firstDay,
      priorityEnds,
    );
    const days = await bookableEvenings(
      scope,
      choices,
      version,
      accepted,
      rule,
      rule.premium && context.unnamed
        ? offered.flatMap((d) => {
            const slots = d.slots.filter((slot) => slot !== 'evening');
            return slots.length ? [{ ...d, slots }] : [];
          })
        : offered,
      options,
      terms,
      context,
    );
    if (rule.premium && days.length === 0 && !today) continue;
    const charged = await choices.charge(scope, version, { accepted, tier: rule.tier, gift: context.gift });
    const added = await chargeOptions(scope, version, accepted, charged.lines, options);
    // The gift is part of what a Let us pick costs, so both cost checks below see it; other tiers are as on main.
    const giftCosted = charged.letUsPick ? { gift: context.gift } : {};
    const whole = await stepWhole(scope, version, accepted, charged, added, giftCosted);
    let stepPence = whole.stepPence;
    let totals: Awaited<ReturnType<typeof totalsOf>>;
    try {
      totals = await totalsOf(scope, whole.lines, terms, {
        version,
        accepted,
        options: added.priced,
        routeBandPence: charged.routeBandPence,
        letUsPick: whole.letUsPick,
        ...giftCosted,
      });
    } catch (error) {
      if (error instanceof QuoteEconomicsError) continue;
      throw error;
    }
    const pricedDays: QuoteDateTier['days'] = [];
    // What a day with a route band costs in all, for the tier to read as its cheapest bookable day.
    const bandedTotals = new Map<
      string,
      { totals: typeof totals; stepPence: number; work: Awaited<ReturnType<typeof chargeFor>> }
    >();
    // A lone date goes through the gift check whatever its band, a £0 one included; the public day carries no marker.
    const loneDates = new Set(
      flexOptionsOf(version.flexOptions)
        ?.tiers.find((option) => option.tier === 'pick_a_day')
        ?.days.flatMap((d) => (d.band?.loneDate ? [d.date] : [])),
    );
    for (const day of days) {
      if (rule.tier !== 'pick_a_day' || (!day.band?.pence && !loneDates.has(day.day))) {
        pricedDays.push({ ...day, totalPence: totals.totalPence });
        continue;
      }
      try {
        const work = await chargeFor(
          scope,
          choices,
          version,
          accepted,
          rule.tier,
          day.day,
          null,
          context.gift,
        );
        if (work.lonePence) {
          const refusal = await refuseUnderFloorLoneDate(scope, version, accepted, day.day);
          if (refusal) throw refusal;
        }
        const extra = await chargeOptions(scope, version, accepted, work.lines, options);
        const stepped = await stepWhole(scope, version, accepted, work, extra);
        const price = await totalsOf(scope, stepped.lines, terms, {
          version,
          accepted,
          options: extra.priced,
          routeBandPence: work.routeBandPence,
        });
        pricedDays.push({ ...day, totalPence: price.totalPence });
        bandedTotals.set(day.day, { totals: price, stepPence: stepped.stepPence, work });
      } catch (error) {
        // A lone date is not on offer with a gift chosen; any other refusal still reaches the customer.
        if (
          error instanceof QuoteEconomicsError ||
          (error instanceof ChoiceRefused && error.refusal === 'gift_unavailable')
        )
          continue;
        throw error;
      }
    }
    // Where every day carries a route band, the tier's own price is its cheapest day's: no date costs the base.
    const cheapest =
      pricedDays.length > 0 && pricedDays.every((day) => bandedTotals.has(day.day))
        ? pricedDays
            .map((day) => bandedTotals.get(day.day)!)
            .reduce((a, b) => (b.totals.totalPence < a.totals.totalPence ? b : a))
        : null;
    if (cheapest) {
      totals = cheapest.totals;
      stepPence = cheapest.stepPence;
    }
    // The tier's price is that day's, so its fees and travel charge are that day's too: they add up to it.
    const priced = cheapest ? cheapest.work : charged;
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
      discountPence: priced.discountPence,
      ...(rule.premium ? { premiumPence: priced.premiumPence, premiumLabel: rule.premiumLabel } : {}),
      ...(priced.fastTrackPence ? { fastTrackPence: priced.fastTrackPence } : {}),
      ...(stepPence ? { stepPence } : {}),
      ...(cheapest && priced.routeBandPence ? { routeBandPence: priced.routeBandPence } : {}),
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
  /** The quote as picked: the either-or options the customer kept are its counted lines. */
  version: QuoteVersionView;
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
  /** Priority with no day picked: the last day it promises. Null for any other choice. */
  priorityThrough: string | null;
  /** A flexible booking: no place named here, one is held clear of the days she crossed out. */
  flexible: { notDays: readonly string[] } | null;
}

/** The part of a day to hold: the one the route gave, where the diary still has it, else the diary's first. */
const partOf = (slots: readonly DiarySlot[], wanted?: DiarySlot): DiarySlot =>
  wanted && slots.includes(wanted) ? wanted : slots[0]!;

/**
 * What a choice is charged, before any day is resolved: the lines kept (refused as `lines_fixed` for a
 * key the version does not have, or one against her recorded answers), the tier (Pick a Day at the
 * full price when none is named), and the charged lines with the service options added. The checkout
 * charges exactly these lines, and the picks view prices an offer on the kept jobs with them. The
 * version returned is the quote as picked, which is what the rest of the choice is read from.
 */
export async function chargeChoice(
  scope: BusinessScope,
  choices: QuoteChoices,
  stored: QuoteVersionView,
  request: Pick<QuoteCheckoutRequest, 'declined' | 'tier' | 'day' | 'slot' | 'options'>,
  context: { gift?: EconomicsGift | null; commitment?: EconomicsCommitment | null } = {},
) {
  const answers = await choices.lineAnswersOf(scope, stored);
  const declined = [...new Set(request.declined ?? [])];
  const { version, accepted } = await pickedFor(scope, stored, declined, answers);
  const rules = await choices.tiersOf(scope, version);
  // A request that names no tier, on a quote that offers them, is Pick a Day: a day at the full price.
  const rule = request.tier
    ? rules.find((r) => r.tier === request.tier)
    : rules.find((r) => r.chooser === 'exact_date' && r.discountBps === 0 && !r.premium);
  if (request.tier && !rule) throw new ChoiceRefused('tier_unavailable');
  if (
    rule?.premium &&
    (await priorityWithheldOn(
      scope,
      version.lines.filter((line) => accepted.includes(line.lineKey)),
    ))
  )
    throw new ChoiceRefused('tier_unavailable');
  const tier = rule?.tier ?? null;
  // Flex and Relax name no time of day: an evening is Pick a Day's or Priority's.
  if (request.slot === 'evening' && tier !== null && tier !== 'pick_a_day' && !rule?.premium)
    throw new ChoiceRefused('tier_unavailable');
  const work = await chargeFor(
    scope,
    choices,
    version,
    accepted,
    tier,
    tier === 'pick_a_day' ? (request.day ?? null) : null,
    // The evening costs its own fee, and is sold on Pick a Day and Priority only.
    request.slot === 'evening' ? 'evening' : null,
    context.gift,
  );
  const added = await chargeOptions(
    scope,
    version,
    accepted,
    work.lines,
    optionsToAdd(version, request.options ?? []),
  );
  const whole = await stepWhole(scope, version, accepted, work, added, context);
  const charged = {
    ...work,
    lines: whole.lines,
    stepPence: whole.stepPence,
    ...(whole.letUsPick ? { letUsPick: whole.letUsPick } : {}),
  };
  return { version, declined, accepted, rules, rule, tier, charged, added };
}

/** Whether two lists of charged lines charge the same: the same lines, in order, at the same price and rate. */
export const sameCharge = (a: readonly PricedLine[], b: readonly PricedLine[]): boolean =>
  a.length === b.length &&
  a.every(
    (line, i) =>
      line.category === b[i]!.category &&
      line.kind === b[i]!.kind &&
      line.grossPence === b[i]!.grossPence &&
      line.vatRateBps === b[i]!.vatRateBps,
  );

/** The same lines whatever their order, at the same price and rate: a fee or extra added later sits elsewhere in the list. */
const sameLines = (a: readonly PricedLine[], b: readonly PricedLine[]): boolean => {
  const key = (line: PricedLine) => `${line.category}|${line.kind}|${line.grossPence}|${line.vatRateBps}`;
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.length === right.length && left.every((k, i) => k === right[i]);
};

/**
 * What a payment in progress is for, as the page lists it: the choice whose charge is the
 * checkout's own lines, read back from the breakdown it saved when it opened (`saved`), or for one opened before that, from
 * its lines, since it kept only those. The checkout
 * started records the customer's answers and options on the version, so the lines kept are those
 * answered; each tier the quote offers is charged on them, Pick a Day on the day held, and the one
 * charging exactly those lines is it. Null when none does: the tiers have changed since.
 */
export async function checkoutPriceOf(
  scope: BusinessScope,
  choices: QuoteChoices,
  stored: QuoteVersionView,
  checkout: {
    lines: readonly PricedLine[];
    day: string;
    slot?: DiarySlot;
    /** The tier the checkout was opened at; absent on one opened before it was kept. */
    tier?: FlexTier | null;
    /** The breakdown the checkout agreed, kept as charged: shown as it is, never recomputed. */
    saved?: SavedCheckoutPrice;
  },
): Promise<QuoteCheckoutPrice | null> {
  if (checkout.saved) {
    const label = (await choices.tiersOf(scope, stored)).find(
      (rule) => rule.tier === checkout.saved!.tier,
    )?.label;
    return { ...checkout.saved, label: label ?? null };
  }
  const answers = await choices.lineAnswersOf(scope, stored);
  let picked: Awaited<ReturnType<typeof pickedFor>>;
  try {
    picked = await pickedFor(scope, stored, [...declinedIn(answers), ...declinedOptions(stored)], answers);
  } catch (error) {
    if (error instanceof ChoiceRefused) return savedFeeOnly(checkout.lines, checkout.tier);
    throw error;
  }
  const { version, accepted } = picked;
  const rules = [...(await choices.tiersOf(scope, version)), null];
  const chargeAt = async (tier: FlexTier | null): Promise<ChargedChoice | null> => {
    try {
      return await chargeFor(
        scope,
        choices,
        version,
        accepted,
        tier,
        tier === 'pick_a_day' ? checkout.day : null,
        // The held part of the day: an evening carries its own fee line the checkout kept.
        checkout.slot === 'evening' ? 'evening' : null,
      );
    } catch (error) {
      if (error instanceof ChoiceRefused) return null;
      throw error;
    }
  };
  // The extras a checkout carries are named on its lines: they are not what tells one tier from another.
  const work = (lines: readonly PricedLine[]) => lines.filter((line) => !line.option);
  for (const rule of rules) {
    const tier = rule?.tier ?? null;
    if (checkout.tier !== undefined && tier !== checkout.tier) continue;
    const charged = await chargeAt(tier);
    if (!charged) continue;
    // The checkout charged the lines with the £50 step taken, or exact where the step was refused for
    // its gift or open payment, which this read does not have: either way it is that tier.
    const stepped = await stepWhole(scope, version, accepted, charged, { priced: [], lines: [] });
    const exact = sameLines(work(charged.lines), work(checkout.lines));
    // Where neither candidate charges the saved lines, no amount is recovered: the saved fee alone is shown.
    if (!exact && !sameLines(work(stepped.lines), work(checkout.lines))) continue;
    return {
      tier,
      label: rule?.label ?? null,
      discountPence: charged.discountPence,
      ...(charged.premiumPence ? { premiumPence: charged.premiumPence } : {}),
      ...(charged.routeBandPence ? { routeBandPence: charged.routeBandPence } : {}),
      ...(charged.eveningPence ? { eveningPence: charged.eveningPence } : {}),
      ...(!exact && stepped.stepPence ? { stepPence: stepped.stepPence } : {}),
    };
  }
  // No tier charges these lines: the fee the checkout kept is still what the customer paid, read from
  // its own line, and the tier it was opened at is still the one it was.
  return savedFeeOnly(checkout.lines, checkout.tier);
}

/** The evening fee a checkout kept, alone, for a readback no tier could be recovered for. */
function savedFeeOnly(lines: readonly PricedLine[], tier?: FlexTier | null): QuoteCheckoutPrice | null {
  const fee = lines.find(isEveningFeeLine);
  return fee
    ? {
        tier: tier ?? null,
        label: null,
        discountPence: 0,
        eveningPence: fee.grossPence,
        // A checkout opened before its tier was kept: not Pick a day, only unread.
        ...(tier === undefined ? { tierUnknown: true as const } : {}),
      }
    : null;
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
 *
 * `instant` is Handy's price, which nobody holds yet: there Priority names no day, and every open
 * place in its reach is tried (`priorityPlaces`), `windowEnds` the last day of the customer's window.
 * The one day Priority names is today, in a part of it `today` offers: today is sold no other way.
 * Relax there is the flexible booking, which names no day either: `notDays` are the ones she
 * crossed out.
 */
export async function resolveChoice(
  scope: BusinessScope,
  choices: QuoteChoices,
  version: QuoteVersionView,
  request: QuoteCheckoutRequest,
  dates: readonly DiaryDate[],
  firstDay: string,
  nextWorkingDay: string | null = null,
  instant: {
    windowEnds: string | null;
    notDays?: readonly string[];
    /** Today, and the parts of it somebody can still reach (`picksToday`); none where nobody can. */
    today: { day: string; slots: readonly DiarySlot[] };
  } | null = null,
  context: {
    gift?: EconomicsGift | null;
    commitment?: EconomicsCommitment | null;
    /** As on `tiersOnPage`: the days only Pick a Day adds. */
    teamDates?: readonly DiaryDate[];
  } = {},
): Promise<ResolvedChoice> {
  const {
    version: picked,
    declined,
    accepted,
    rules,
    rule,
    tier,
    charged,
    added,
  } = await chargeChoice(scope, choices, version, request, context);
  const resolved = { version: picked, tier, accepted, declined, charged, options: added.priced };

  if (instant && rule?.premium) {
    if (request.day === instant.today.day && !request.days) {
      if (!request.slot || !instant.today.slots.includes(request.slot))
        throw new ChoiceRefused('slot_unavailable');
      return {
        ...resolved,
        places: [{ day: request.day, slot: request.slot }],
        priorityThrough: null,
        flexible: null,
      };
    }
    // Handy's price names no handyman, so a Priority evening (which needs one's named evening) is not sold on it.
    if (request.slot === 'evening') throw new ChoiceRefused('tier_unavailable');
    // Any other day sent is one the customer was shown as theirs, which this booking would not promise.
    if (request.day || request.days) throw new ChoiceRefused('tier_unavailable');
    const reach = priorityPlaces(rules, dates, firstDay, nextWorkingDay, instant.windowEnds);
    if (!reach) throw new ChoiceRefused('slot_unavailable');
    return { ...resolved, places: reach.places, priorityThrough: reach.through, flexible: null };
  }
  if (instant && rule?.chooser === 'business_picks') {
    // The page offers it only with a saving (`flexibleSaleAllowed`): none is sold at the full price.
    if (request.day || request.days || !charged.discountPence) throw new ChoiceRefused('tier_unavailable');
    return { ...resolved, places: [], priorityThrough: null, flexible: { notDays: [] } };
  }
  // Today is not the calendar's: it is sold only as Priority, above.
  if (instant && request.day === instant.today.day) throw new ChoiceRefused('tier_unavailable');

  const priorityEnds = priorityReachEnds(rules, firstDay, nextWorkingDay);
  const offered = rule
    ? tierDays(rule, datesForTier(rule.tier, dates, context.teamDates ?? []), firstDay, priorityEnds)
    : [];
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
      const rest = dates
        .map((d) => ({ ...d, slots: daytimeOnly(rule, d.slots) }))
        .filter(
          (d) =>
            d.slots.length > 0 &&
            d.day >= firstDay &&
            d.day <= lastDay &&
            !offered.some((o) => o.day === d.day),
        );
      places = [...offered, ...rest.map((d) => ({ ...d, reason: null }))].map((o) => ({
        day: o.day,
        slot: partOf(o.slots, suggested.get(o.day)),
      }));
      if (!places.length) throw new ChoiceRefused('slot_unavailable');
    }
  }
  return { ...resolved, places, priorityThrough: null, flexible: null };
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

/**
 * What the customer is told of the time of the visit they are booking. Only Pick a Day names a part
 * of the day, so only it promises one; Priority, Let us pick and the others name the day alone and
 * the time comes with the message that the handyman has set off. The paid arrival window is two hours
 * the customer picks inside the part they chose, so it is sold only with Pick a Day, and never with an
 * evening. An evening is told as its hours on every way that sells it (`visitArrivalWords`).
 * Refused as `window_unavailable` for a window without that, or a window without the extra.
 */
export function arrivalTold(
  choice: Pick<ResolvedChoice, 'tier' | 'places' | 'flexible'>,
  named: readonly ServiceOption[],
  requested: ArrivalWindowStart | undefined,
): ArrivalTold {
  // The options as named, not `ResolvedChoice.options`: that is empty once they are lines of the version.
  const bought = named.includes('arrival_window');
  // An evening on Priority is a part of the day the customer picked, so it reads 6pm to 9pm, never
  // "sometime today", whichever of several eligible evenings is booked.
  const eveningOnly = choice.places.length > 0 && choice.places.every((place) => place.slot === 'evening');
  const picksPart =
    !choice.flexible &&
    (eveningOnly || ((choice.tier === null || choice.tier === 'pick_a_day') && choice.places.length === 1));
  if (!bought) {
    if (requested) throw new ChoiceRefused('window_unavailable');
    return picksPart ? { kind: 'part' } : { kind: 'day' };
  }
  const slot = picksPart ? choice.places[0]!.slot : null;
  if (!slot || !requested || !arrivalWindowStartsIn(slot).includes(requested))
    throw new ChoiceRefused('window_unavailable');
  return { kind: 'window', start: requested };
}
