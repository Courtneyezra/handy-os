/**
 * The Express page's booking state: the visit chosen, how it is paid for, and what the API says it
 * comes to. The same rules as the page that was live before it (`QuoteCard`), around one choice in
 * place of a tier and a grid.
 *
 * The hook decides nothing about money. Every line kept at the quote's own tiers is the price the
 * page already has; a line left out, an option added, a gift (whose minutes change the days the
 * diary can take) or a day with a route band is the API's to price, and Book waits for its answer.
 */
import type {
  ArrivalWindowStart,
  FlexTier,
  PaymentOption,
  QuoteCheckoutRequest,
  QuoteDayPreset,
  QuotePageView,
  ServiceOption,
} from '@handy-os/contracts';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { visitLines } from '../eitherOr';
import {
  calendarDays,
  checkoutRequestFor,
  defaultChoice,
  payingChoice,
  impliedStepPence,
  priceRows,
  priceTierOf,
  tierNamed,
  tierOfChoice,
  validChoice,
  type CalendarDay,
  type ChoiceExtras,
  windowFor,
  type PriceParts,
  type PriceRow,
  type Quote,
  type Tier,
  type VisitChoice,
} from './choice';

export interface Due {
  /** The visit's price for the choice, before any pay-in-full saving. */
  totalPence: number;
  /** What is taken today: the deposit, or all of it less the saving. */
  todayPence: number;
  /** What is left for when the work is done. Nothing when paying in full. */
  balancePence: number;
}

export interface ExpressChoice {
  availability: { tiers: Tier[]; dates: QuotePageView['dates'] } | null;
  choice: VisitChoice;
  /** The visit the page itself would choose: where a Priority taken back, or gone, returns to. */
  standard: VisitChoice;
  /** Set the visit. `byCustomer` is false only for the page's own default. */
  choose: (next: VisitChoice) => void;
  paymentOption: PaymentOption;
  setPaymentOption: (option: PaymentOption) => void;
  /** The pay-in-full amount and its saving for the choice, when the business offers one. */
  fullPrice: { duePence: number; discountPence: number } | null;
  /** The deposit and its balance for the choice. Null while the API is pricing it. */
  depositPrice: { duePence: number; balancePence: number; totalPence: number } | null;
  due: Due | null;
  /** The tiers as they stand for the lines kept, the options added and the gift. */
  tiers: Tier[];
  calendar: CalendarDay[];
  rows: PriceRow[];
  /** What an evening visit adds on this quote; null where it offers none. */
  eveningFeePence: number | null;
  /** The same booked as Priority; the standard fee on a quote written before it was kept. */
  eveningPriorityFeePence: number | null;
  adjustments: Quote['adjustments'];
  /** What the rows are made of, and what every checkout of this page carries besides its visit. */
  parts: PriceParts;
  /**
   * Each job kept at the API's price for this choice, where crossing a job out moved it (the lines
   * kept are priced as if they were the whole quote). Null while the quote's own prices stand.
   */
  linePrices: ReadonlyMap<string, number> | null;
  extras: ChoiceExtras;
  /** What the choice saves against the standard price, for "You're saving £x". */
  savingPence: number;
  earlyStart: boolean;
  setEarlyStart: (ticked: boolean) => void;
  /** The two hours picked for the arrival window extra, and how to change them. */
  arrivalWindow: ArrivalWindowStart | null;
  setArrivalWindow: (start: ArrivalWindowStart | null) => void;
  /** The gift that is on the visit: picked, and the jobs kept still reach its floor. */
  activeGift: string | null;
  giftPaused: boolean;
  /** The service options added here, and each one's price for the choice. */
  adding: ServiceOption[];
  optionPrices: { option: ServiceOption; pricePence: number }[] | undefined;
  pricing: boolean;
  priceFailed: string | null;
  /** What the price request failed with, for the page's own record of it. */
  priceError: unknown;
  /** Everything Book needs is there: a visit, its price, and Priority's request where it applies. */
  ready: boolean;
  /** Why Book cannot go ahead yet, in the bar's few words. Null when it can. */
  blocker: 'day' | 'early_start' | 'window' | 'pricing' | null;
  /** What the API is asked to book. Null until `ready`. */
  request: QuoteCheckoutRequest | null;
  /** Ask the API again after a refusal changed what stands. */
  refresh: () => void;
}

