/**
 * The price and booking card: the old contextual quote's `UnifiedQuoteCard` (handyservices-app),
 * ported with its markup and classes, in its dark theme, inside the old `QuoteTimer` frame.
 *
 * Left column: the price, the cover badge, the included-as-standard strip, the jobs (each one
 * crossed off and saved for another visit where the customer may decline it), the materials, the
 * extras and the total. Right column: "When suits you?", with the date tiers above the date grid
 * where the old card offered "Flexible — first day we're nearby": Flex and Relax as its toggle
 * tiles, Priority's days as the grid's PRIORITY tiles, Pick a Day as the grid itself. Then the
 * card brands and "Complete your booking". The old sticky "Approve and pay" bar follows the page.
 *
 * The card decides nothing. The tiers, their prices and days, the deposit and whether a choice can
 * be booked are the API's (`QuotePageView`, `QuoteChoicePrice`); paying asks the API to hold the
 * date and start the payment, and the customer is sent where it says. The old card's own
 * reservations, inline card form, pay-in-full and cash options, add-on menu and quote PDF have no
 * Handy OS equivalent and are not shown.
 */
import { priceLockHours } from '@handy-os/domain';
import type {
  DiarySlot,
  FlexTier,
  QuoteCheckoutRefusal,
  QuoteCheckoutRequest,
  QuotePageLine,
  QuotePageView,
  ServiceOption,
  TenantAtHome,
} from '@handy-os/contracts';
import { EARLY_START_REQUEST } from '@handy-os/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  Calendar,
  CalendarCheck,
  Check,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Gift,
  Lock,
  Plus,
  RotateCcw,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNow } from '../lib/clock';
import { AxaMark, isAxa } from './AxaMark';
import { QuoteFailure, type QuoteClient } from './api';
import { trackFailure, useTrackedFailure, type Track } from './express/track';
import { impliedStepPence } from './express/choice';
import { TeamStrip } from './TeamStrip';
import { CardBrandStrip } from './CardBrands';
import { CategoryIcon } from './CategoryIcon';
import { keepOption, leftOut, visitLines } from './eitherOr';
import { WindowNote } from './WindowNote';
import { bookingLabel, clockLabel, coverLabel, firstSlot, pounds, SLOT_LABELS } from './format';
import { optionPriceWords } from './ServiceOptions';
import { Protection } from './Protection';
import type { DaysOnOffer } from './Sections';

export { Protection };

type Quote = NonNullable<QuotePageView['quote']>;
type Tier = Quote['dateTiers'][number];
type GiftOption = NonNullable<QuotePageView['welcomeGift']>['options'][number];
type Day =
  Tier['days'][number] | { day: string; slots: DiarySlot[]; reason?: string | null; band?: undefined };

export const REFUSALS: Partial<Record<QuoteCheckoutRefusal | string, string>> = {
  needs_confirmation: 'This choice needs confirmation from our team before you can pay. We will be in touch.',
  service_address_required: 'We need the full address of the job before you pay. Please add it to carry on.',
  address_outside_quote:
    'That postcode is outside the area your quote was priced for. Please check it, or message us so we can look again.',
  address_on_record: 'We already have an address for this job. Message us if it has changed.',
  slot_unavailable: 'That time was just taken. Please pick another date or time.',
  no_day_left: 'No handyman is free on the days you left. Keep another day and try again.',
  quote_changed: 'Your quote has just been updated. Please check it again before you book.',
  tier_unavailable: 'Those dates are no longer on offer. Please pick again.',
  scope_requote_needed:
    'That changes the one-visit bundle. Message us for an updated quote for the jobs you want.',
  lines_fixed: 'Your answers to the jobs on this quote are already recorded. Message us to change them.',
  gift_unavailable: 'Your welcome gift is no longer on offer. Your quote is unchanged.',
  early_start_required:
    'Priority starts within your cancellation period. Please tick the box to ask us to start.',
  option_unavailable: 'One of the extras you added is no longer on offer. Please check your choice again.',
  window_unavailable:
    'Pick two hours inside the morning, afternoon or day you chose, or take the window off.',
  tenant_invalid: 'We could not use that mobile number for your tenant. Please check it.',
  not_booked: 'It is too late to add extras to this visit. Message us and we will see what we can do.',
  no_room: 'This visit has no room for those extras. Message us and we will fit them in if we can.',
};
const NO_ADDRESS_STEP = 'Please message us with the full service address before booking and paying.';
export const GIFT_GONE = 'Your welcome gift is no longer on offer. Your quote is unchanged.';
export const OPTION_GONE =
  'One of the extras you added is no longer on offer. Please check your choice again.';
export const COULD_NOT_PRICE = 'We could not work out that price. Please try again in a moment.';
export const COULD_NOT_START = 'We could not start your payment. Please try again.';
const COULD_NOT_CANCEL = 'We could not cancel your payment. Please try again in a moment.';

/** The old card showed eight date tiles before "Show more dates...". */
const DATES_SHOWN = 8;
/** From this many lines, each row folds to its title and price until tapped (the old card's rule). */
const FOLD_FROM = 5;
const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th'];

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' });
const DATE = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric' });
const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'short' });
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const shortDay = (day: string) =>
  `${WEEKDAY.format(noon(day))} ${DATE.format(noon(day))} ${MONTH.format(noon(day))}`;

export interface QuoteCardProps {
  view: QuotePageView;
  quote: Quote;
  client: QuoteClient;
  waitingForPayment: boolean;
  /** Back from the card page by its back link: nothing was paid there. */
  leftPaying?: boolean;
  onPay: (payUrl: string) => void;
  onChanged: () => void;
  declined: string[];
  setDeclined: (next: string[]) => void;
  picked: ServiceOption[];
  setPicked: (next: ServiceOption[]) => void;
  /**
   * The tenant a landlord gives with the day picker, where none is on record. The landlord's page
   * asks for it beside the pay sheet, so the extra is not listed again under "Add to your visit".
   */
  tenant?: TenantAtHome;
  gift: string | null;
  onGiftChange?: ((gift: string | null) => void) | undefined;
  /** A first visit: the price seal pulses. A return visit sees it calm, as the old page did. */
  calm?: boolean;
  /** The page's record of what the customer does. */
  track?: Track | undefined;
  /** Told the days on offer once priced for the customer's choices, and null while they stand as the quote has them. */
  onOffers?: ((offers: DaysOnOffer | null) => void) | undefined;
}

export function QuoteCard({
  view,
  quote,
  client,
  waitingForPayment,
  leftPaying = false,
  onPay,
  onChanged,
  declined,
  setDeclined,
  picked,
  setPicked,
  tenant,
  gift,
  onGiftChange,
  calm = false,
  track,
  onOffers,
}: QuoteCardProps) {
  const tiers = quote.dateTiers;
  // The tier the page opens on: the one most customers choose, else the first.
  const [tierId, setTierId] = useState<FlexTier | null>(
    () => (tiers.find((tier) => tier.popular) ?? tiers[0])?.tier ?? null,
  );
  const tier = tiers.find((option) => option.tier === tierId) ?? null;
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<DiarySlot | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [flexDays, setFlexDays] = useState<string[]>([]);
  const [earlyStart, setEarlyStart] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showAllDates, setShowAllDates] = useState(false);
  const dateSectionRef = useRef<HTMLDivElement>(null);
  const bookSectionRef = useRef<HTMLDivElement>(null);
  const priceCardRef = useRef<HTMLDivElement>(null);

  // The welcome gift stays on the visit while the jobs kept come to its floor; below it, it waits.
  const offer = view.welcomeGift;
  const giftOption = offer?.options.find((option) => option.id === gift) ?? null;
  const onVisit = visitLines(quote.lines, declined);
  const keptPence = onVisit.reduce((sum, line) => sum + line.pricePence, 0);
  const giftPaused = Boolean(giftOption && offer && keptPence < offer.minQuotePence);
  const activeGift = giftOption && !giftPaused ? giftOption.id : null;

  // The service options: those already lines of the quote stand; otherwise the ones picked here.
  // Only the API prices them (a percentage is on the work at the tier), so a page without it offers none.
  const offeredOptions = client.price ? (view.serviceOptions ?? []) : [];
  // On a landlord's page the day picker has its own place beside the pay sheet.
  const listedOptions = view.landlord
    ? offeredOptions.filter((o) => o.option !== 'tenant_liaison')
    : offeredOptions;
  const recordedOptions = quote.lines.flatMap((line) => (line.serviceOption ? [line.serviceOption] : []));
  const adding = recordedOptions.length
    ? []
    : offeredOptions.map((o) => o.option).filter((option) => picked.includes(option));
  const options = recordedOptions.length ? recordedOptions : adding;
  const tenantWanted = options.includes('tenant_liaison') && view.landlord?.tenantAtHome !== true;
  const tenantGiven =
    !tenantWanted || (tenant !== undefined && tenant.firstName.trim() !== '' && tenant.mobile.trim() !== '');

  // Every line kept is the price the page already has; a line left out, or an option added, is the
  // API's to price. A gift's minutes change the days the diary can take, so its days are the API's too.
  const partial = quote.answerable && declined.length > 0;
  // An either-or option not picked is no job put off to another visit.
  const putOff = quote.lines.some((line) => !line.eitherOr && declined.includes(line.key));
  const repriced = partial || adding.length > 0 || (activeGift !== null && Boolean(client.price));
  const choiceKey = [
    'quote-price',
    quote.versionId ?? quote,
    tierId,
    [...declined].sort().join(','),
    activeGift,
    options.join(','),
  ];
  const choiceRequest = {
    declined,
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

  const pricedTiers = repriced ? choicePrice.data?.dateTiers : undefined;
  const pricedDates = repriced ? choicePrice.data?.dates : undefined;
  // A choice that could not be priced leaves no confirmed offer, which is not the quote as opened.
  const unpriced = repriced && choicePrice.isError;
  useEffect(() => {
    onOffers?.(
      pricedTiers || pricedDates
        ? { tiers: pricedTiers ?? [], dates: pricedDates ?? [] }
        : unpriced
          ? { tiers: [], dates: [] }
          : null,
    );
  }, [onOffers, pricedTiers, pricedDates, unpriced]);

  const chooser = tier?.chooser ?? 'exact_date';
  const availableTier = repriced
    ? choicePrice.data
      ? (choicePrice.data.dateTiers?.find((option) => option.tier === tierId) ?? tier)
      : tier
    : tier;
  // Pick a Day's route band for the day picked, as the quote holds it: a day that adds to the price
  // is the API's to total, so the deposit and the total are the charge's own. It is priced apart
  // from the choice, so the days offered stay while it is.
  const dayBand =
    tierId === 'pick_a_day' ? (availableTier?.days.find((d) => d.day === day)?.band ?? null) : null;
  // An evening visit adds the fee the quote froze, so the API totals it for the day and slot picked.
  const evening = Boolean(client.price) && slot === 'evening' && day !== null;
  const banded = (Boolean(client.price) && (dayBand?.pence ?? 0) > 0) || evening;
  const dayPrice = useQuery({
    queryKey: [...choiceKey, banded ? day : null, evening ? 'evening' : null],
    queryFn: () =>
      client.price!({
        ...choiceRequest,
        ...(day ? { day } : {}),
        ...(evening ? { slot: 'evening' as const } : {}),
      }),
    enabled: banded,
    retry: false,
  });
  const priced = banded ? dayPrice.data : choicePrice.data;
  const priceError = choicePrice.error ?? (banded ? dayPrice.error : null);
  useTrackedFailure(track, 'price', priceError);
  const refusedCode = priceError instanceof QuoteFailure ? priceError.code : null;
  const giftRefused = refusedCode === 'gift_unavailable';
  const optionRefused = refusedCode === 'option_unavailable';
  useEffect(() => {
    if (giftRefused) {
      onGiftChange?.(null);
      setProblem(GIFT_GONE);
    }
  }, [giftRefused, onGiftChange]);
  useEffect(() => {
    if (optionRefused) {
      setPicked([]);
      setProblem(OPTION_GONE);
    }
  }, [optionRefused, setPicked]);

  // The grid is the chosen tier's days; a quote with no tiers offers the diary's days at its one price.
  const gridDays: Day[] = repriced
    ? availableTier
      ? availableTier.days
      : (choicePrice.data?.dates ?? view.dates)
    : tier
      ? tier.days
      : view.dates;
  const chosen = gridDays.find((d) => d.day === day) ?? null;
  // A choice the diary no longer offers is no choice.
  useEffect(() => {
    if (repriced && (choicePrice.isPending || choicePrice.isPlaceholderData)) return;
    if (day && !chosen) setDay(null);
    if (chosen && slot && !chosen.slots.includes(slot)) setSlot(null);
  }, [day, slot, chosen, repriced, choicePrice.isPending, choicePrice.isPlaceholderData]);
  useEffect(() => {
    if (repriced && (choicePrice.isPending || choicePrice.isPlaceholderData)) return;
    const offered = new Set(availableTier?.days.map((d) => d.day) ?? []);
    setFlexDays((was) => (was.every((d) => offered.has(d)) ? was : was.filter((d) => offered.has(d))));
  }, [availableTier, repriced, choicePrice.isPending, choicePrice.isPlaceholderData]);

  const [chosenPaymentOption, setPaymentOption] = useState<'deposit_then_balance' | 'pay_in_full'>(
    'deposit_then_balance',
  );
  const paymentOption = view.checkout?.paymentOption ?? chosenPaymentOption;
  const exact = !partial && adding.length === 0 && !banded;
  const fullPrice = exact ? (tier ? tier.payInFull : quote.payInFull) : priced?.payInFull;
  const depositDue = exact
    ? {
        totalPence: tier?.totalPence ?? quote.totalPence,
        depositPence: tier?.depositPence ?? quote.deposit.duePence,
      }
    : priced
      ? { totalPence: priced.totalPence, depositPence: priced.deposit.duePence }
      : null;
  const due = view.checkout
    ? {
        totalPence:
          view.checkout.paymentOption === 'pay_in_full' ? view.checkout.amountPence : quote.totalPence,
        depositPence: view.checkout.amountPence,
      }
    : paymentOption === 'pay_in_full'
      ? fullPrice
        ? { totalPence: fullPrice.duePence, depositPence: fullPrice.duePence }
        : null
      : depositDue;
  const discount = exact ? (tier?.discountPence ?? 0) : (priced?.discountPence ?? 0);
  // The API's own step where this total is its price; a charged or paid read carries none, so the list infers it.
  const apiStepPence =
    view.checkout || paymentOption === 'pay_in_full'
      ? undefined
      : exact
        ? ((tier ? tier.stepPence : quote.stepPence) ?? 0)
        : (priced?.stepPence ?? 0);
  const priority = tier?.premiumPence !== undefined;
  const premium = exact ? (tier?.premiumPence ?? 0) : (priced?.premiumPence ?? 0);
  const routeBand = banded ? (dayPrice.data?.routeBandPence ?? dayBand?.pence ?? 0) : 0;
  const eveningFee = evening ? (dayPrice.data?.eveningPence ?? 0) : 0;

  const pay = useMutation({
    mutationFn: (request: QuoteCheckoutRequest) => client.checkout(request),
    onSuccess: (started) => onPay(started.payUrl),
    onError: (error) => {
      trackFailure(track, 'checkout', error);
      const code = error instanceof QuoteFailure ? error.code : '';
      if (code === 'gift_unavailable') onGiftChange?.(null);
      if (code === 'option_unavailable') setPicked([]);
      setProblem(
        // This older page has no address step: the Express page asks for it in place of this line.
        (code === 'service_address_required' ? NO_ADDRESS_STEP : REFUSALS[code]) ??
          (['quote_expired', 'already_accepted', 'payment_in_progress'].includes(code)
            ? null
            : COULD_NOT_START),
      );
      if (repriced && client.price) void choicePrice.refetch();
      if (banded) void dayPrice.refetch();
      // Whatever changed under the customer, the page shows it as it stands now.
      onChanged();
    },
  });

  const ready =
    due !== null &&
    tenantGiven &&
    !(repriced && (choicePrice.isPending || choicePrice.isPlaceholderData || choicePrice.isError)) &&
    !(banded && (dayPrice.isPending || dayPrice.isError)) &&
    (!priority || earlyStart) &&
    (chooser === 'exact_date'
      ? Boolean(day && slot)
      : chooser === 'up_to_dates'
        ? flexDays.length > 0
        : true);

  const choose = (next: FlexTier) => {
    if (next === tierId) return;
    setTierId(next);
    setDay(null);
    setSlot(null);
    setPending(null);
    setProblem(null);
  };
  // A date tapped on the grid: Priority's own days book Priority, the rest Pick a Day (or the quote's
  // one price when it has no tiers). It splits into its parts first when it has more than one.
  const tapDay = (date: Day) => {
    setProblem(null);
    if (chooser === 'up_to_dates' && tier) {
      setFlexDays((was) =>
        was.includes(date.day) ? was.filter((d) => d !== date.day) : [...was, date.day].slice(-tier.maxDates),
      );
      return;
    }
    if (day === date.day) {
      setDay(null);
      setSlot(null);
      setPending(null);
      return;
    }
    if (date.slots.length === 1) {
      setDay(date.day);
      setSlot(firstSlot(date.slots));
      setPending(null);
    } else {
      setDay(null);
      setSlot(null);
      setPending(date.day);
    }
  };
  const confirmPart = (date: Day, part: DiarySlot) => {
    setDay(date.day);
    setSlot(part);
    setPending(null);
  };

  const startPayment = () => {
    if (!ready) return;
    track?.({ name: 'book_tapped' });
    track?.({ name: 'pay_tapped', method: 'card' });
    setProblem(null);
    pay.mutate({
      paymentOption,
      ...(tierId ? { tier: tierId } : {}),
      ...(declined.length ? { declined } : {}),
      ...(chooser === 'exact_date' ? { day: day!, slot: slot! } : {}),
      ...(chooser === 'up_to_dates' ? { days: flexDays } : {}),
      ...(activeGift ? { gift: activeGift } : {}),
      ...(priority ? { startWithinCancellationPeriod: true as const } : {}),
      ...(options.length ? { options } : {}),
      ...(tenantWanted && tenant
        ? { tenant: { firstName: tenant.firstName.trim(), mobile: tenant.mobile.trim() } }
        : {}),
    });
  };

  const name = view.handymanName;
  const first = view.customerFirstName;
  const deposit = due?.depositPence ?? null;
  const balance = due ? due.totalPence - due.depositPence : null;
  const echo = !tier
    ? day && slot
      ? `Your day: ${shortDay(day)}`
      : 'No day picked yet'
    : chooser === 'up_to_dates'
      ? flexDays.length
        ? `${tier.label} — ${flexDays.length} date${flexDays.length === 1 ? '' : 's'} picked · we confirm one`
        : `${tier.label} — pick up to ${tier.maxDates} dates`
      : chooser === 'business_picks'
        ? `${tier.label} — within ${tier.windowDays} days · we pick the day`
        : day && slot
          ? `Your day: ${shortDay(day)}`
          : 'No day picked yet';

  const lines = (
    <Lines
      quote={quote}
      declined={declined}
      onCross={(key) => {
        setDeclined(declined.includes(key) ? declined.filter((k) => k !== key) : [...declined, key]);
        setProblem(null);
      }}
      onKeep={(line) => {
        setDeclined(keepOption(quote.lines, declined, line));
        setProblem(null);
      }}
      gift={
        giftOption && offer
          ? {
              option: giftOption,
              paused: giftPaused,
              minQuotePence: offer.minQuotePence,
              name: offer.offerName,
            }
          : null
      }
      onRemoveGift={onGiftChange && !view.checkout ? () => onGiftChange(null) : undefined}
      giftStillYours={
        offer && !giftOption && !view.checkout && onGiftChange ? (
          <GiftStillYours offer={offer} onPick={onGiftChange} />
        ) : null
      }
      options={
        listedOptions.length > 0 && !view.checkout ? (
          <AddToVisit
            offered={listedOptions}
            chosen={adding}
            prices={choicePrice.data?.serviceOptions}
            disabled={pay.isPending}
            onChange={(next) => {
              setPicked(next);
              setProblem(null);
            }}
          />
        ) : null
      }
      totalPence={due ? due.totalPence : null}
      stepPence={apiStepPence}
    />
  );

  const priceColumn = (
    <div
      ref={priceCardRef}
      className="text-center md:col-span-2 md:sticky md:top-6 md:self-start"
      aria-label="Your price"
      role="region"
    >
      <div className="text-slate-400 text-sm mb-1">{first ? `${first}, your quote` : 'Your quote'}</div>
      <div className="mb-1">
        <AnimatePresence mode="wait">
          <motion.div
            key={due ? due.totalPence : 'pricing'}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="inline-block"
          >
            <span className="text-5xl font-black tabular-nums text-white">
              {due ? pounds(due.totalPence) : '…'}
            </span>
            <div className="text-xs mt-1 leading-snug">
              <span className="font-bold text-white">All-in fixed price.</span>{' '}
              {deposit ? (
                <span className="text-[#7DB00E]">
                  {paymentOption === 'pay_in_full' ? 'Pay' : 'Just'} {pounds(deposit)}{' '}
                  {paymentOption === 'pay_in_full' ? 'in full today.' : 'to reserve today.'}
                </span>
              ) : null}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
      <PriceAdjustments
        adjustments={
          repriced || banded
            ? choicePrice.isPlaceholderData ||
              (repriced && (choicePrice.isPending || choicePrice.isFetching || choicePrice.isError)) ||
              (banded && (dayPrice.isPending || dayPrice.isFetching || dayPrice.isError))
              ? []
              : (priced?.adjustments ?? [])
            : quote.adjustments
        }
      />
      {/* The VAT figure is the quote's own; a choice of fewer lines or a tier says only that VAT is in it. */}
      <p className="text-[11px] text-slate-400">
        {quote.vatPence > 0
          ? due?.totalPence === quote.totalPence
            ? `Includes ${pounds(quote.vatPence)} VAT`
            : 'Includes VAT'
          : 'No VAT to add'}
      </p>
      {discount > 0 && tier ? (
        <p className="text-xs mt-1 font-semibold text-[#7DB00E]">
          {tier.label} saves you {pounds(discount)}
        </p>
      ) : premium > 0 && tier ? (
        <p className="text-xs mt-1 font-semibold text-amber-400">
          {tier.label} adds {pounds(premium)}
        </p>
      ) : routeBand > 0 || eveningFee > 0 ? (
        <p className="text-xs mt-1 font-semibold text-amber-400">
          {eveningFee === 0
            ? 'Your day adds'
            : routeBand > 0
              ? 'Your day and the evening add'
              : 'The evening adds'}{' '}
          {pounds(routeBand + eveningFee)}
        </p>
      ) : null}
      <CoverBadge trust={view.trust} />
      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[10.5px] font-medium">
        {CHIPS.map((item) => (
          <span
            key={item.label}
            className="inline-flex items-center gap-1 whitespace-nowrap [&>svg]:w-3.5 [&>svg]:h-3.5 [&>svg]:text-[#7DB00E] text-slate-200"
          >
            {item.icon}
            {item.label}
          </span>
        ))}
      </div>
      {paymentOption === 'deposit_then_balance' && onVisit.some((line) => (line.materialsPence ?? 0) > 0) && (
        <p className="mt-2 text-[11px] text-center leading-snug text-slate-400">
          Your deposit covers your materials in full, plus a share of the labour.
        </p>
      )}
      <TeamStrip team={view.team} />
      {lines}
    </div>
  );

  const checking = waitingForPayment && (
    <p
      role="status"
      className="rounded-xl p-4 text-sm bg-[#7DB00E]/10 border border-[#7DB00E]/30 text-slate-200"
    >
      Checking your payment. This page will update when it arrives.
    </p>
  );

  return (
    <QuoteTimer lockedUntil={view.priceLockedUntil} totalPence={quote.totalPence} calm={calm}>
      <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 rounded-3xl overflow-hidden shadow-2xl">
        <div className="p-6 space-y-6 md:space-y-0 md:grid md:grid-cols-5 md:gap-8 md:items-start">
          {priceColumn}
          <div className="space-y-6 md:col-span-3">
            {checking}
            {view.checkout ? (
              <Waiting
                checkout={view.checkout}
                client={client}
                onChanged={onChanged}
                track={track}
                left={leftPaying}
              />
            ) : (
              <>
                <div ref={dateSectionRef} className="scroll-mt-24">
                  <h2 className="text-3xl font-extrabold tracking-tight mb-3 flex items-center justify-center gap-2.5 text-center text-white">
                    <Calendar className="w-7 h-7 text-[#7DB00E]" aria-hidden="true" />
                    {chooser === 'business_picks' ? 'We pick the day' : 'When suits you?'}
                  </h2>
                  <div className="mb-4 space-y-2 text-center">
                    <div className="flex items-center justify-center gap-2 text-base font-bold text-gray-100">
                      <WeekCue days={gridDays} />
                    </div>
                    {!day && !pending && flexDays.length === 0 && chooser !== 'business_picks' && (
                      <div className="flex items-center justify-center gap-1 text-sm text-gray-400">
                        <ChevronDown className="w-5 h-5 text-[#7DB00E]" aria-hidden="true" />
                        {chooser === 'up_to_dates' ? 'Pick the days that work' : 'Pick whatever day works'}
                      </div>
                    )}
                  </div>
                  {tiers.length > 0 && (
                    <div role="radiogroup" aria-label="How flexible is your timing?">
                      {tiers.map((option) => (
                        <FlexTile
                          key={option.tier}
                          tier={option}
                          pricesExact={exact}
                          on={option.tier === tierId}
                          handymanName={name}
                          daytimeOnly={
                            quote.eveningFeePence !== undefined && option.chooser === 'business_picks'
                          }
                          onChoose={() => choose(option.tier)}
                        />
                      ))}
                    </div>
                  )}
                  {view.window && (
                    <WindowNote
                      window={view.window}
                      datesEmpty={view.dates.length === 0}
                      client={client}
                      className="mb-3 text-center"
                    />
                  )}
                  {chooser === 'business_picks' ? null : gridDays.length === 0 ? (
                    <p className="text-sm text-center text-slate-300">
                      {(activeGift || adding.length > 0) && choicePrice.isPending
                        ? 'Finding the days your visit fits…'
                        : 'We have no dates to show online just now.'}
                      {!((activeGift || adding.length > 0) && choicePrice.isPending) && view.business.whatsapp
                        ? ' Message us and we will find you one.'
                        : ''}
                    </p>
                  ) : (
                    <DateGrid
                      days={showAllDates ? gridDays : gridDays.slice(0, DATES_SHOWN)}
                      flex={chooser === 'up_to_dates' ? flexDays : null}
                      day={day}
                      slot={slot}
                      pending={pending}
                      premiumPence={
                        priority ? (availableTier?.premiumPence ?? tier?.premiumPence) : undefined
                      }
                      onTap={tapDay}
                      onPart={confirmPart}
                    />
                  )}
                  {tierId === 'pick_a_day' && gridDays.some((d) => d.band) && (
                    <p className="mt-2 text-[11px] text-center text-gray-400">
                      A set day costs more when it means a separate trip out. Days marked “We’re nearby” are
                      the standard price.
                    </p>
                  )}
                  {chooser === 'up_to_dates' && tier && (
                    <p className="mt-2 text-[11px] text-center text-gray-400">
                      {flexDays.length === 0
                        ? `Pick up to ${tier.maxDates} dates that suit you.`
                        : flexDays.length < tier.maxDates
                          ? `${flexDays.length} picked. You can add ${tier.maxDates - flexDays.length} more.`
                          : `${flexDays.length} picked.`}
                    </p>
                  )}
                  {chooser !== 'business_picks' && !showAllDates && gridDays.length > DATES_SHOWN && (
                    <button
                      type="button"
                      onClick={() => setShowAllDates(true)}
                      className="w-full mt-2 text-sm text-[#7DB00E] font-medium rounded-xl py-2.5 transition-colors bg-white/5 backdrop-blur-md border border-white/10 hover:bg-white/10"
                    >
                      Show more dates...
                    </button>
                  )}
                  {priority && (
                    <label className="mt-3 flex items-start gap-2 rounded-xl p-3 text-left text-[12px] leading-snug bg-amber-500/10 border border-amber-500/40 text-amber-100">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[#7DB00E]"
                        checked={earlyStart}
                        onChange={(e) => {
                          setEarlyStart(e.target.checked);
                          setProblem(null);
                        }}
                      />
                      <span>{EARLY_START_REQUEST.wording}</span>
                    </label>
                  )}
                </div>

                <fieldset className="space-y-2 text-white">
                  <legend>How would you like to pay?</legend>
                  <label className="block">
                    <input
                      type="radio"
                      name="payment-option"
                      checked={paymentOption === 'deposit_then_balance'}
                      onChange={() => setPaymentOption('deposit_then_balance')}
                    />{' '}
                    Deposit then balance
                  </label>
                  {fullPrice && (
                    <label className="block">
                      <input
                        type="radio"
                        name="payment-option"
                        checked={paymentOption === 'pay_in_full'}
                        onChange={() => setPaymentOption('pay_in_full')}
                      />{' '}
                      Pay in full — save {pounds(fullPrice.discountPence)}
                    </label>
                  )}
                </fieldset>
                <CardBrandStrip className="opacity-95" />

                <div ref={bookSectionRef} className="scroll-mt-24 space-y-3">
                  {problem && <Alert>{problem}</Alert>}
                  {(choicePrice.isError || (banded && dayPrice.isError)) &&
                    !giftRefused &&
                    !optionRefused && (
                      <Alert>
                        {refusedCode === 'needs_confirmation' ? REFUSALS.needs_confirmation : COULD_NOT_PRICE}
                      </Alert>
                    )}
                  {ready && due ? (
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.3 }}
                      className="space-y-4"
                    >
                      <h3 className="text-sm font-bold uppercase tracking-wide flex items-center gap-2 text-white">
                        <CreditCard className="w-4 h-4 text-[#7DB00E]" aria-hidden="true" />
                        Complete your booking
                      </h3>
                      <div className="rounded-xl p-4 space-y-3 bg-white/5">
                        <div className="flex items-center justify-between gap-2 mb-3">
                          <div>
                            <p className="text-xs uppercase tracking-wide text-slate-400">
                              {putOff ? 'This visit' : 'Total'}
                            </p>
                            <p className="text-lg font-bold text-white">{pounds(due.totalPence)}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-base font-bold text-[#7DB00E]">
                              {pounds(due.depositPence)} today
                            </p>
                            <p className="text-[11px] text-slate-400">
                              {paymentOption === 'pay_in_full'
                                ? 'Nothing left to pay.'
                                : `Balance ${pounds(due.totalPence - due.depositPence)} when the work is done.`}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={pay.isPending}
                          onClick={startPayment}
                          className="w-full h-14 rounded-2xl font-bold text-lg bg-[#FFE500] hover:brightness-[0.95] text-handy-navy transition-all inline-flex items-center justify-center gap-2 disabled:opacity-60"
                        >
                          {chooser === 'exact_date'
                            ? `Book ${shortDay(day!)} · pay ${pounds(due.depositPence)} ${paymentOption === 'pay_in_full' ? 'in full' : 'deposit'}`
                            : chooser === 'up_to_dates'
                              ? `Hold my dates · pay ${pounds(due.depositPence)} ${paymentOption === 'pay_in_full' ? 'in full' : 'deposit'}`
                              : `Hold my place · pay ${pounds(due.depositPence)} ${paymentOption === 'pay_in_full' ? 'in full' : 'deposit'}`}
                          <ChevronRight className="w-5 h-5" aria-hidden="true" />
                        </button>
                        <p className="text-[11px] text-center mt-1 leading-relaxed text-slate-500">
                          {chooser === 'exact_date'
                            ? `Books ${bookingLabel([day!], slot!)}. We keep it for you while you pay.`
                            : 'We hold your place while you pay. Payment confirms it.'}{' '}
                          Pay through the {view.business.name} booking page: your job and payment stay on one
                          record. Move your date free at least 24 hours ahead; £15 inside 24 hours.
                        </p>
                      </div>
                    </motion.div>
                  ) : (
                    <p className="text-[11px] text-center leading-relaxed text-slate-400">
                      {!tenantGiven
                        ? 'Give your tenant’s first name and mobile number to carry on.'
                        : priority && day && slot && !earlyStart
                          ? 'Tick the box to ask us to start within your cancellation period.'
                          : chooser === 'up_to_dates'
                            ? 'Pick your dates to hold and pay. There is no pay-later option.'
                            : 'Pick a date to book and pay the deposit in one step. There is no pay-later option.'}
                    </p>
                  )}
                  <Protection businessName={view.business.name} trust={view.trust} />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      {!view.checkout && (
        <StickyBar
          lockedUntil={view.priceLockedUntil}
          totalPence={quote.totalPence}
          priceCardRef={priceCardRef}
          echo={echo}
          depositPence={deposit}
          balancePence={balance}
          onChange={() => dateSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          onAction={() => {
            track?.({ name: 'book_tapped' });
            (ready ? bookSectionRef : dateSectionRef).current?.scrollIntoView({
              behavior: 'smooth',
              block: ready ? 'start' : 'center',
            });
          }}
        />
      )}
    </QuoteTimer>
  );
}

export function PriceAdjustments({ adjustments }: { adjustments: Quote['adjustments'] }) {
  if (!adjustments?.length) return null;
  return (
    <ul aria-label="Price adjustments" className="my-3 space-y-2 text-left text-xs text-slate-300">
      {adjustments.map((adjustment, index) => (
        <li key={`${adjustment.label}-${index}`}>
          <div className="flex justify-between gap-3">
            <span>{adjustment.label}</span>
            <span>
              {adjustment.pence < 0 ? '−' : '+'}
              {pounds(Math.abs(adjustment.pence))}
            </span>
          </div>
          <p className="text-slate-400">{adjustment.reason}</p>
        </li>
      ))}
    </ul>
  );
}

/**
 * The agreed price once the quote is booked or has lapsed: the old card's price column, in its
 * dark theme, with the jobs as they were answered. Nothing on it can be changed.
 */
export function AgreedPrice({ view, quote }: { view: QuotePageView; quote: Quote }) {
  return (
    <section
      aria-label="Your price"
      className="text-center bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 rounded-3xl shadow-2xl p-6"
    >
      <div className="text-slate-400 text-sm mb-1">
        {view.customerFirstName ? `${view.customerFirstName}, your quote` : 'Your quote'}
      </div>
      <span className="text-5xl font-black tabular-nums text-white">{pounds(quote.totalPence)}</span>
      <div className="text-xs mt-1 leading-snug">
        <span className="font-bold text-white">All-in fixed price.</span>
      </div>
      <p className="text-[11px] text-slate-400">
        {quote.vatPence > 0 ? `Includes ${pounds(quote.vatPence)} VAT` : 'No VAT to add'}
      </p>
      <PriceAdjustments adjustments={quote.adjustments} />
      <Lines
        quote={{ ...quote, answerable: false }}
        declined={[]}
        onCross={() => undefined}
        onKeep={() => undefined}
        gift={null}
        onRemoveGift={undefined}
        giftStillYours={null}
        options={null}
        totalPence={quote.totalPence}
      />
    </section>
  );
}

/** The old card's included-as-standard strip, homeowner set: what makes a cheaper quote not like for like. */
export const CHIPS = [
  { icon: <Tag aria-hidden="true" />, label: 'Fixed price' },
  { icon: <RotateCcw aria-hidden="true" />, label: 'Handy Guarantee' },
  { icon: <CalendarCheck aria-hidden="true" />, label: 'On schedule' },
];

/**
 * The old card's cover pill under the price ("£2M public liability · underwritten by AXA"), with
 * what the business has set: what it covers (`coverLabel`), and its insurer when it has entered
 * current proof.
 */
export function CoverBadge({ trust }: { trust: QuotePageView['trust'] }) {
  const label = coverLabel(trust);
  if (!label) return null;
  return (
    <div className="mt-2 flex justify-center">
      <span className="inline-flex items-center gap-2 rounded-full border px-2.5 py-1 border-white/15 bg-white/5 text-slate-200">
        {isAxa(trust) ? (
          <AxaMark className="h-6 w-6" />
        ) : (
          <ShieldCheck className="h-4 w-4 text-[#7DB00E]" aria-hidden="true" />
        )}
        <span className="text-[11px] font-medium leading-tight">
          {label}
          {trust?.insurance && (
            <span className="text-slate-400"> · underwritten by {trust.insurance.insurer}</span>
          )}
        </span>
      </span>
    </div>
  );
}

/**
 * The cue above the grid. The old card counted the dates left this week from the live diary; this
 * one counts the days on offer in the next seven, and says nothing it cannot count.
 */
function WeekCue({ days }: { days: Day[] }) {
  const now = useNow(60_000);
  const weekEnd = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
  const left = days.filter((d) => d.day <= weekEnd).length;
  return left > 0 ? (
    <>
      <span className="relative flex h-2.5 w-2.5 flex-shrink-0" aria-hidden="true">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#7DB00E] opacity-75" />
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#7DB00E]" />
      </span>
      <span>
        Only {left} date{left === 1 ? '' : 's'} left this week
      </span>
    </>
  ) : (
    <>
      <Calendar className="w-4 h-4 text-[#7DB00E] flex-shrink-0" aria-hidden="true" />
      <span className="font-medium">Here's where I can fit you in</span>
    </>
  );
}

/**
 * One date tier, in the old card's "Flexible — first day we're nearby" tile: Pick a Day (one date,
 * the full price), Flex (offer up to N dates, the route picks one), Relax (no date; the business
 * picks one in the window and confirms it ahead) and Priority (the next working day, at its
 * published premium). The tiers, their prices and their days are the API's.
 */
function FlexTile({
  tier,
  pricesExact,
  on,
  handymanName,
  daytimeOnly = false,
  onChoose,
}: {
  tier: Tier;
  pricesExact: boolean;
  on: boolean;
  handymanName: string | null;
  /** Where the quote offers evenings, Let us pick is still a daytime visit. */
  daytimeOnly?: boolean;
  onChoose: () => void;
}) {
  const premium = tier.premiumPence !== undefined;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onChoose}
      className={`relative w-full rounded-xl p-3 text-left mb-3 transition-[background-color,border-color,box-shadow,color] duration-300 ease-out active:scale-[0.99] ${
        on
          ? `${premium ? 'bg-amber-500/15 border-2 border-amber-500 ring-2 ring-amber-500' : 'bg-[#7DB00E]/15 border-2 border-[#7DB00E] ring-2 ring-[#7DB00E]'} ring-offset-2 ring-offset-slate-900`
          : 'bg-white/[0.04] border-2 border-white/10'
      }`}
    >
      {tier.popular && (
        <span className="absolute -top-2 right-3 text-[9px] font-extrabold uppercase tracking-wide bg-[#FFE500] text-handy-navy px-1.5 py-0.5 rounded">
          Most popular
        </span>
      )}
      <div className="flex items-center gap-2">
        <span
          className={`shrink-0 w-5 h-5 rounded-md border-2 flex items-center justify-center ${on ? (premium ? 'bg-amber-500 border-amber-500' : 'bg-[#7DB00E] border-[#7DB00E]') : 'border-white/40'}`}
        >
          {on && <Check className="w-3 h-3 text-white" strokeWidth={3} aria-hidden="true" />}
        </span>
        <span className="text-[13px] font-bold text-white">
          {tier.label} — {tier.summary.charAt(0).toLowerCase() + tier.summary.slice(1)}
        </span>
        <span
          className={`ml-auto shrink-0 text-[10px] px-1.5 py-0.5 rounded-full font-bold ${premium ? 'bg-amber-500 text-white' : tier.discountBps > 0 ? 'bg-[#7DB00E] text-white' : 'bg-white/10 text-slate-200'}`}
        >
          {tier.discountBps > 0
            ? tier.discountLabel
            : premium
              ? `+${pounds(tier.premiumPence!)}`
              : 'Full price'}
        </span>
      </div>
      <p className="text-[10.5px] leading-snug mt-1 text-slate-400">
        {tierHelp(tier, handymanName)}
        {daytimeOnly ? ' A daytime visit.' : ''}
        {pricesExact ? ` ${pounds(tier.totalPence)} in all.` : ''}
      </p>
      {on && tier.chooser !== 'exact_date' && (
        <p className="text-[10.5px] leading-snug mt-1 font-semibold text-[#a3d04a]">
          {tier.chooser === 'up_to_dates'
            ? 'Tap the dates that suit you below. We confirm one of them.'
            : `We'll confirm your day at least ${tier.confirmNoticeHours} hours ahead.`}
        </p>
      )}
    </button>
  );
}

/** What a tier asks of the customer, under its name. */
export function tierHelp(tier: Tier, handymanName: string | null): string {
  const who = handymanName ? `${handymanName}'s` : 'the handyman’s';
  if (tier.premiumPence !== undefined)
    return `The next working day or within 48 hours, for ${pounds(tier.premiumPence)} more (${tier.premiumLabel ?? 'on labour'}).`;
  if (tier.chooser === 'exact_date') return 'You pick one date, at the full price.';
  if (tier.chooser === 'up_to_dates')
    return `Pick up to ${tier.maxDates} dates within ${tier.windowDays} days. We hold the one that best fits ${who} route.`;
  return `Any day in the next ${tier.windowDays} days: we pick the one on ${who} round and confirm it ${tier.confirmNoticeHours} hours ahead.`;
}

/** The old card's date grid: four across, a tapped date splitting into its morning and afternoon. */
function DateGrid({
  days,
  flex,
  day,
  slot,
  pending,
  premiumPence,
  onTap,
  onPart,
}: {
  days: Day[];
  /** The dates picked while Flex is chosen, in the order picked; null otherwise. */
  flex: string[] | null;
  day: string | null;
  slot: DiarySlot | null;
  pending: string | null;
  /** Set while Priority is chosen: its days carry the old grid's PRIORITY badge and the premium. */
  premiumPence: number | undefined;
  onTap: (date: Day) => void;
  onPart: (date: Day, part: DiarySlot) => void;
}) {
  return (
    <div className="overflow-hidden -mx-1.5 px-1.5 py-1.5">
      <ul className="grid grid-cols-4 gap-2" aria-label={flex ? 'Dates that suit you' : 'Dates on offer'}>
        {days.map((d) => {
          const at = flex ? flex.indexOf(d.day) : -1;
          const isSelected = flex ? at >= 0 : d.day === day;
          const isPriority = premiumPence !== undefined;
          if (!flex && pending === d.day) {
            return (
              <li
                key={d.day}
                className="flex flex-col gap-0.5"
                role="group"
                aria-label={`Time on ${shortDay(d.day)}`}
              >
                <div className="text-[10px] font-semibold text-center py-0.5 rounded-t-xl bg-amber-500/30 text-amber-300">
                  {WEEKDAY.format(noon(d.day))} {DATE.format(noon(d.day))}
                </div>
                {d.slots.map((part, index) => (
                  <button
                    key={part}
                    type="button"
                    aria-label={`${SLOT_LABELS[part].name}, ${SLOT_LABELS[part].hours}`}
                    onClick={() => onPart(d, part)}
                    className={`py-2 text-center transition-all bg-white/10 text-white hover:bg-[#7DB00E] hover:text-slate-900 ${index === d.slots.length - 1 ? 'rounded-b-xl' : 'rounded-none'}`}
                  >
                    <div className="font-bold text-xs">
                      {part === 'am'
                        ? 'AM'
                        : part === 'pm'
                          ? 'PM'
                          : part === 'evening'
                            ? 'Evening'
                            : 'All day'}
                    </div>
                    <div className="text-[9px] opacity-60">{SLOT_LABELS[part].hours}</div>
                  </button>
                ))}
              </li>
            );
          }
          return (
            <li key={d.day}>
              <button
                type="button"
                aria-pressed={isSelected}
                aria-label={`${shortDay(d.day)}${isPriority ? ', Priority' : d.band?.label ? `, ${d.band.label}` : ''}`}
                onClick={() => onTap(d)}
                className={`w-full p-3 rounded-xl text-center transition-all relative min-h-[97px] flex flex-col items-center justify-center ${
                  isSelected
                    ? 'bg-[#7DB00E] text-slate-900 ring-2 ring-[#7DB00E] ring-offset-2 ring-offset-slate-900'
                    : isPriority
                      ? 'date-card-shimmer bg-amber-500/20 text-white hover:bg-amber-500/30 border border-amber-500/50'
                      : 'date-card-shimmer bg-white/10 backdrop-blur-md border border-white/10 text-white hover:bg-white/20'
                }`}
              >
                {isPriority && !isSelected && (
                  <div className="absolute -top-1.5 left-1/2 -translate-x-1/2 text-[8px] font-bold bg-amber-500 text-white px-1.5 py-0.5 rounded">
                    PRIORITY
                  </div>
                )}
                {at >= 0 && (
                  <div className="absolute -top-1.5 left-1/2 -translate-x-1/2 text-[8px] font-bold bg-white text-slate-900 px-1.5 py-0.5 rounded">
                    {ORDINALS[at]}
                  </div>
                )}
                <div className="text-xs font-medium">{WEEKDAY.format(noon(d.day))}</div>
                <div className="text-lg font-bold leading-tight">{DATE.format(noon(d.day))}</div>
                <div className="text-[10px] font-medium opacity-75">{MONTH.format(noon(d.day))}</div>
                {isSelected && !flex && slot ? (
                  <div className="text-[9px] font-bold mt-0.5 text-slate-900">{SLOT_LABELS[slot].name}</div>
                ) : isPriority && premiumPence ? (
                  <div className="text-[10px] mt-0.5 text-amber-400">+{pounds(premiumPence)}</div>
                ) : !isSelected && d.slots.length > 0 && d.slots.every((part) => part === 'evening') ? (
                  <div className="text-[10px] mt-0.5 font-semibold leading-tight text-amber-400">Evening</div>
                ) : d.band?.label && !isSelected ? (
                  <div
                    className={`text-[10px] mt-0.5 font-semibold leading-tight ${d.band.pence > 0 ? 'text-amber-400' : 'text-[#a3d65f]'}`}
                  >
                    {d.band.label}
                  </div>
                ) : d.reason && !isSelected ? (
                  <div className="text-[9px] mt-0.5 text-[#a3d65f] leading-tight">{d.reason}</div>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The jobs, the gift, the materials, the extras and the total: the old price column's lower half. */
export function Lines({
  quote,
  declined,
  onCross,
  onKeep,
  gift,
  onRemoveGift,
  giftStillYours,
  options,
  totalPence,
  afterTotal = null,
  alsoPence = 0,
  stepPence: knownStepPence,
  keptPrices = null,
  label = 'The jobs on your quote',
  tags,
}: {
  quote: Quote;
  /** The list's name, where it is not the quote's own jobs. */
  label?: string;
  /** A word over a job, by its key. */
  tags?: ReadonlyMap<string, string>;
  /** The API's price for each job kept, for this choice, where it differs from the quote's own. */
  keptPrices?: ReadonlyMap<string, number> | null;
  /** What sits straight under the total: the Express page puts the card marks there. */
  afterTotal?: ReactNode;
  /** What `options` lists as charged on top of the jobs, so the list adds up to the total. */
  alsoPence?: number;
  /** What the step took off the total, where the API says; otherwise it is inferred from the gap. */
  stepPence?: number;
  declined: readonly string[];
  onCross: (key: string) => void;
  /** Keep this option of an either-or pair. */
  onKeep: (line: QuotePageLine) => void;
  gift: { option: GiftOption; paused: boolean; minQuotePence: number; name?: string } | null;
  onRemoveGift: (() => void) | undefined;
  giftStillYours: ReactNode;
  options: ReactNode;
  totalPence: number | null;
}) {
  const out = leftOut(quote.lines, quote.answerable ? declined : []);
  const leftOff = (line: QuotePageLine) =>
    line.answer !== null ? line.answer === 'declined' : out.has(line.key);
  const kept = quote.lines.filter((line) => !leftOff(line));
  // An option not picked is no job put off: only a line crossed off is saved for another visit.
  const crossedOff = quote.lines.filter((line) => !line.eitherOr && leftOff(line));
  const saved = crossedOff.length;
  const materials = kept.flatMap((line) => line.materials ?? []);
  // Only a job is crossed: a welcome gift and a chosen service option have their own controls, and
  // the last job kept stays, so the visit is never empty (the API refuses it too).
  const isJob = (line: QuotePageLine) => line.giftListPricePence === undefined && !line.serviceOption;
  const keptJobs = kept.filter(isJob).length;
  const crossable = quote.answerable && keptJobs + crossedOff.filter(isJob).length >= 2;
  const priced = (line: QuotePageLine) =>
    !leftOff(line) && keptPrices?.has(line.key) ? { ...line, pricePence: keptPrices.get(line.key)! } : line;
  // The £50 step is the gap the listed jobs leave to the total, where it is exactly the step's.
  const stepPence =
    totalPence === null
      ? 0
      : (knownStepPence ??
        impliedStepPence(
          kept.reduce((sum, line) => sum + priced(line).pricePence, 0) + alsoPence,
          totalPence,
        ));
  // The two options of a pair arrive one after the other and share one place in the list.
  const rows: QuotePageLine[][] = [];
  for (const line of quote.lines) {
    const last = rows.at(-1);
    if (line.eitherOr && last?.[0]?.eitherOr?.group === line.eitherOr.group) last.push(line);
    else rows.push([line]);
  }
  return (
    <div className="mt-3 pt-3 border-t text-left border-white/10">
      <ul className="space-y-1.5" aria-label={label}>
        {rows.map((row) => {
          const [line] = row as [QuotePageLine, ...QuotePageLine[]];
          if (line.eitherOr)
            return (
              <li key={line.eitherOr.group}>
                <fieldset className="rounded-lg border border-dashed border-[#FACC15]/40 p-1.5 space-y-1.5">
                  <legend className="px-1 text-[11px] font-semibold uppercase tracking-wide text-[#FACC15]">
                    Choose one of these two
                  </legend>
                  {row.map((option) => (
                    <LineRow
                      key={option.key}
                      line={priced(option)}
                      collapsible={quote.lines.length >= FOLD_FROM}
                      crossed={false}
                      onCross={undefined}
                      choice={{
                        group: `either-or-${line.eitherOr!.group}`,
                        chosen: !leftOff(option),
                        onChoose: quote.answerable ? () => onKeep(option) : undefined,
                      }}
                    />
                  ))}
                </fieldset>
              </li>
            );
          const crossed = leftOff(line);
          return (
            <li key={line.key}>
              <LineRow
                line={priced(line)}
                collapsible={quote.lines.length >= FOLD_FROM}
                crossed={crossed}
                tag={tags?.get(line.key)}
                onCross={
                  crossable && isJob(line) && line.answer === null && !(keptJobs === 1 && !crossed)
                    ? () => onCross(line.key)
                    : undefined
                }
              />
            </li>
          );
        })}
        {gift && (
          <li aria-label={gift.name ?? 'Your welcome gift'}>
            <GiftRow {...gift} onRemove={onRemoveGift} />
          </li>
        )}
      </ul>
      {giftStillYours}
      <section aria-label="Materials" className="mt-3 pt-3 border-t border-white/10">
        <p className="text-[11px] font-semibold uppercase tracking-wide mb-2 text-slate-400">Materials</p>
        {materials.length === 0 ? (
          <p className="text-[12px] text-slate-300">No materials needed for this work.</p>
        ) : (
          <ul className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {materials.map((m, i) => (
              <li key={`${m.name}-${i}`} className="flex items-center gap-2 rounded-lg p-2 bg-white/5">
                <span
                  className="h-10 w-10 rounded shrink-0 flex items-center justify-center text-sm bg-white/10"
                  aria-hidden="true"
                >
                  🧱
                </span>
                <span className="text-[12px] leading-snug line-clamp-2 text-slate-200">
                  {m.name}
                  {m.quantity !== 1 ? ` × ${m.quantity}` : ''}
                  {m.estimate && (
                    <span className="ml-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#FACC15]">
                      Estimate
                    </span>
                  )}
                  {m.customerSupplies && (
                    <span className="ml-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      You supply
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {materials.some((m) => m.estimate) && (
          <p className="text-[10.5px] text-slate-400 mt-2">
            An estimate is an allowance for a part we confirm before the work. If the real part costs more, we
            ask you first.
          </p>
        )}
      </section>
      {options}
      {quote.included && (
        <p className="mt-2 text-[12px] font-medium text-slate-300">
          Arranging access and a photo report are included.
        </p>
      )}
      {stepPence > 0 && (
        <p className="mt-2 flex justify-between text-[12px] font-medium tabular-nums text-[#7DB00E]">
          <span>Rounded down for you</span>
          <span>−{pounds(stepPence)}</span>
        </p>
      )}
      <div className="mt-2 pt-2 border-t flex justify-between items-center font-bold border-white/10">
        <span className="text-white">{saved > 0 ? 'This visit' : 'Total'}</span>
        <span className="text-[#7DB00E] text-lg tabular-nums">
          {totalPence === null ? '…' : pounds(totalPence)}
        </span>
      </div>
      {afterTotal}
      {quote.answerable && saved > 0 && (
        <p className="text-[10.5px] text-slate-400 mt-1.5" role="status">
          {saved} job{saved === 1 ? '' : 's'} saved for another visit. Full quote{' '}
          {pounds([...kept, ...crossedOff].reduce((sum, line) => sum + line.pricePence, 0))}.
        </p>
      )}
    </div>
  );
}

/**
 * One job: the old `QuoteLineRow`. The category tile, the title and the all-in price, the
 * labour and materials split, "What we'll do", "Priced assuming" and "Not included". A recorded answer shows on
 * the row; the cross saves an unanswered job for another visit, and the last one stays.
 */
function LineRow({
  line,
  collapsible,
  crossed,
  onCross,
  choice,
  tag,
}: {
  line: QuotePageLine;
  tag?: string | undefined;
  collapsible: boolean;
  crossed: boolean;
  onCross: (() => void) | undefined;
  /** Set on an option of an either-or pair: whether it is the one kept, and how to keep it. */
  choice?: { group: string; chosen: boolean; onChoose: (() => void) | undefined };
}) {
  const [expanded, setExpanded] = useState(false);
  const open = crossed ? false : collapsible ? expanded : true;
  const assumptions = line.assumptions ?? [];
  const steps = line.steps ?? [];
  const materialsPence = line.materialsPence ?? 0;
  const labourPence = Math.max(0, line.pricePence - materialsPence);
  const isWork = line.giftListPricePence === undefined && !line.serviceOption;
  const isGift = line.giftListPricePence !== undefined;
  const hasContent = steps.length > 0 || assumptions.length > 0 || line.notIncluded.length > 0;
  const conditions = assumptions.length + line.notIncluded.length;
  const headerProps = collapsible
    ? {
        onClick: () => setExpanded((o) => !o),
        role: 'button',
        tabIndex: 0,
        'aria-expanded': open,
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((o) => !o);
          }
        },
      }
    : {};
  return (
    <div
      className={`rounded-lg overflow-hidden ${choice && !choice.chosen ? 'bg-white/5' : 'bg-[#FACC15]/[0.16]'}`}
    >
      <div
        {...headerProps}
        className={`w-full flex items-center gap-2.5 px-2.5 py-2 text-left ${collapsible ? 'active:scale-[0.995] transition-transform cursor-pointer' : ''}`}
      >
        {choice && (
          // The row opens and shuts on a click or a key: neither may reach it from the radio.
          <label
            className="shrink-0 w-11 h-11 -m-2.5 mr-[-8px] flex items-center justify-center cursor-pointer"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <input
              type="radio"
              name={choice.group}
              checked={choice.chosen}
              disabled={!choice.onChoose}
              onChange={() => choice.onChoose?.()}
              aria-label={`Keep ${line.description}`}
              className="w-5 h-5 accent-[#7DB00E]"
            />
          </label>
        )}
        <div className="shrink-0 w-8 h-8 rounded-md flex items-center justify-center bg-[#FACC15]/15 ring-1 ring-[#FACC15]/25">
          <CategoryIcon category={line.category} className="w-4 h-4 text-slate-300" />
        </div>
        <div className="min-w-0 flex-1">
          {isGift && (
            <span className="block text-[10px] font-extrabold uppercase tracking-widest text-[#a3d65f]">
              Your welcome gift
            </span>
          )}
          {tag && (
            <span className="block text-[10px] font-extrabold uppercase tracking-widest text-[#FFE500]">
              {tag}
            </span>
          )}
          <span
            className={`text-[13px] font-semibold text-pretty ${open ? 'break-words' : 'line-clamp-2'} ${crossed ? 'line-through opacity-50 blur-[0.7px]' : ''} text-slate-100`}
          >
            {line.description}
          </span>
          {isWork && !crossed && (
            <p className="text-[11px] font-medium tabular-nums mt-0.5 text-slate-300">
              Labour {pounds(labourPence)} · Materials {pounds(materialsPence)} included
            </p>
          )}
          {line.answer && !isGift && (
            <span
              className={`block text-[10px] font-semibold uppercase tracking-wide mt-0.5 ${line.answer === 'accepted' ? 'text-[#a3d65f]' : 'text-slate-400'}`}
            >
              {line.answer === 'accepted'
                ? line.serviceOption
                  ? 'Added to your visit'
                  : 'Approved'
                : 'Declined: left for another visit'}
            </span>
          )}
        </div>
        <span className="shrink-0 flex flex-col sm:flex-row items-end sm:items-center gap-1 sm:gap-2">
          {isGift ? (
            <span className="flex items-center gap-1.5">
              <s className="text-[13px] tabular-nums text-slate-500">{pounds(line.giftListPricePence!)}</s>
              <span className="inline-flex items-center rounded-full bg-[#7DB00E] px-2.5 py-1 text-[11px] font-extrabold tracking-wide text-white">
                FREE
              </span>
            </span>
          ) : (
            <span
              className={`text-[14px] font-bold tabular-nums ${crossed ? 'line-through opacity-50 blur-[0.7px]' : ''} ${choice && !choice.chosen ? 'text-slate-400' : 'text-[#a3d65f]'}`}
            >
              {pounds(line.pricePence)}
            </span>
          )}
          {crossed && (
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Saved</span>
          )}
          {collapsible && !crossed && (
            <ChevronDown
              className={`w-4 h-4 transition-transform duration-300 ${open ? 'rotate-180' : ''} text-slate-500`}
              aria-hidden="true"
            />
          )}
          {onCross && (
            // A 44px tap target around the old card's 24px circle, so the row keeps its look.
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCross();
              }}
              aria-pressed={crossed}
              aria-label={
                crossed
                  ? `Add ${line.description} back to this visit`
                  : `Cross off ${line.description}: save it for another visit`
              }
              className="group w-11 h-11 -m-2.5 flex items-center justify-center"
            >
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center border transition-colors ${crossed ? 'border-[#7DB00E]/60 text-[#a3d65f] group-hover:bg-[#7DB00E]/15' : 'border-white/20 text-slate-400 group-hover:border-red-400 group-hover:text-red-300'}`}
              >
                {crossed ? (
                  <RotateCcw className="w-3 h-3" strokeWidth={2.5} aria-hidden="true" />
                ) : (
                  <X className="w-3 h-3" strokeWidth={2.5} aria-hidden="true" />
                )}
              </span>
            </button>
          )}
        </span>
      </div>
      {!open && !crossed && (steps.length > 0 || conditions > 0) && (
        <p className="px-2.5 pb-2 text-[10.5px] text-slate-400">
          {steps.length > 0 && conditions > 0
            ? 'What we’ll do and the conditions: tap to read them'
            : steps.length > 0
              ? 'What we’ll do: tap to read the steps'
              : 'Priced with conditions: tap to read them'}
        </p>
      )}
      {(collapsible || hasContent) && (
        <div
          className={`grid transition-[grid-template-rows] duration-300 ease-out ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}
        >
          <div className="overflow-hidden">
            <div className="px-2.5 pb-2.5 flex flex-col gap-1.5">
              {steps.length > 0 && <Steps steps={steps} />}
              {conditions > 0 && (
                <Details
                  description={line.description}
                  assumptions={assumptions}
                  notIncluded={line.notIncluded}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** A step reads "Lead: what is done"; the lead is bold. A step with no lead reads as it is. */
function stepParts(step: string): { lead: string | null; rest: string } {
  const at = step.indexOf(':');
  if (at <= 0 || at > 30) return { lead: null, rest: step };
  return { lead: step.slice(0, at).trim(), rest: step.slice(at + 1).trim() };
}

/**
 * A step's colour down the list: white at the top, easing to the last step's softer grey. The last
 * stop is a mix of slate-300 and slate-400 that still reads at better than 4.5:1 on the job row
 * (WCAG AA for small text), so the fade guides the eye without hiding anything.
 */
export function stepTone(index: number, count: number): string {
  const share = count <= 1 ? 100 : Math.round(100 - (index / (count - 1)) * 100);
  return `color-mix(in srgb, var(--white) ${share}%, ${STEP_LAST})`;
}
const STEP_LAST = 'color-mix(in srgb, var(--slate-300) 70%, var(--slate-400))';

/** What will be done on the line: short bullets, always shown, fading from white down the list. */
function Steps({ steps }: { steps: string[] }) {
  return (
    <div className="mt-1">
      <p className="text-[10px] font-semibold uppercase tracking-wide mb-1 text-slate-400">What we’ll do</p>
      <ul className="flex flex-col gap-1" aria-label="What we’ll do">
        {steps.map((step, index) => {
          const { lead, rest } = stepParts(step);
          return (
            <li
              key={`${index}-${step}`}
              className="text-[12.5px] leading-snug flex items-start gap-2"
              style={{ color: stepTone(index, steps.length) }}
            >
              <span className="shrink-0 mt-[6px] w-1.5 h-1.5 rounded-full bg-current" aria-hidden="true" />
              <span>
                {lead && <strong className="font-semibold">{lead}:</strong>} {rest}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * What the price assumes and what it leaves out, folded under the steps: one tap opens both as two
 * short labelled lists. Closed until she asks, so the job reads as what will be done.
 */
function Details({
  description,
  assumptions,
  notIncluded,
}: {
  description: string;
  assumptions: string[];
  notIncluded: string[];
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-0.5">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Details for ${description}: what the price assumes and what is not included`}
        className="inline-flex items-center gap-1 min-h-[32px] -ml-0.5 px-0.5 text-[11.5px] font-semibold text-slate-300 underline-offset-2 hover:underline"
      >
        Details
        <ChevronDown
          className={`w-3.5 h-3.5 transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      <div id={id} hidden={!open}>
        {open && (
          <div className="mt-0.5 rounded-md px-2 py-1.5 border bg-white/[0.03] border-white/10 flex flex-col gap-1.5">
            {assumptions.length > 0 && <Conditions title="Priced assuming" items={assumptions} />}
            {notIncluded.length > 0 && <Conditions title="Not included" items={notIncluded} />}
          </div>
        )}
      </div>
    </div>
  );
}

function Conditions({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-wide mb-0.5 text-slate-400">{title}</p>
      <ul className="flex flex-col gap-0.5" aria-label={`${title}: ${items.join(', ')}`}>
        {items.map((item) => (
          <li key={item} className="text-[11.5px] leading-snug flex items-start gap-1.5 text-slate-300">
            <span className="shrink-0 mt-[5px] w-1 h-1 rounded-full bg-current opacity-60" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The welcome gift as a line of the visit, in the old card's green gift row. */
function GiftRow({
  option,
  paused,
  minQuotePence,
  name,
  onRemove,
}: {
  option: GiftOption;
  paused: boolean;
  minQuotePence: number;
  name?: string;
  onRemove: (() => void) | undefined;
}) {
  return (
    <div
      className={`relative rounded-lg overflow-hidden ring-1 ${paused ? 'ring-amber-400/50' : 'ring-[#7DB00E]/40 bg-[#7DB00E]/[0.12]'}`}
    >
      <div
        className={`w-full flex items-center gap-2.5 px-2.5 py-2.5 text-left transition-[filter,opacity] duration-300 ${paused ? 'blur-[2px] opacity-40 pointer-events-none select-none' : ''}`}
      >
        <div className="shrink-0 w-9 h-9 rounded-lg bg-[#7DB00E] flex items-center justify-center shadow-[0_2px_8px_rgba(125,176,14,0.35)]">
          <Gift className="w-[18px] h-[18px] text-white" strokeWidth={2.25} aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <span className="block text-[10px] font-extrabold uppercase tracking-widest text-[#a3d65f]">
            {name ?? 'Your welcome gift'}
          </span>
          <span className="block text-[14px] font-bold leading-snug break-words text-balance text-white">
            {option.label}
          </span>
          <p className="text-[11px] leading-snug mt-0.5 text-slate-400">Done on the same visit — on us.</p>
        </div>
        <span className="shrink-0 flex items-center gap-1.5">
          <s className="text-[13px] tabular-nums text-slate-500">{pounds(option.listPricePence)}</s>
          <span className="inline-flex items-center rounded-full bg-[#7DB00E] px-2.5 py-1 text-[11px] font-extrabold tracking-wide text-white">
            FREE
          </span>
        </span>
      </div>
      {paused && (
        <div className="absolute inset-0 flex items-center justify-center px-3" role="status">
          <div className="rounded-full bg-amber-400 px-3.5 py-1.5 text-center shadow-lg">
            <p className="text-[12px] font-extrabold leading-snug text-slate-900">
              Gift paused — add a job back to keep it (visits {pounds(minQuotePence)}+)
            </p>
          </div>
        </div>
      )}
      {onRemove && !paused && (
        <button
          type="button"
          onClick={onRemove}
          className="w-full pb-2 text-[11px] text-slate-400 underline underline-offset-2 hover:text-white"
        >
          Remove my gift
        </button>
      )}
    </div>
  );
}

/** The welcome gift, still on offer on the card when it was passed over at the start. */
function GiftStillYours({
  offer,
  onPick,
}: {
  offer: NonNullable<QuotePageView['welcomeGift']>;
  onPick: (gift: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-label="Your welcome gift is still yours"
      className="mt-3 rounded-lg ring-1 ring-[#7DB00E]/40 bg-[#7DB00E]/[0.12] overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="w-full flex items-center gap-2.5 px-2.5 py-2.5 text-left"
      >
        <span className="shrink-0 w-9 h-9 rounded-lg bg-[#7DB00E] flex items-center justify-center shadow-[0_2px_8px_rgba(125,176,14,0.35)]">
          <Gift className="w-[18px] h-[18px] text-white" strokeWidth={2.25} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[10px] font-extrabold uppercase tracking-widest text-[#a3d65f]">
            {offer.offerName ? `${offer.offerName} — still yours` : 'Your welcome gift — still yours'}
          </span>
          <span className="block text-[14px] font-bold leading-snug text-white">One small job, on us</span>
        </span>
        <ChevronDown
          className={`w-4 h-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''} text-slate-400`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <ul className="grid grid-cols-2 gap-2 px-2.5 pb-2.5">
          {offer.options.map((option) => (
            <li key={option.id}>
              <button
                type="button"
                onClick={() => onPick(option.id)}
                className="w-full h-full rounded-lg p-2.5 text-left bg-white/5 ring-1 ring-white/10 hover:ring-[#7DB00E]/60"
              >
                <span className="block text-[12px] font-semibold leading-snug text-slate-100">
                  {option.label}
                </span>
                <span className="mt-1 flex items-center gap-1.5">
                  <s className="text-[11px] text-slate-500">{pounds(option.listPricePence)}</s>
                  <span className="rounded-full bg-[#7DB00E] px-2 py-0.5 text-[10px] font-extrabold text-white">
                    FREE
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The priced service options, in the old card's "add a small job" slot: dashed and navy until it
 * is opened, then the options to tick. Each one's price is the API's for the choice as it stands.
 */
function AddToVisit({
  offered,
  chosen,
  prices,
  disabled,
  onChange,
}: {
  offered: NonNullable<QuotePageView['serviceOptions']>;
  chosen: ServiceOption[];
  prices: { option: ServiceOption; pricePence: number }[] | undefined;
  disabled: boolean;
  onChange: (next: ServiceOption[]) => void;
}) {
  const [open, setOpen] = useState(chosen.length > 0);
  return (
    <div
      className={`mt-3 rounded-lg border-2 border-dashed overflow-hidden ${open ? 'border-[#7DB00E]/30 bg-[#7DB00E]/[0.04]' : 'border-[#7DB00E]/60 bg-[#0f172a]'}`}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full min-h-[48px] px-3 py-2.5 text-left active:scale-[0.99] transition-transform"
      >
        <span className="flex items-center gap-3">
          <span className="shrink-0 w-9 h-9 rounded-lg bg-[#7DB00E] flex items-center justify-center shadow-[0_2px_8px_rgba(125,176,14,0.35)]">
            <Plus className="w-5 h-5 text-white" strokeWidth={2.75} aria-hidden="true" />
          </span>
          <span
            className={`min-w-0 flex-1 text-[15px] font-bold leading-snug text-pretty ${open ? 'text-slate-100' : 'text-white'}`}
          >
            Add to your visit
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''} text-slate-400`}
            aria-hidden="true"
          />
        </span>
        <span className={`block text-[11px] leading-snug mt-1 ${open ? 'text-slate-400' : 'text-slate-300'}`}>
          Same visit, no extra call-out.
        </span>
      </button>
      {open && (
        <ul className="px-3 pb-3 space-y-2" aria-label="Add to your visit">
          {offered.map((o) => {
            const on = chosen.includes(o.option);
            const price = prices?.find((p) => p.option === o.option)?.pricePence;
            return (
              <li key={o.option}>
                <label
                  className={`flex items-start gap-2.5 rounded-lg p-2.5 cursor-pointer ${on ? 'bg-[#FACC15]/[0.16] ring-1 ring-[#7DB00E]/40' : 'bg-white/5'}`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#7DB00E]"
                    checked={on}
                    disabled={disabled}
                    onChange={() =>
                      onChange(on ? chosen.filter((c) => c !== o.option) : [...chosen, o.option])
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold text-slate-100">{o.label}</span>
                    <span className="block text-[11px] leading-snug mt-0.5 text-slate-400">{o.summary}</span>
                  </span>
                  <span className="shrink-0 text-[14px] font-bold tabular-nums text-[#7DB00E]">
                    {optionPriceWords(o, price)}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** A payment the customer started and the provider has not yet said how it ended. */
export function Waiting({
  checkout,
  client,
  onChanged,
  track,
  left = false,
}: {
  checkout: NonNullable<QuotePageView['checkout']>;
  client: QuoteClient;
  onChanged: () => void;
  track?: Track | undefined;
  /** The customer is back from the card page by its back link, so nothing was paid there. */
  left?: boolean;
}) {
  const queries = useQueryClient();
  const section = useRef<HTMLElement>(null);
  const leftCardPage = left && !checkout.wallet;
  // Paying again is what comes next, and this sits below the price with no booking bar while a
  // payment is open, so it is brought into view.
  useEffect(() => {
    if (leftCardPage) section.current?.scrollIntoView?.({ block: 'center' });
  }, [leftCardPage]);
  useEffect(() => track?.({ name: 'payment_waiting' }), [track]);
  const cancel = useMutation({
    mutationFn: () => client.cancel(),
    onSuccess: (next) => queries.setQueryData(['quote'], next),
    onError: (error) => {
      trackFailure(track, 'cancel', error);
      onChanged();
    },
  });
  return (
    <section ref={section} aria-label="Your payment" className="space-y-4">
      <h2
        className="text-sm font-bold uppercase tracking-wide flex items-center gap-2 text-white"
        {...(leftCardPage ? { role: 'status' } : {})}
      >
        <Lock className="w-4 h-4 text-[#7DB00E]" aria-hidden="true" />
        {leftCardPage ? 'Nothing was taken' : 'Payment in progress'}
      </h2>
      <div className="rounded-xl p-4 space-y-3 bg-white/5">
        {leftCardPage ? (
          <p className="text-sm leading-relaxed text-slate-200">
            You left the card page before paying.{' '}
            <span className="font-bold text-white">{bookingLabel([checkout.day], checkout.slot)}</span> is
            held for you until {clockLabel(checkout.holdExpiresAt)}, so you can finish paying now. After that,
            or if you cancel, you can choose again at the same price.
          </p>
        ) : (
          <p className="text-sm leading-relaxed text-slate-200">
            Your payment for{' '}
            <span className="font-bold text-white">{bookingLabel([checkout.day], checkout.slot)}</span> is
            under way. It stays open until {clockLabel(checkout.holdExpiresAt)}; after that, or if you cancel
            it, you can choose again at the same price.
          </p>
        )}
        {/* A wallet payment has no pay page to go back to: it is confirmed, or cancelled here. */}
        {!checkout.wallet && (
          <a
            href={checkout.payUrl}
            onClick={() => track?.({ name: 'payment_resumed' })}
            className="w-full h-14 rounded-2xl font-bold text-lg bg-[#FFE500] hover:brightness-[0.95] text-handy-navy transition-all inline-flex items-center justify-center gap-2"
          >
            Finish paying {pounds(checkout.amountPence)}
            <ChevronRight className="w-5 h-5" aria-hidden="true" />
          </a>
        )}
        <button
          type="button"
          disabled={cancel.isPending}
          onClick={() => {
            track?.({ name: 'payment_cancel_tapped' });
            cancel.mutate();
          }}
          className="w-full rounded-xl border py-3 text-sm font-semibold transition-colors border-white/20 text-slate-200 hover:bg-white/5"
        >
          Cancel this payment and choose again
        </button>
        {cancel.isError && <Alert>{COULD_NOT_CANCEL}</Alert>}
      </div>
    </section>
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-lg px-3 py-2 text-[12px] leading-snug bg-amber-400/10 text-amber-300"
    >
      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/**
 * The old sticky booking bar: what is reserved today on the left, "Approve and pay" on the right,
 * and the date being bought above them. It appears once the price has scrolled past and takes the
 * customer to the date or to "Complete your booking"; it never pays by itself.
 */
function StickyBar({
  lockedUntil,
  totalPence,
  priceCardRef,
  echo,
  depositPence,
  balancePence,
  onChange,
  onAction,
}: {
  lockedUntil: string | null;
  totalPence: number;
  priceCardRef: React.RefObject<HTMLDivElement | null>;
  echo: string;
  depositPence: number | null;
  balancePence: number | null;
  onChange: () => void;
  onAction: () => void;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const check = () => {
      const rect = priceCardRef.current?.getBoundingClientRect();
      if (rect && rect.top < 0) setShown(true);
    };
    window.addEventListener('scroll', check, { passive: true });
    check();
    return () => window.removeEventListener('scroll', check);
  }, [priceCardRef]);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="cq-tw">
      <AnimatePresence>
        {shown && (
          <motion.div
            initial={{ y: 100, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 100, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
            className="fixed bottom-0 left-0 right-0 z-50 safe-area-bottom"
            role="region"
            aria-label="Your booking"
          >
            <TimerProgress lockedUntil={lockedUntil} totalPence={totalPence} />
            <div className="bg-white border-t border-slate-200 shadow-[0_-4px_20px_rgba(0,0,0,0.12)] px-4 py-3">
              <div className="max-w-lg mx-auto space-y-1.5">
                <button
                  type="button"
                  onClick={onChange}
                  className="w-full flex items-center justify-center gap-1.5 text-[12px] font-semibold text-slate-600 leading-none pt-0.5"
                >
                  <Calendar className="w-3.5 h-3.5 text-[#5a8209] shrink-0" aria-hidden="true" />
                  <span className="truncate">{echo}</span>
                  <span className="text-[#5a8209] underline underline-offset-2 shrink-0">Change</span>
                </button>
                <div className="flex items-center gap-3">
                  <div className="shrink-0 text-left leading-none">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                      Reserve
                    </div>
                    <div className="text-2xl font-black text-handy-navy leading-none mt-0.5">
                      {depositPence === null ? '…' : pounds(depositPence)}
                    </div>
                    {balancePence !== null && balancePence > 0 && (
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        +{pounds(balancePence)} on completion
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <button
                      type="button"
                      onClick={onAction}
                      className="w-full h-12 bg-[#FFE500] hover:brightness-[0.95] active:scale-[0.99] text-handy-navy font-black text-base rounded-xl transition-all flex items-center justify-center gap-2 shadow-lg shadow-[#FFE500]/40"
                    >
                      Approve and pay
                      <ChevronRight className="w-5 h-5 shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- the old QuoteTimer frame

interface LockState {
  progress: number;
  borderColor: string;
  glowColor: string;
  pulseSpeed: string;
  timeDisplay: string;
  expired: boolean;
}

/** How much of the price hold is left, in the old timer's colours: amber, then orange, then red. */
function useLock(lockedUntil: string | null, totalPence: number): LockState | null {
  const now = useNow(1_000);
  if (!lockedUntil) return null;
  const secondsLeft = Math.max(0, Math.floor((new Date(lockedUntil).getTime() - now.getTime()) / 1000));
  const duration = priceLockHours(totalPence) * 3600;
  const hours = Math.floor(secondsLeft / 3600);
  const minutes = Math.floor((secondsLeft % 3600) / 60);
  const timeDisplay =
    secondsLeft >= 3600
      ? `${hours}h ${minutes}m`
      : `${String(minutes).padStart(2, '0')}:${String(secondsLeft % 60).padStart(2, '0')}`;
  const late = secondsLeft <= 3600;
  const soon = secondsLeft <= 6 * 3600;
  return {
    progress: Math.min(1, secondsLeft / Math.max(duration, 1)),
    borderColor: late ? '#EF4444' : soon ? '#EA580C' : '#F59E0B',
    glowColor: late ? 'rgba(239, 68, 68, 0.6)' : soon ? 'rgba(234, 88, 12, 0.5)' : 'rgba(245, 158, 11, 0.4)',
    pulseSpeed: late ? '0.8s' : soon ? '1.5s' : '3s',
    timeDisplay,
    expired: secondsLeft === 0,
  };
}

/**
 * The old `QuoteTimer`: a border that drains as the price hold runs down, and the round "PRICE
 * LOCKED" seal on its corner. The hold is the quote's own (`priceLockedUntil`); without one, the
 * card stands in its frame with no seal.
 */
export function QuoteTimer({
  lockedUntil,
  totalPence,
  calm,
  corner = '24px',
  children,
}: {
  lockedUntil: string | null;
  totalPence: number;
  calm: boolean;
  /** The frame's corner radius, as CSS. */
  corner?: string;
  children: ReactNode;
}) {
  const lock = useLock(lockedUntil, totalPence);
  const deg = (lock?.progress ?? 1) * 360;
  const border = lock
    ? `conic-gradient(from 0deg, rgba(200,200,200,0.15) ${360 - deg}deg, ${lock.borderColor} ${360 - deg}deg)`
    : 'rgba(200,200,200,0.15)';
  const live = lock && !lock.expired;
  return (
    <div className="relative">
      <div
        className="relative transition-all duration-1000"
        style={
          {
            borderRadius: corner,
            padding: '5px',
            background: border,
            animation: live && !calm ? `cq-timer-pulse ${lock.pulseSpeed} ease-in-out infinite` : 'none',
            '--timer-glow': lock?.glowColor ?? 'transparent',
          } as React.CSSProperties
        }
      >
        {live && (
          <div
            className="absolute -top-10 -left-2 z-20"
            style={{ animation: calm ? 'none' : `cq-seal-pulse ${lock.pulseSpeed} ease-in-out infinite` }}
            role="timer"
            aria-label={`Price held for ${lock.timeDisplay}`}
          >
            <div
              className="rounded-full"
              style={{
                width: 76,
                height: 76,
                padding: 3,
                background: border,
                boxShadow: calm ? '0 4px 12px rgba(15, 23, 42, 0.25)' : `0 6px 18px ${lock.glowColor}`,
              }}
            >
              <div className="w-full h-full rounded-full bg-slate-900 flex flex-col items-center justify-center gap-0.5 text-center">
                <div className="flex items-center gap-1">
                  <Lock className="w-2.5 h-2.5 text-white" aria-hidden="true" />
                  <span className="text-[9px] font-bold tracking-[0.15em] text-white leading-none">
                    PRICE
                  </span>
                </div>
                <span className="text-[11px] font-black tracking-[0.12em] text-white leading-none">
                  LOCKED
                </span>
                <span
                  className="text-[13px] font-black tabular-nums leading-none mt-0.5 whitespace-nowrap"
                  style={{ color: lock.borderColor }}
                >
                  {lock.timeDisplay}
                </span>
              </div>
            </div>
          </div>
        )}
        <div
          className="relative overflow-hidden transition-all duration-700"
          // Inside the frame's 5px, so the two curves run parallel.
          style={{ borderRadius: `calc(${corner} - 5px)` }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** The thin bar on the sticky booking bar's top edge: the same hold, draining. */
function TimerProgress({ lockedUntil, totalPence }: { lockedUntil: string | null; totalPence: number }) {
  const lock = useLock(lockedUntil, totalPence);
  if (!lock || lock.expired) return null;
  return (
    <div className="h-[4px] w-full" style={{ backgroundColor: 'rgba(0,0,0,0.08)' }}>
      <div
        className="h-full transition-all duration-1000 ease-linear"
        style={{
          width: `${lock.progress * 100}%`,
          backgroundColor: lock.borderColor,
          boxShadow: `0 0 8px ${lock.glowColor}, 0 1px 4px ${lock.glowColor}`,
        }}
      />
    </div>
  );
}