type ExpressPrices = Pick<
  ExpressChoice,
  | 'due'
  | 'depositPrice'
  | 'fullPrice'
  | 'tiers'
  | 'calendar'
  | 'rows'
  | 'adjustments'
  | 'optionPrices'
  | 'savingPence'
  | 'standard'
>;

function selectExpressPrices(current: ExpressPrices, pending: boolean): ExpressPrices {
  if (!pending) return current;
  return {
    due: null,
    depositPrice: null,
    fullPrice: null,
    tiers: [],
    calendar: current.calendar.map((day) => ({ ...day, pricePence: null })),
    rows: [],
    adjustments: [],
    optionPrices: undefined,
    savingPence: 0,
    standard: current.standard,
  };
}

export interface ExpressChoiceOptions {
  view: QuotePageView;
  quote: Quote;
  client: QuoteClient;
  declined: readonly string[];
  gift: string | null;
  picked: readonly ServiceOption[];
  /** Choose a day on arrival (the baseline), or leave it for the customer (the A/B test's other arm). */
  presetDay: boolean;
  /** Which day that is. */
  dayPreset?: QuoteDayPreset;
  /**
   * The advised way's choice (`advisedChoice`), picked on arrival in either arm; null for the
   * ordinary default, and undefined while the offers it is read from are still loading.
   */
  advised: VisitChoice | null | undefined;
  onGiftRefused: () => void;
  onOptionRefused: () => void;
}

export function useExpressChoice({
  view,
  quote,
  client,
  declined,
  gift,
  picked,
  presetDay,
  dayPreset = 'soonest_cheaper',
  advised,
  onGiftRefused,
  onOptionRefused,
}: ExpressChoiceOptions): ExpressChoice {
  const viewTiers = quote.dateTiers;
  const [choice, setChoice] = useState<VisitChoice>(
    () => advised ?? (presetDay ? defaultChoice(viewTiers, view.dates, dayPreset) : { kind: 'none' }),
  );
  /** Whether the customer has chosen for themselves: after that the page never chooses for them. */
  const touched = useRef(false);
  const [chosenPaymentOption, setPaymentOption] = useState<PaymentOption>('deposit_then_balance');
  const paymentOption = view.checkout?.paymentOption ?? chosenPaymentOption;
  const [earlyStart, setEarlyStart] = useState(false);
  const [arrivalWindow, setArrivalWindow] = useState<ArrivalWindowStart | null>(null);

  // The welcome gift stays on the visit while the jobs kept come to its floor; below it, it waits.
  const offer = view.welcomeGift;
  const giftOption = offer?.options.find((option) => option.id === gift) ?? null;
  const keptLines = visitLines(quote.lines, declined);
  const keptPence = keptLines.reduce((sum, line) => sum + line.pricePence, 0);
  const giftPaused = Boolean(giftOption && offer && keptPence < offer.minQuotePence);
  const activeGift = giftOption && !giftPaused ? giftOption.id : null;

  // The service options: those already lines of the quote stand; otherwise the ones picked here.
  const offeredOptions = useMemo(
    () => (client.price ? (view.serviceOptions ?? []) : []),
    [client.price, view.serviceOptions],
  );
  const recorded = quote.lines.flatMap((line) => (line.serviceOption ? [line.serviceOption] : []));
  const adding = recorded.length
    ? []
    : offeredOptions.map((o) => o.option).filter((option) => picked.includes(option));
  const options = recorded.length ? recorded : adding;

  const priceTier = priceTierOf(choice, viewTiers);
  const tierId: FlexTier | null = priceTier?.tier ?? null;
  const partial = quote.answerable && declined.length > 0;
  const repriced = partial || adding.length > 0 || (activeGift !== null && Boolean(client.price));
  const choiceKey = [
    'quote-price',
    quote.versionId ?? quote,
    tierId,
    [...declined].sort().join(','),
    activeGift,
    options.join(','),
    // A widened window has more days: what was priced inside the narrower one is not reused.
    view.window?.through ?? null,
  ];
  const choiceRequest = {
    declined: [...declined],
    ...(tierId ? { tier: tierId } : {}),
    ...(activeGift ? { gift: activeGift } : {}),
    ...(options.length ? { options } : {}),
  };
  const choicePrice = useQuery({
    queryKey: choiceKey,
    queryFn: () => client.price!(choiceRequest),
    enabled: Boolean(client.price) && repriced,
    placeholderData: (previous) => previous,
    retry: false,
  });
  const settling = repriced && (choicePrice.isPending || choicePrice.isPlaceholderData);

  // The tiers as they stand for this choice: the API's when it priced it, else the quote's own.
  const tiers = useMemo(
    () => (repriced && choicePrice.data ? (choicePrice.data.dateTiers ?? []) : viewTiers),
    [repriced, choicePrice.data, viewTiers],
  );
  const dates =
    viewTiers.length && !tiers.length
      ? []
      : repriced && choicePrice.data?.dates
        ? choicePrice.data.dates
        : view.dates;
  const liveTier = tierId ? tierNamed(tiers, tierId) : null;

  // A choice the diary no longer offers is no choice. Until the customer chooses for themselves the
  // page keeps its own default current: fresh nearby days, or a gift's extra time, can move it.
  useEffect(() => {
    if (settling) return;
    if (
      choice.kind !== 'none' &&
      choice.kind !== 'priority_48h' &&
      choice.kind !== 'today' &&
      tierId &&
      !tierNamed(tiers, tierId)
    ) {
      touched.current = true;
      setChoice({ kind: 'none' });
      return;
    }
    if (!touched.current && advised === undefined) return;
    if (!touched.current && (advised || presetDay)) {
      const standing = advised ?? defaultChoice(tiers, dates, dayPreset);
      if (JSON.stringify(standing) !== JSON.stringify(choice)) setChoice(standing);
      return;
    }
    const valid = validChoice(choice, tiers, dates);
    if (valid !== choice) setChoice(valid);
  }, [choice, tiers, dates, settling, presetDay, dayPreset, advised, tierId]);

  // Pick a Day's route band for the day picked: a day that adds to the price is the API's to total.
  const dayBand =
    choice.kind === 'day' && tierId === 'pick_a_day'
      ? (liveTier?.days.find((d) => d.day === choice.day)?.band ?? null)
      : null;
  // An evening visit adds the fee the quote froze: the API totals it for the day and slot picked.
  const eveningDay =
    client.price && (choice.kind === 'day' || choice.kind === 'priority') && choice.slot === 'evening'
      ? choice.day
      : null;
  const banded = (Boolean(client.price) && (dayBand?.pence ?? 0) > 0) || eveningDay !== null;
  const bandedDay = banded && choice.kind === 'day' ? choice.day : eveningDay;
  const dayPrice = useQuery({
    queryKey: [...choiceKey, bandedDay, eveningDay ? 'evening' : null],
    queryFn: () =>
      client.price!({
        ...choiceRequest,
        ...(bandedDay ? { day: bandedDay } : {}),
        ...(eveningDay ? { slot: 'evening' as const } : {}),
      }),
    enabled: banded,
    retry: false,
  });
  const priced = banded ? dayPrice.data : choicePrice.data;
  const priceError = choicePrice.error ?? (banded ? dayPrice.error : null);
  const refusedCode = priceError instanceof QuoteFailure ? priceError.code : null;
  const giftRefused = refusedCode === 'gift_unavailable';
  const optionRefused = refusedCode === 'option_unavailable';
  useEffect(() => {
    if (giftRefused) onGiftRefused();
  }, [giftRefused, onGiftRefused]);
  useEffect(() => {
    if (optionRefused) onOptionRefused();
  }, [optionRefused, onOptionRefused]);

  const exact = !repriced && !banded;
  const fullPrice = (exact ? (priceTier ? priceTier.payInFull : quote.payInFull) : priced?.payInFull) ?? null;
  const depositPrice = exact
    ? {
        totalPence: priceTier?.totalPence ?? quote.totalPence,
        duePence: priceTier?.depositPence ?? quote.deposit.duePence,
        balancePence:
          (priceTier?.totalPence ?? quote.totalPence) - (priceTier?.depositPence ?? quote.deposit.duePence),
      }
    : priced
      ? {
          totalPence: priced.totalPence,
          duePence: priced.deposit.duePence,
          balancePence: priced.deposit.balancePence,
        }
      : null;
  const due: Due | null = view.checkout
    ? {
        totalPence: quote.totalPence,
        todayPence: view.checkout.amountPence,
        balancePence:
          view.checkout.paymentOption === 'pay_in_full'
            ? 0
            : Math.max(0, quote.totalPence - view.checkout.amountPence),
      }
    : paymentOption === 'pay_in_full'
      ? fullPrice && depositPrice
        ? { totalPence: depositPrice.totalPence, todayPence: fullPrice.duePence, balancePence: 0 }
        : null
      : depositPrice
        ? {
            totalPence: depositPrice.totalPence,
            todayPence: depositPrice.duePence,
            balancePence: depositPrice.balancePence,
          }
        : null;
  const pricing = settling || (repriced && choicePrice.isFetching) || (banded && dayPrice.isFetching);
  const failed = (repriced && choicePrice.isError) || (banded && dayPrice.isError);
  // Pay in full is on offer only where the business gives a price for it: otherwise the deposit stands.
  useEffect(() => {
    if (
      chosenPaymentOption === 'pay_in_full' &&
      !fullPrice &&
      !pricing &&
      !failed &&
      (exact || Boolean(priced)) &&
      !view.checkout
    )
      setPaymentOption('deposit_then_balance');
  }, [chosenPaymentOption, fullPrice, pricing, failed, exact, priced, view.checkout]);

  // A payment in progress offers no tiers: what it is for is the API's reading of what it charged.
  const paying = view.checkout?.price ?? null;
  const discountPence = paying
    ? paying.discountPence
    : exact
      ? (priceTier?.discountPence ?? 0)
      : (priced?.discountPence ?? 0);
  const premiumPence = paying
    ? (paying.premiumPence ?? 0)
    : exact
      ? (priceTier?.premiumPence ?? 0)
      : (priced?.premiumPence ?? 0);
  // Where every date of Pick a Day carries a route charge, the tier's own price is its cheapest date's.
  const routeBandPence = paying
    ? (paying.routeBandPence ?? 0)
    : exact
      ? (priceTier?.routeBandPence ?? 0)
      : (priced?.routeBandPence ?? 0);
  const eveningPence = paying ? (paying.eveningPence ?? 0) : eveningDay ? (priced?.eveningPence ?? 0) : 0;
  // The fast-track booking's own line on Handy's instant price, as the API priced it.
  const fastTrackPence = exact
    ? ((priceTier ? priceTier.fastTrackPence : quote.fastTrackPence) ?? 0)
    : (priced?.fastTrackPence ?? 0);
  // The retired fixed-price guarantee's line, on a quote paid before it was dropped: nothing else carries one.
  const fixedPriceCoverPence = exact ? (quote.fixedPriceCoverPence ?? 0) : 0;

  // The £50 step the price took off the labour, as the API priced it.
  const pricedStepPence = paying
    ? (paying.stepPence ?? 0)
    : exact
      ? ((priceTier ? priceTier.stepPence : quote.stepPence) ?? 0)
      : (priced?.stepPence ?? 0);

  const optionPrices = priced?.serviceOptions;
  const linePrices = useMemo(
    () => (!exact && priced?.lines ? new Map(priced.lines.map((line) => [line.key, line.pricePence])) : null),
    [exact, priced?.lines],
  );
  const priceOfLine = (line: Quote['lines'][number]) => linePrices?.get(line.key) ?? line.pricePence;
  const jobLines = keptLines.filter((line) => !line.serviceOption && line.giftListPricePence === undefined);
  const unstepped: PriceParts = {
    jobs: { count: jobLines.length, pence: jobLines.reduce((sum, line) => sum + priceOfLine(line), 0) },
    options: recorded.length
      ? keptLines
          .filter((line) => line.serviceOption)
          .map((line) => ({ label: line.description, pence: line.pricePence, listed: true }))
      : adding.map((option) => ({
          option,
          label: offeredOptions.find((o) => o.option === option)?.label ?? option,
          pence: optionPrices?.find((p) => p.option === option)?.pricePence ?? 0,
        })),
    discountPence,
    premiumPence,
    routeBandPence,
    eveningPence,
    fastTrackPence,
    fixedPriceCoverPence,
    stepPence: pricedStepPence,
    tierLabel: paying ? paying.label : (priceTier?.label ?? null),
    giftLabel: activeGift && giftOption ? giftOption.label : null,
  };
  const shownChoice =
    paying && view.checkout ? payingChoice(paying.tier, view.checkout, paying.tierUnknown === true) : choice;
  // A paid job, or a payment in progress whose price could not be read back, carries no priced step: it is the gap the rows leave to the total.
  const stepPence =
    pricedStepPence ||
    (due
      ? impliedStepPence(
          priceRows({ ...unstepped, stepPence: 0 }, shownChoice).reduce((sum, row) => sum + row.pence, 0),
          due.totalPence,
        )
      : 0);
  const parts: PriceParts = { ...unstepped, stepPence };
  const rows = priceRows(parts, shownChoice);
  const extras: ChoiceExtras = { paymentOption, declined, gift: activeGift, options, arrivalWindow };
  const windowOwed = options.includes('arrival_window') && windowFor(choice, extras) === null;

  const blocker: ExpressChoice['blocker'] =
    choice.kind === 'none'
      ? 'day'
      : tierOfChoice(choice, viewTiers) === 'priority' && !earlyStart
        ? 'early_start'
        : windowOwed
          ? 'window'
          : due === null || pricing || failed
            ? 'pricing'
            : null;
  const ready = blocker === null && !view.checkout;
  const request = ready ? checkoutRequestFor(choice, tiers, extras) : null;

  const choose = useCallback((next: VisitChoice) => {
    touched.current = true;
    setChoice(next);
    if (next.kind !== 'priority' && next.kind !== 'priority_48h' && next.kind !== 'today')
      setEarlyStart(false);
  }, []);
  const refetchChoice = choicePrice.refetch;
  const refetchDay = dayPrice.refetch;
  const refresh = useCallback(() => {
    if (repriced && client.price) void refetchChoice();
    if (banded) void refetchDay();
  }, [repriced, banded, client.price, refetchChoice, refetchDay]);

  const standardChoice = defaultChoice(tiers, dates, dayPreset);
  const prices = selectExpressPrices(
    {
      standard: standardChoice,
      due,
      depositPrice,
      fullPrice,
      tiers,
      calendar: useMemo(() => calendarDays(tiers, dates), [tiers, dates]),
      rows,
      optionPrices,
      savingPence: discountPence,
      adjustments: exact ? quote.adjustments : (priced?.adjustments ?? []),
    },
    pricing || failed,
  );

  return {
    ...prices,
    availability:
      pricing || failed
        ? null
        : {
            tiers: repriced || banded ? (priced?.dateTiers ?? []) : viewTiers,
            dates: viewTiers.length ? [] : repriced || banded ? (priced?.dates ?? []) : view.dates,
          },
    choice,
    eveningFeePence: quote.eveningFeePence ?? null,
    eveningPriorityFeePence: quote.eveningPriorityFeePence ?? quote.eveningFeePence ?? null,
    choose,
    paymentOption,
    setPaymentOption,
    parts,
    linePrices: pricing || failed ? null : linePrices,
    extras,
    earlyStart,
    setEarlyStart,
    arrivalWindow,
    setArrivalWindow,
    activeGift,
    giftPaused,
    adding,
    pricing,
    priceFailed: failed && !giftRefused && !optionRefused ? (refusedCode ?? 'error') : null,
    priceError,
    ready,
    blocker,
    request,
    refresh,
  };
}

/** The tier a choice books at, for the page's reports. */
export const choiceTier = (choice: VisitChoice, tiers: readonly Tier[]) => tierOfChoice(choice, tiers);
