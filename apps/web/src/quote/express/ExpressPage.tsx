/**
 * The customer's quote page as the Express baseline (docs/handover/quote-express): the quote with
 * every free choice already made, one Book button in a sticky bar, and every other choice one tap
 * away in the bar as it grows.
 *
 * Book opens one ready-to-pay sheet (`CheckoutSheet.tsx`). With that switched off in the settings,
 * Book opens Review and pay and Change grows the bar.
 *
 * The page decides nothing. The price, the deposit, the days and what a choice comes to are what
 * the API answered; paying asks the API to hold the date and start the payment: in the device wallet
 * where the phone has one, else from the provider's card fields in the sheet, else on the provider's
 * card page. Nothing that costs
 * extra is ever chosen for the customer: the day on arrival is a nearby one at the cheaper price,
 * the payment is the deposit, the gift is free, and no add-on is ticked.
 *
 * The sections under the price are shared with the live page: the Handy Guarantee with the cover,
 * the handyman with his trades, the business's example work, why to buy once, the business's Google
 * reviews, and the comparison. The gallery and the reviews are hidden while the business has none.
 */
import {
  QUOTE_CHECKOUT_REFUSALS,
  type QuoteBookBlock,
  type QuoteCheckoutRequest,
  type QuotePageVariation,
  type QuotePageView,
  type ServiceOption,
} from '@handy-os/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import { MessageCircle, ShieldCheck, Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useClock } from '../../lib/clock';
import { QuoteFailure, type QuoteClient } from '../api';
import { clockLabel, firstSlot, pounds, whatsappLink } from '../format';
import { declinedKeys, keepOption, visitLines } from '../eitherOr';
import {
  CHIPS,
  COULD_NOT_PRICE,
  COULD_NOT_START,
  CoverBadge,
  GIFT_GONE,
  Lines,
  OPTION_GONE,
  PriceAdjustments,
  Protection,
  REFUSALS,
  Waiting,
} from '../QuoteCard';
import { CardBrandStrip } from '../CardBrands';
import { TeamStrip } from '../TeamStrip';
import { Reels } from '../Reels';
import { Explanation } from '../QuotePage';
import {
  BuyCheap,
  Compare,
  Footer,
  HandyGuarantee,
  type DaysOnOffer,
  MeetHandyman,
  SocialProof,
  StickyHeader,
  ValueHero,
  WorkGallery,
} from '../Sections';
import '../tailwind.css';
import type { PaidFor } from './BookedSheet';
import {
  checkoutRequestFor,
  choiceLong,
  dateOf,
  eveningOnly,
  receiptRows,
  longDay,
  NO_DAY_MESSAGE,
  NO_DAY_WORDS,
  noDayOnOffer,
  tierNamed,
  WAY_NAMES,
  waysToBook,
  advisedChoice,
  recommendedWayId,
  wayNote,
  wayOfChoice,
  weekdayOf,
  type Quote,
  type VisitChoice,
  type Way,
} from './choice';
import { FlexibleDetail, soonestPriority } from './Choosing';
import { ExtrasBeforeBook, extrasOnCard, WaysToBook } from './Ways';
import { CardFields } from './CardFields';
import {
  CheckoutSheet,
  onlyPriority,
  priorityAmounts,
  type BlockedPress,
  type CardPath,
} from './CheckoutSheet';
import { ExpressBar } from './ExpressBar';
import './express.css';
import { GiftCard, giftTiles } from './GiftCard';
import { ContextNotes, presentationFacts, PresentationAnswers, PresentationLead } from './Presentation';
import { AddressForm } from './AddressForm';
import { ReviewSheet } from './ReviewSheet';
import { useSheetPhase, useStepBack } from './sheetMotion';
import { YourPhotos } from './YourPhotos';
import type { PicksModel } from '../picks/model';
import { trackFailure, useTrackedFailure, type Track } from './track';
import { useExpressChoice } from './useExpressChoice';
import type {
  CardLoader,
  CardSession,
  WalletApproval,
  WalletHandlers,
  WalletKind,
  WalletLoader,
  WalletStart,
} from './wallet';
import { WalletButton } from './WalletButton';
import { rowsAtTier, walletLineItems, walletVisitOptions, type VisitOption } from './walletSheet';

/** The beats of the bar's two messages (the handoff's section 3.3). */
export const EXPRESS_PACE = { toastAfterMs: 1_500, toastForMs: 3_000, nudgeAfterMs: 20_000 };
/** The days the strip under the price shows. */
const STRIP_DAYS = 6;

const PRICE_MOVED = 'The price changed while you were paying, so we stopped. Please check it and book again.';
// The payment already under way sits on the page behind the sheet, so the sheet has to say why it
// started nothing: usually the same quote is being paid in another window or tab.
const PAYMENT_UNDER_WAY =
  'A payment for this quote is already under way, perhaps in another window or tab, so we have not started another. Finish it there, or see its status to cancel it and choose again.';

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short' });

/** Refresh at the deadline rather than ticking the entire price card every second. */
function useHeldUntil(iso: string | null) {
  const clock = useClock();
  const [expired, setExpired] = useState<string | null>(null);
  const until = iso ? Date.parse(iso) : 0;
  useEffect(() => {
    const left = until - clock().getTime();
    if (!iso || !(left > 0)) return;
    const timer = setTimeout(() => setExpired(iso), left);
    return () => clearTimeout(timer);
  }, [iso, until, clock]);
  return iso && expired !== iso && until > clock().getTime()
    ? `${WEEKDAY.format(new Date(iso))} ${clockLabel(iso)}`
    : null;
}

export interface ExpressPageProps {
  view: QuotePageView;
  quote: Quote;
  client: QuoteClient;
  variation: QuotePageVariation;
  /** Send the customer to the provider's card page. */
  onPay: (payUrl: string) => void;
  /** Something changed under the page: read the quote again. */
  onChanged: () => void;
  /** The welcome gift on the visit, by id, or null for none; and a change to it (null is "no thanks"). */
  gift: string | null;
  onGiftChange: (gift: string | null) => void;
  /** A first visit to this link on this browser: the gift's welcome is shown once. */
  firstVisit: boolean;
  track: Track;
  /** Load the provider's wallet. Absent, the page is paid for by card. */
  loadWallet?: WalletLoader | undefined;
  /** Load the provider's card fields. Absent, a card is paid on the provider's own page. */
  loadCard?: CardLoader | undefined;
  /** What became of a payment that did not go through. */
  paymentNotice?: string | null;
  /** The wallet took the payment: show the booked screen and wait for the API to confirm it. */
  onWalletPaid: (paidFor: PaidFor) => void;
  onWalletActive: (active: boolean) => void;
  onWalletFailed: () => void;
  /** Back from the card page by its back link: nothing was paid there. */
  leftPaying?: boolean;
  pace?: typeof EXPRESS_PACE;
  /** The customer-picks model: Handy's price or guide range. Absent where the API has none. */
  picks?: PicksModel | null;
}

type WalletSelection = Pick<VisitOption, 'choice' | 'due' | 'rows'> & {
  request: QuoteCheckoutRequest;
  when: string;
};

export function ExpressPage({
  view,
  quote,
  client,
  variation,
  onPay,
  onChanged,
  gift,
  onGiftChange,
  firstVisit,
  track,
  loadWallet,
  loadCard,
  paymentNotice = null,
  onWalletPaid,
  onWalletActive,
  onWalletFailed,
  leftPaying = false,
  pace = EXPRESS_PACE,
  picks = null,
}: ExpressPageProps) {
  const [picked, setPicked] = useState<ServiceOption[]>([]);
  const [chosenDeclines, setDeclined] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState(false);
  /** The service address on Review and pay: being saved, and saved before the page has read it back. */
  const [addressBusy, setAddressBusy] = useState(false);
  const [addressSaved, setAddressSaved] = useState(false);
  /** The checkout said the address is still needed, whatever the page last read. */
  const [addressAsked, setAddressAsked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Which wallet the device has: null for none, undefined until the provider has said. */
  const [walletKind, setWalletKind] = useState<WalletKind | null | undefined>(undefined);
  // ---- the ready-to-pay sheet
  const [cardChosen, setCardChosen] = useState(false);
  const [cardReady, setCardReady] = useState(false);
  const [cardUnavailable, setCardUnavailable] = useState(false);
  /** A payment from the card fields is under way. */
  const [cardPaying, setCardPaying] = useState(false);
  const cardInFlight = useRef(false);
  const cardSession = useRef<CardSession | null>(null);
  const [blocked, setBlocked] = useState<BlockedPress | null>(null);
  /** The bar's control that opened the sheet, which gets the focus back when it closes. */
  const returnTo = useRef<'book' | 'change' | null>(null);
  const opener = useRef<'book' | 'change'>('book');
  const sheetSettings = view.express?.sheet;
  const [toast, setToast] = useState(false);
  const [nudge, setNudge] = useState(false);
  const activeWallet = useRef<WalletStart | null>(null);
  const sheetOption = useRef<WalletSelection | null>(null);
  const sheetOptions = useRef<(VisitOption & WalletSelection)[]>([]);
  /** What the customer had chosen when the wallet took the payment. */
  const paidFor = useRef<PaidFor | null>(null);

  // The gift card is one arm of an A/B test: in the other, no gift is offered and none is booked.
  const offer = variation.giftCard === 'shown' ? view.welcomeGift : undefined;
  const declined = declinedKeys(quote, chosenDeclines);
  // The offers are priced again for the jobs she keeps, with the gift and options she has chosen, as booking that
  // choice would charge them.
  // A gift waiting below the offer's floor is not booked (`useExpressChoice`), so it is not asked of the API either:
  // the read would refuse it and leave the jobs kept without their other offers.
  const keptPence = visitLines(quote.lines, declined).reduce((sum, line) => sum + line.pricePence, 0);
  const giftWaits = Boolean(offer && keptPence < offer.minQuotePence);
  const pickedGift = offer && !giftWaits ? gift : null;
  const selected = declined.length > 0 || Boolean(pickedGift) || picked.length > 0;
  const kept = useQuery({
    queryKey: ['picks-kept', declined.join(','), pickedGift ?? '', picked.join(',')],
    queryFn: () => client.picks!(declined, { gift: pickedGift, options: picked }),
    enabled: Boolean(picks && selected && client.picks),
    refetchInterval: 30_000,
    retry: false,
  });
  // Ben has kept this job to the guide, or it is not judged yet: no price to book on the page.
  const rangeOnly = Boolean(picks && !picks.instant);
  const guide = picks?.guide ?? null;
  const dropGift = useCallback(() => {
    onGiftChange(null);
    setProblem(GIFT_GONE);
  }, [onGiftChange]);
  const dropOptions = useCallback(() => {
    setPicked([]);
    setProblem(OPTION_GONE);
  }, []);
  // Priority on Handy's price, as the API offers it for the jobs she keeps. The page prices the visit
  // from its own quote, which may have been read before a day opened inside the promise: with no
  // Priority tier there, it would show the standard price and book Priority.
  const priorityOffer =
    (tierNamed(quote.dateTiers, 'priority') &&
      (selected ? kept.data?.instant?.priority : picks?.instant?.priority)) ||
    null;
  // Let us pick on Handy's price, the same way: only as the API offers it for the jobs she keeps.
  const flexibleOffer =
    // The API judged a selection on the work as it would be sold: the bare quote's tiers do not veto it.
    ((selected || tierNamed(quote.dateTiers, 'relax')) &&
      (selected ? kept.data?.instant?.flexible : picks?.instant?.flexible)) ||
    null;
  // Today on Handy's price, the same way, and priced as Priority: only with the Priority tier the
  // page prices it by.
  const todayOffer =
    (tierNamed(quote.dateTiers, 'priority') &&
      (selected ? kept.data?.instant?.today : picks?.instant?.today)) ||
    null;
  // Read from the offers, so the way advised is one that can be booked. With the ways off the page
  // shows no Recommended way to explain a dearer one, so it picks none.
  const advised =
    view.express?.ways !== 'three_ways'
      ? null
      : picks && selected && !kept.data
        ? undefined
        : advisedChoice(
            view.wayAdvice,
            quote.dateTiers,
            picks ? { priorityPence: priorityOffer?.totalPence ?? null, flexible: flexibleOffer } : null,
          );
  const state = useExpressChoice({
    view: offer ? view : { ...view, welcomeGift: undefined },
    quote,
    client,
    declined,
    gift: offer ? gift : null,
    picked,
    presetDay: variation.defaultDay === 'preset',
    ...(sheetSettings ? { dayPreset: sheetSettings.dayPreset } : {}),
    advised,
    onGiftRefused: dropGift,
    onOptionRefused: dropOptions,
  });
  const { choice, due, tiers } = state;
  const flexibleChosen = Boolean(picks) && choice.kind === 'relax';
  const flexibleGone = !flexibleOffer && (!selected || Boolean(kept.data));
  const priorityChosen = choice.kind === 'priority_48h';
  const priorityGone = Boolean(picks) && !priorityOffer && (!selected || Boolean(kept.data));
  const todayChosen = choice.kind === 'today';
  const todayGone =
    Boolean(picks) &&
    !(choice.kind === 'today' && todayOffer?.day === choice.day && todayOffer.slots.includes(choice.slot)) &&
    (!selected || Boolean(kept.data));
  // Only a priced visit has a standard choice to go back to.
  const standardKnown = state.availability !== null;
  const { choose, standard } = state;
  useEffect(() => {
    // The last open place for it went while she was choosing.
    if (
      ((priorityChosen && priorityGone) || (flexibleChosen && flexibleGone) || (todayChosen && todayGone)) &&
      standardKnown
    )
      choose(standard);
  }, [
    priorityChosen,
    priorityGone,
    flexibleChosen,
    flexibleGone,
    todayChosen,
    todayGone,
    standardKnown,
    standard,
    choose,
  ]);
  // Every day the first available handyman can come, as the API offers them: the strip shows the
  // first few. Each is a day the checkout accepts.
  const bookable = state.calendar.filter((cell) => cell.nearby || cell.standard);
  const instantOn = Boolean(picks?.instant);
  // No day on offer, once the page knows, and none past her window to widen to: Book cannot go
  // anywhere, so the next step is a message.
  const noDays = Boolean(
    !view.checkout &&
    !todayOffer &&
    !(view.window?.laterDates && view.window.wider && client.widenWindow) &&
    !view.datesRefreshing &&
    state.availability &&
    noDayOnOffer(state.availability.tiers, state.availability.dates),
  );
  const noDaysLink = view.business.whatsapp ? whatsappLink(view.business.whatsapp, NO_DAY_MESSAGE) : null;
  const giftOption = offer?.options.find((option) => option.id === gift) ?? null;
  const giftLabel = state.activeGift && giftOption ? giftOption.label : null;
  const heldUntil = useHeldUntil(rangeOnly ? null : view.priceLockedUntil);
  const holdMessage = heldUntil ? `Price held until ${heldUntil}` : null;
  const remind = nudge && !open && !(toast && giftLabel);
  // No handyman holds a job sold at the instant price or kept to a guide, so none is named on it.
  const shown = picks ? { ...view, handymanName: null, skin: null } : view;
  const who = shown.handymanName;
  // In the page's order, for the sheet and the bar's panel alike: an option the order does not name goes last.
  const offeredOptions = useMemo(() => {
    const order = quote.presentation.extrasOrder;
    const rank = (option: ServiceOption) => (order.includes(option) ? order.indexOf(option) : order.length);
    const offered =
      client.price && !quote.lines.some((line) => line.serviceOption) ? (view.serviceOptions ?? []) : [];
    return [...offered].sort((a, b) => rank(a.option) - rank(b.option));
  }, [client.price, quote.lines, quote.presentation.extrasOrder, view.serviceOptions]);

  // ---- what the page reports (the handoff's section 6)
  const giftShown = Boolean(offer);
  useEffect(() => {
    if (giftShown) track({ name: 'gift_shown' });
  }, [giftShown, track]);

  // ---- the bar's two messages
  const celebrated = useRef(false);
  const hasGift = Boolean(giftLabel);
  useEffect(() => {
    if (!firstVisit || !hasGift || celebrated.current) return;
    const show = setTimeout(() => {
      celebrated.current = true;
      setToast(true);
    }, pace.toastAfterMs);
    return () => clearTimeout(show);
  }, [firstVisit, hasGift, pace.toastAfterMs]);
  useEffect(() => {
    if (!toast) return;
    const hide = setTimeout(() => setToast(false), pace.toastForMs);
    return () => clearTimeout(hide);
  }, [toast, pace.toastForMs]);
  // The nudge: after a while without paying or opening the options, or on reaching the bottom.
  const engaged = open || review || Boolean(view.checkout);
  const showNudge = useCallback(() => {
    setNudge((was) => {
      if (!was) track({ name: 'nudge_shown' });
      return true;
    });
  }, [track]);
  useEffect(() => {
    if (engaged || nudge || !heldUntil) return;
    const timer = setTimeout(showNudge, pace.nudgeAfterMs);
    const onScroll = () => {
      const page = document.documentElement;
      if (
        window.innerHeight + window.scrollY >= page.scrollHeight - 8 &&
        page.scrollHeight > window.innerHeight
      )
        showNudge();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', onScroll);
    };
  }, [engaged, nudge, heldUntil, pace.nudgeAfterMs, showNudge]);
  useEffect(() => {
    if (engaged) setNudge(false);
  }, [engaged]);

  // ---- choosing
  const chooseFrom = (source: 'strip' | 'panel' | 'card', next: VisitChoice) => {
    setProblem(null);
    state.choose(next);
    track({ name: 'day_changed', source });
  };
  const openPanel = () => {
    setOpen(true);
    setToast(false);
    track({ name: 'panel_opened' });
  };
  const payOption = (option: 'deposit_then_balance' | 'pay_in_full') => {
    state.setPaymentOption(option);
    track({ name: 'pay_option', option: option === 'pay_in_full' ? 'full' : 'deposit' });
  };
  const toggleOption = (option: ServiceOption) => {
    setProblem(null);
    setPicked((was) => (was.includes(option) ? was.filter((o) => o !== option) : [...was, option]));
    track({ name: 'addon_toggled', id: option });
  };

  // ---- paying
  /** A booking was refused for want of the job's full address: the sheet asks for it again. */
  const askAddress = () => {
    setAddressSaved(false);
    setAddressAsked(true);
  };
  const refused = (error: unknown, fallback: string) => {
    const code = error instanceof QuoteFailure ? error.code : '';
    if (code === 'gift_unavailable') onGiftChange(null);
    if (code === 'option_unavailable') setPicked([]);
    if (code === 'service_address_required' && client.serviceAddress) {
      // The address is the one thing missing: the sheet asks for it again, not to message us.
      askAddress();
      setReview(true);
    }
    setProblem(
      REFUSALS[code] ??
        (code === 'payment_in_progress'
          ? PAYMENT_UNDER_WAY
          : ['quote_expired', 'already_accepted'].includes(code)
            ? null
            : fallback),
    );
    state.refresh();
    // Whatever changed under the customer, the page shows it as it stands now.
    onChanged();
  };
  // The refusal speaks of the payment under way on this page, so it goes once the page no longer
  // has that payment: cancelled here, ended in the other window, or lapsed.
  const checkoutOnPage = Boolean(view.checkout);
  useEffect(() => {
    if (!checkoutOnPage) setProblem((was) => (was === PAYMENT_UNDER_WAY ? null : was));
  }, [checkoutOnPage]);
  const pay = useMutation({
    mutationFn: () => client.checkout(state.request!),
    onSuccess: (started) => onPay(started.payUrl),
    onError: (error) => {
      trackFailure(track, 'checkout', error);
      refused(error, COULD_NOT_START);
    },
  });
  const payByCard = () => {
    if (!state.request || pay.isPending) return;
    track({ name: 'pay_tapped', method: 'card' });
    setProblem(null);
    pay.mutate();
  };
  // A job paying cannot go ahead without (no full postcode) takes the address on Review and pay,
  // before any way to pay: Handy's own sheet and a named handyman's alike.
  const addressNeeded =
    Boolean(client.serviceAddress) && !addressSaved && (view.serviceAddress?.needed === true || addressAsked);
  const addressForm = (on: QuotePageView, next?: string) => (
    <AddressForm
      view={on}
      client={client}
      track={track}
      onBusy={setAddressBusy}
      onSaved={() => {
        setAddressSaved(true);
        setAddressAsked(false);
        setProblem(null);
        // The page reads the quote again: the address is on record.
        onChanged();
      }}
      {...(next ? { next } : {})}
    />
  );
  const handyPrice = instantOn
    ? { priorityPence: priorityOffer?.totalPence ?? null, today: todayOffer, flexible: flexibleOffer }
    : null;
  // The promise counts what the picker can book: a quote whose choices could not be priced has no
  // confirmed offer, and on Handy's price the Priority tier's days are not shown (Priority has no evening there).
  const offersOnPage: DaysOnOffer | null = state.priceFailed
    ? { tiers: [], dates: [] }
    : state.availability && handyPrice
      ? {
          ...state.availability,
          tiers: state.availability.tiers.map((t) => (t.tier === 'priority' ? { ...t, days: [] } : t)),
        }
      : state.availability;
  // Where Priority is the only visit free (Today is its own row, so it is no sole visit), Book takes it:
  // the bar and the headline already show Priority's own amounts, named, before the press.
  const soleVisit =
    sheetSettings &&
    state.choice.kind === 'none' &&
    !view.checkout &&
    !handyPrice?.today &&
    onlyPriority(state, handyPrice)
      ? soonestPriority(state, handyPrice)
      : null;
  const soleDue = soleVisit ? (priorityAmounts(state)?.due ?? null) : null;
  // One condition for the bar's name and price and for what Book takes: Priority with its own amount ready.
  const pricedSole = soleVisit && soleDue ? soleVisit : null;
  const barState = pricedSole && soleDue ? { ...state, choice: pricedSole, due: soleDue } : state;
  // The three ways to book on the price card, where the business has them on. With fewer than two
  // the quote can book there is no choice to show, and the page is the one-Book page.
  const ways =
    view.express?.ways === 'three_ways' && !rangeOnly && !view.checkout && !noDays
      ? waysToBook({
          // The card shows the way Book takes: a priced sole Priority visit stands chosen before the press.
          choice: barState.choice,
          // The Pick a day way's tap is the page's arrival rule: a day already chosen only where the
          // test variant presets one, else no day, which the customer must pick.
          standard: variation.defaultDay === 'preset' ? state.standard : { kind: 'none' },
          dateTiers: quote.dateTiers,
          tiers,
          priorityWithheld: Boolean(view.wayAdvice?.priorityWithheld),
          eveningPriorityFeePence: state.eveningPriorityFeePence,
          duePence: barState.due?.totalPence ?? null,
          offers: instantOn
            ? { priorityPence: priorityOffer?.totalPence ?? null, flexible: flexibleOffer }
            : null,
        })
      : [];
  const threeWays = ways.length > 0;
  const chosenWay = wayOfChoice(barState.choice);
  const relaxTier = tierNamed(quote.dateTiers, 'relax');
  const wayNotes: Record<Way['id'], string> = {
    relax: wayNote(
      'relax',
      flexibleOffer
        ? { through: flexibleOffer.through }
        : relaxTier
          ? { windowDays: relaxTier.windowDays }
          : null,
      undefined,
      state.eveningFeePence !== null,
    ),
    day: wayNote('day', null),
    priority: wayNote('priority', null),
  };
  const cardExtras = threeWays
    ? extrasOnCard(offeredOptions, state.adding, sheetSettings?.extrasOffered ?? 'all_before')
    : [];
  /** What stands between a tap and paying, when something does. */
  const blockedBy = (): QuoteBookBlock => {
    if (noDays) return 'no_days';
    return state.blocker ?? 'pricing';
  };
  /** A press in the sheet that could not pay: on the record, and handed back to the sheet to show. */
  const blockPress = (reason: QuoteBookBlock) => {
    track({ name: 'book_blocked', reason });
    setBlocked((was) => ({ reason, count: (was?.count ?? 0) + 1 }));
    if (reason === 'pricing' && state.priceFailed) state.refresh();
  };
  const openSheet = (from: 'book' | 'change') => {
    opener.current = from;
    setBlocked(null);
    setToast(false);
    setReview(true);
  };
  // Book is the bar's, for everyone: it opens the sheet, where the ways to pay are.
  const book = () => {
    track({ name: 'book_tapped' });
    if (sheetSettings) {
      if (noDays) return track({ name: 'book_blocked', reason: 'no_days' });
      // The sole Priority visit the bar names is the one Book takes; the sheet opens on its price.
      if (pricedSole) state.choose(pricedSole);
      return openSheet('book');
    }
    const toSheet = state.ready;
    if (noDays || !toSheet) track({ name: 'book_blocked', reason: blockedBy() });
    // With no day on offer there is nothing to choose: the bar's button is the message instead.
    if (noDays) return;
    if (!toSheet) return open ? undefined : openPanel();
    setOpen(false);
    setReview(true);
  };

  // ---- the wallet
  const wallet = view.express?.wallet;
  const walletOffered = Boolean(
    activeWallet.current || (wallet && loadWallet && client.checkoutWallet && !view.checkout),
  );
  // The wallet button stays mounted while a choice is being priced: it keeps the last amount.
  const lastAmount = useRef<number | null>(null);
  if (due) lastAmount.current = due.todayPence;
  const walletAmount = due?.todayPence ?? lastAmount.current;
  const currentWalletStart = useMemo(
    () =>
      wallet && walletAmount !== null
        ? {
            publishableKey: wallet.publishableKey,
            amountPence: walletAmount,
            // The wallet charges exactly what the sheet shows, and is not asked where the job is:
            // its visit-day options would need its shipping address, so they stay off.
            visitDays: false,
            theme: variation.barTheme,
          }
        : null,
    [wallet, walletAmount, variation.barTheme],
  );
  const walletStart = activeWallet.current ?? currentWalletStart;
  const endWallet = () => {
    activeWallet.current = null;
    sheetOption.current = null;
    sheetOptions.current = [];
    paidFor.current = null;
    onWalletActive(false);
  };
  /** The customer approved a payment on this page: hold the date and start it, for what was shown. */
  const startPayment = async (selected: WalletSelection): Promise<WalletApproval> => {
    try {
      const started = await client.checkoutWallet!(selected.request);
      // The payment is for what the page showed, or it is not confirmed at all.
      if (started.amountPence !== selected.due.todayPence) {
        track({ name: 'page_error', at: 'wallet', reason: 'price_moved' });
        await client.cancel().catch((error: unknown) => trackFailure(track, 'cancel', error));
        endWallet();
        setProblem(PRICE_MOVED);
        state.refresh();
        onChanged();
        return { kind: 'refused-and-explained' };
      }
      state.choose(selected.choice);
      paidFor.current = { when: selected.when };
      return {
        kind: 'started',
        clientSecret: started.clientSecret,
        returnUrl: `${window.location.href.split('?')[0]}?paid=1`,
      };
    } catch (error) {
      if (
        error instanceof QuoteFailure &&
        error.status >= 400 &&
        error.status < 500 &&
        QUOTE_CHECKOUT_REFUSALS.some((code) => code === error.code)
      ) {
        endWallet();
        refused(error, COULD_NOT_START);
        return { kind: 'refused-and-explained' };
      }
      trackFailure(track, 'checkout', error);
      return { kind: 'unhandled' };
    }
  };
  const walletHandlers: WalletHandlers = {
    onReady: setWalletKind,
    onClick: () => {
      if (sheetOption.current) {
        const selected = sheetOption.current;
        return {
          lineItems: walletLineItems(selected.rows, selected.due, selected.request.paymentOption),
          ...(walletStart?.visitDays ? { visitDays: sheetOptions.current } : {}),
        };
      }
      // The wallet never opens before the address is on record.
      if (addressNeeded) return null;
      if (!state.ready || !due || !state.request || !walletStart) {
        // The wallet stays shut, and the sheet moves to what is missing.
        if (sheetSettings) {
          blockPress(blockedBy());
          return null;
        }
        track({ name: 'book_blocked', reason: blockedBy() });
        setReview(false);
        openPanel();
        return null;
      }
      track({ name: 'pay_tapped', method: 'wallet' });
      activeWallet.current = walletStart;
      onWalletActive(true);
      setProblem(null);
      setOpen(false);
      sheetOption.current = structuredClone({
        request: state.request,
        choice,
        due,
        rows: state.rows,
        when: choiceLong(choice, who),
      });
      sheetOptions.current = [];
      paidFor.current = null;
      const lineItems = walletLineItems(state.rows, due, state.paymentOption);
      if (!walletStart.visitDays) return { lineItems };
      sheetOptions.current = walletVisitOptions({
        choice,
        due,
        rows: state.rows,
        tiers,
        paymentOption: state.paymentOption,
        handymanName: who,
        rowsFor: (c, tier) => rowsAtTier(state.parts, c, tier),
      }).flatMap((option) => {
        const request = checkoutRequestFor(option.choice, tiers, state.extras);
        return request ? [structuredClone({ ...option, request, when: choiceLong(option.choice, who) })] : [];
      });
      return { lineItems, visitDays: sheetOptions.current };
    },
    onVisitDayChange: (id) => {
      const option = sheetOptions.current.find((o) => o.id === id);
      if (!sheetOption.current || !option) return null;
      sheetOption.current = option;
      track({ name: 'wallet_day_changed' });
      track({ name: 'day_changed', source: 'wallet' });
      return {
        amountPence: option.due.todayPence,
        lineItems: walletLineItems(option.rows, option.due, option.request.paymentOption),
      };
    },
    onCancel: () => {
      track({ name: 'wallet_cancelled' });
      endWallet();
      onChanged();
    },
    onApprove: async () => (sheetOption.current ? startPayment(sheetOption.current) : { kind: 'unhandled' }),
    onPaid: (billing) => {
      const chosen = paidFor.current ?? { when: sheetOption.current?.when ?? choiceLong(choice, who) };
      endWallet();
      setReview(false);
      onWalletPaid(billing ? { ...chosen, billing } : chosen);
    },
    onFailed: () => {
      track({ name: 'page_error', at: 'wallet', reason: 'wallet_failed' });
      endWallet();
      onWalletFailed();
    },
  };
  // ---- the card fields in the sheet
  const cardPath: CardPath =
    wallet?.publishableKey && loadCard && client.checkoutWallet && !cardUnavailable ? 'fields' : 'hosted';
  const payFromFields = async () => {
    if (cardInFlight.current) return;
    if (!state.ready || !due || !state.request) return blockPress(blockedBy());
    const card = cardSession.current;
    if (!card) return blockPress('card');
    const selected: WalletSelection = structuredClone({
      request: state.request,
      choice,
      due,
      rows: state.rows,
      when: choiceLong(choice, who),
    });
    cardInFlight.current = true;
    setCardPaying(true);
    setBlocked(null);
    try {
      const unfinished = await card.check().catch(() => 'unchecked');
      if (unfinished !== null) {
        blockPress('card');
        card.focus();
        return;
      }
      track({ name: 'pay_tapped', method: 'card' });
      setProblem(null);
      onWalletActive(true);
      const approval = await startPayment(selected);
      if (approval.kind === 'refused-and-explained') return;
      const result =
        approval.kind === 'started'
          ? await card
              .confirm(approval.clientSecret, approval.returnUrl)
              .catch(() => ({ paid: false as const, message: null }))
          : { paid: false as const, message: COULD_NOT_START };
      endWallet();
      if (!result.paid) {
        if (approval.kind === 'started') track({ name: 'page_error', at: 'checkout', reason: 'card_failed' });
        setProblem(result.message);
        // The hold is let go and the page says what became of the payment.
        onWalletFailed();
        return;
      }
      setReview(false);
      onWalletPaid({ when: selected.when });
    } finally {
      cardInFlight.current = false;
      setCardPaying(false);
    }
  };
  const payFromSheet = () => {
    if (cardPath === 'fields') return void payFromFields();
    if (!state.ready) return blockPress(blockedBy());
    payByCard();
  };
  const closeSheet = () => {
    if (activeWallet.current || cardInFlight.current) return;
    track({ name: 'review_left', via: 'close' });
    returnTo.current = opener.current;
    setReview(false);
  };
  // wallet_shown: the wallet's own button is there ready to pay; `track` keeps it to one record a
  // version. The ready-to-pay sheet decides what its footer shows, so it reports its own.
  const countWallet = useCallback(
    (kind: WalletKind) => track({ name: 'wallet_shown', wallet: kind }),
    [track],
  );
  const walletOnReview = !sheetSettings && review && !addressNeeded && walletOffered && Boolean(walletKind);
  useEffect(() => {
    if (walletOnReview && walletKind) countWallet(walletKind);
  }, [walletOnReview, walletKind, countWallet]);

  // ---- the record of where booking got to
  useEffect(() => {
    if (review) track({ name: 'review_shown' });
  }, [review, track]);
  const addressOnSheet = review && addressNeeded;
  useEffect(() => {
    if (addressOnSheet) track({ name: 'address_asked' });
  }, [addressOnSheet, track]);
  useTrackedFailure(track, 'price', state.priceError);
  // ---- the page
  const flex = tierNamed(tiers, 'flex');
  // At the instant price Priority and Let us pick are named only where the API offers them for the
  // jobs she keeps.
  const leadTiers = instantOn
    ? tiers.filter(
        (tier) => (tier.tier !== 'priority' || priorityOffer) && (tier.tier !== 'relax' || flexibleOffer),
      )
    : tiers;
  const cheapest = Math.min(...leadTiers.filter((t) => !t.premiumPence).map((t) => t.totalPence), Infinity);
  // Today leads the strip where it is on offer, and takes one of its places.
  const strip = bookable.slice(0, todayOffer ? STRIP_DAYS - 1 : STRIP_DAYS);
  const onVisit = visitLines(quote.lines, declined);
  const facts = presentationFacts(onVisit, state.availability);
  const selectedDay = (day: string) =>
    (choice.kind === 'nearby' && choice.days.length === 1 && choice.days[0] === day) ||
    (choice.kind === 'day' && choice.day === day);
  // For a customer who needs the soonest day and is offered no Priority: the strip may hold no day
  // at all inside their window, and this names the real one.
  const soonestDay = !view.checkout && !rangeOnly && !noDays ? view.wayAdvice?.soonestDay : undefined;
  const soonest = soonestDay === strip[0]?.day ? undefined : soonestDay;
  const stripBlock =
    !view.checkout && !rangeOnly && (strip.length > 0 || todayOffer) ? (
      <div className="ex-strip">
        <p>
          <strong>
            Earliest: {todayOffer ? `today, ${longDay(todayOffer.day)}` : longDay(strip[0]!.day)}
          </strong>
          {flex?.days.length
            ? ` · from ${pounds(flex.totalPence)} when ${who ?? 'we are'} ${who ? 'is ' : ''}nearby`
            : ''}
        </p>
        <ContextNotes view={view} day={todayOffer?.day ?? strip[0]?.day ?? null} />
        <ul aria-label="Pick a day">
          {todayOffer && (
            <li>
              <button
                type="button"
                className="ex-strip-day"
                data-today
                aria-pressed={todayChosen}
                aria-label={`Today, ${longDay(todayOffer.day)}, ${pounds(todayOffer.totalPence)}, Priority${
                  todayChosen ? ', your day' : ''
                }`}
                onClick={() =>
                  chooseFrom('strip', {
                    kind: 'today',
                    day: todayOffer.day,
                    slot: todayOffer.slots[0]!,
                  })
                }
              >
                <span className="ex-strip-dow">Today</span>
                <span className="ex-strip-num">{dateOf(todayOffer.day)}</span>
                <span className="ex-strip-price">{pounds(todayOffer.totalPence)}</span>
                {/* The word Priority is wider than a chip on a phone: the bar's Priority bolt says it. */}
                <span className="ex-strip-tag">
                  {todayChosen ? 'Your day' : <Zap size={10} strokeWidth={2.8} aria-hidden="true" />}
                </span>
              </button>
            </li>
          )}
          {strip.map((cell) => {
            const on = selectedDay(cell.day);
            return (
              <li key={cell.day}>
                <button
                  type="button"
                  className="ex-strip-day"
                  data-nearby={cell.nearby}
                  aria-pressed={on}
                  aria-label={`${longDay(cell.day)}${cell.nearby ? `, ${who ?? 'we are'} nearby` : ''}${
                    cell.pricePence === null ? '' : `, ${pounds(cell.pricePence)}`
                  }${on ? ', your day' : ''}`}
                  onClick={() =>
                    chooseFrom(
                      'strip',
                      cell.nearby
                        ? { kind: 'nearby', days: [cell.day] }
                        : { kind: 'day', day: cell.day, slot: firstSlot(cell.standard!.slots) },
                    )
                  }
                >
                  <span className="ex-strip-dow">{weekdayOf(cell.day)}</span>
                  <span className="ex-strip-num">{dateOf(cell.day)}</span>
                  <span className="ex-strip-price">
                    {cell.pricePence === null ? '' : pounds(cell.pricePence)}
                  </span>
                  <span className="ex-strip-tag">
                    {on ? 'Your day' : cell.nearby ? 'Nearby' : eveningOnly(cell) ? 'Evening' : ''}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    ) : null;
  const priceProblem = state.priceFailed
    ? state.priceFailed === 'needs_confirmation'
      ? REFUSALS.needs_confirmation!
      : COULD_NOT_PRICE
    : null;
  const shownProblem = problem ?? priceProblem;
  // The sheet also stays while a payment on this page is under way.
  const sheet = useSheetPhase(review || Boolean(activeWallet.current));
  const page = useRef<HTMLDivElement>(null);
  useStepBack(page, sheet);
  const root = useRef<HTMLDivElement>(null);
  const waiting = useRef<HTMLDivElement>(null);
  const showStatus = useRef(false);
  useEffect(() => {
    if (review) return;
    if (returnTo.current) {
      const control = returnTo.current === 'change' ? '.ex-bar-change' : '.ex-bar .ex-book';
      root.current?.querySelector<HTMLElement>(control)?.focus({ preventScroll: true });
      returnTo.current = null;
    }
    if (showStatus.current) {
      showStatus.current = false;
      waiting.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [review]);

  return (
    <>
      {paymentNotice && !(sheetSettings && sheet) && <p role="alert">{paymentNotice}</p>}
      <MotionConfig reducedMotion="user">
        <div className={sheet ? 'cq-tw ex-ground ex-stage' : 'cq-tw ex-ground'}>
          <div ref={root} className="ex ex-arrive font-sans text-slate-900">
            <div
              ref={page}
              className="ex-page min-h-screen bg-slate-50 relative"
              data-behind={sheet ?? undefined}
              // Behind the ready-to-pay sheet the page is out of reach of the keyboard and screen reader.
              {...(sheetSettings && sheet === 'open' ? { inert: '' } : {})}
            >
              <StickyHeader business={view.business} skin={shown.skin ?? null} express />
              <ValueHero view={shown}>
                {quote.explanation && <Explanation text={quote.explanation} />}
              </ValueHero>
              <div className="relative z-30 -mt-20 mb-4 px-4">
                <div className="w-full max-w-lg mx-auto">
                  <div className="ex-price-frame">
                    <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 overflow-hidden shadow-[0_-12px_48px_-8px_rgba(2,6,23,0.9),0_24px_60px_-12px_rgba(0,0,0,0.85)]">
                      <div className="p-6 text-center" role="region" aria-label="Your price">
                        <PresentationLead view={view} quote={quote} tiers={leadTiers} facts={facts} />
                        {!rangeOnly && (
                          <div className="text-slate-400 text-sm mb-1">
                            {view.customerFirstName ? `${view.customerFirstName}, your quote` : 'Your quote'}
                          </div>
                        )}
                        {rangeOnly ? (
                          // No price to book on this job (Ben keeps it to the guide): the range only.
                          <>
                            <div className="text-slate-400 text-sm mb-1">Guide price for this job</div>
                            <div
                              className="text-4xl font-black tabular-nums text-white"
                              data-testid="quote-guide"
                            >
                              {guide
                                ? `${pounds(guide.lowPence)} to ${pounds(guide.highPence)}`
                                : 'Price to be confirmed'}
                            </div>
                            <p className="text-xs mt-1 text-slate-300">
                              A guide only: there is no price to book online yet. Message us to take it
                              further.
                            </p>
                          </>
                        ) : (
                          <div
                            className="text-5xl font-black tabular-nums text-white"
                            data-testid="quote-total"
                          >
                            {barState.due ? pounds(barState.due.totalPence) : '…'}
                          </div>
                        )}
                        {holdMessage && !remind && !sheet && !view.checkout && (
                          <time className="ex-hold" dateTime={view.priceLockedUntil ?? undefined}>
                            {holdMessage}
                          </time>
                        )}
                        <CoverBadge trust={view.trust} />
                        {threeWays && (
                          <>
                            <WaysToBook
                              ways={ways}
                              choice={barState.choice}
                              notes={wayNotes}
                              recommended={recommendedWayId(view.wayAdvice, ways)}
                              onPick={(way) =>
                                // Priority on evenings alone has no day to select: its evenings are named in the panel.
                                way.id === 'priority' && way.choice.kind === 'none' && !way.fullUntil
                                  ? openPanel()
                                  : chooseFrom('card', way.choice)
                              }
                            />
                            {chosenWay === 'relax' && flexibleOffer && (
                              <FlexibleDetail offer={flexibleOffer} />
                            )}
                            {(chosenWay === 'day' || (todayOffer && chosenWay !== 'relax')) && stripBlock}
                          </>
                        )}
                        {soonest && <p className="ex-soonest">Our soonest day is {longDay(soonest)}</p>}
                        <Lines
                          afterTotal={
                            // The ways to pay, as acceptance marks only, under the total: never a button.
                            <div className="ex-marks">
                              <CardBrandStrip flat />
                            </div>
                          }
                          // A job is crossed while the quote can still change: never once checkout has begun.
                          quote={view.checkout ? { ...quote, answerable: false } : quote}
                          declined={declined}
                          keptPrices={state.linePrices}
                          onCross={(key) => {
                            setDeclined(
                              declined.includes(key) ? declined.filter((k) => k !== key) : [...declined, key],
                            );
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
                                  paused: state.giftPaused,
                                  minQuotePence: offer.minQuotePence,
                                }
                              : null
                          }
                          onRemoveGift={undefined}
                          giftStillYours={null}
                          options={
                            // The rest of the price, between the jobs and the total, so the list adds up to it:
                            // a saving shows in green with its minus, a charge as it is.
                            receiptRows(state.rows).length > 0 ? (
                              <ul className="ex-fee-rows" aria-label="Also in your price">
                                {receiptRows(state.rows).map((row) => (
                                  <li key={row.label} data-good={row.good ? '' : undefined}>
                                    <span>{row.label}</span>
                                    <span>
                                      {row.pence < 0 ? `−${pounds(-row.pence)}` : pounds(row.pence)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : null
                          }
                          alsoPence={receiptRows(state.rows).reduce((sum, row) => sum + row.pence, 0)}
                          totalPence={due ? due.totalPence : null}
                        />
                        {!rangeOnly && (
                          <div className="text-xs mt-3 leading-snug">
                            <span className="font-bold text-white">All-in fixed price.</span>{' '}
                            {due && (
                              <span style={{ color: 'var(--quote-green)' }}>
                                {state.paymentOption === 'pay_in_full'
                                  ? `Pay ${pounds(due.todayPence)} in full today.`
                                  : `Just ${pounds(due.todayPence)} to reserve today.`}
                              </span>
                            )}
                          </div>
                        )}
                        {!rangeOnly && <PriceAdjustments adjustments={state.adjustments} />}
                        {threeWays && (
                          <>
                            <ExtrasBeforeBook extras={cardExtras} state={state} onToggle={toggleOption} />
                          </>
                        )}
                        {!rangeOnly && !threeWays && due && cheapest < due.totalPence && (
                          <p className="ex-flexhint">From {pounds(cheapest)} if you’re flexible on the day</p>
                        )}

                        {offer && (
                          <GiftCard
                            offer={offer}
                            picked={
                              giftOption && giftTiles(offer).includes(giftOption) ? giftOption.id : null
                            }
                            paused={state.giftPaused}
                            handymanName={who}
                            onPick={(id) => {
                              setProblem(null);
                              onGiftChange(id);
                              track({ name: 'gift_changed', id });
                            }}
                            onDecline={() => {
                              onGiftChange(null);
                              track({ name: 'gift_removed' });
                            }}
                            onRestore={() => onGiftChange(giftTiles(offer)[0]!.id)}
                          />
                        )}

                        {noDays && (
                          <p className="ex-nodays" role="status">
                            {NO_DAY_WORDS}
                            {noDaysLink && (
                              <>
                                {' '}
                                <a href={noDaysLink} target="_blank" rel="noopener noreferrer">
                                  Message us on WhatsApp
                                </a>
                              </>
                            )}
                          </p>
                        )}
                        {!threeWays && stripBlock}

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
                        {state.paymentOption === 'deposit_then_balance' &&
                          onVisit.some((line) => (line.materialsPence ?? 0) > 0) && (
                            <p className="mt-2 text-[11px] text-center leading-snug text-slate-400">
                              Your deposit covers your materials in full, plus a share of the labour.
                            </p>
                          )}
                        <TeamStrip team={view.team} />
                        <YourPhotos media={view.customerMedia} />
                        <p className="ex-fixed">
                          <ShieldCheck size={16} strokeWidth={2.2} aria-hidden="true" />
                          <span>
                            <strong className="text-white">Fixed price.</strong> If extra work is needed, you
                            accept a revised quote before it starts.
                          </span>
                        </p>
                        <PresentationAnswers view={view} quote={quote} facts={facts} />
                        {view.checkout && (
                          <div ref={waiting} className="mt-4 text-left">
                            <Waiting
                              checkout={view.checkout}
                              client={client}
                              onChanged={onChanged}
                              track={track}
                              left={leftPaying}
                            />
                          </div>
                        )}
                        <div className="mt-4 text-left">
                          <Protection businessName={view.business.name} trust={view.trust} />
                        </div>
                        {view.business.whatsapp && (
                          <a
                            className="ex-ask"
                            href={whatsappLink(
                              view.business.whatsapp,
                              'Hi, I have a question about my quote',
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <MessageCircle size={16} strokeWidth={2.2} aria-hidden="true" />
                            Ask a question on WhatsApp
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <HandyGuarantee view={view} imageUrl={view.skin?.scenes?.guarantee} offers={offersOnPage} />
              <MeetHandyman
                view={shown}
                minutes={quote.estimatedMinutes + (giftOption && state.activeGift ? giftOption.minutes : 0)}
              />
              <Reels view={view} />
              <WorkGallery view={view} />
              <BuyCheap />
              <SocialProof view={view} />
              <Compare />
              <Footer business={view.business} />
              {/* Room under the footer for the sticky bar and the chip above it, so the footer and its
                link to the privacy notice can be scrolled clear of them. */}
              <div className="h-48 bg-slate-50" aria-hidden="true" />
            </div>

            {/* Outside the page, which shrinks behind Review and pay: a shrunken page would carry
              these with it. Inside the element above, so they fade in with the quote. */}
            {!rangeOnly && !activeWallet.current && !view.checkout && !review && (
              <ExpressBar
                theme={variation.barTheme}
                open={open}
                onOpen={sheetSettings ? () => openSheet('change') : openPanel}
                onClose={() => setOpen(false)}
                state={barState}
                priorityBook={Boolean(pricedSole)}
                client={client}
                datesEmpty={view.dates.length === 0}
                {...(view.window ? { searched: view.window } : {})}
                handymanName={who}
                offered={offeredOptions}
                onToggleOption={toggleOption}
                onChoose={(next) => chooseFrom('panel', next)}
                onPayOption={payOption}
                onBook={book}
                handyPrice={handyPrice}
                busy={pay.isPending}
                toast={toast && giftLabel ? `Welcome gift added: ${giftLabel}, free` : null}
                nudge={remind ? holdMessage : null}
                problem={shownProblem}
                dayText={noDays ? 'No dates yet' : null}
                noDays={noDays ? { href: noDaysLink } : null}
                wayName={threeWays && ways.some((w) => w.id === chosenWay) ? WAY_NAMES[chosenWay] : null}
              />
            )}
            {sheet && sheetSettings && (
              <CheckoutSheet
                leaving={sheet === 'leaving'}
                view={view}
                quote={quote}
                state={state}
                settings={sheetSettings}
                client={client}
                declined={declined}
                giftLabel={giftLabel}
                heldUntil={heldUntil}
                who={who}
                handyPrice={handyPrice}
                offered={offeredOptions}
                extrasOnCard={threeWays}
                noDays={noDays ? { href: noDaysLink } : null}
                onChoose={(next) => chooseFrom('panel', next)}
                onPayOption={payOption}
                onToggleOption={toggleOption}
                onDaysOpened={() => track({ name: 'panel_opened' })}
                onClose={closeSheet}
                paying={activeWallet.current && !cardPaying ? 'wallet' : cardPaying ? 'card' : null}
                busy={pay.isPending}
                problem={shownProblem}
                notice={paymentNotice}
                blocked={blocked}
                onBlocked={blockPress}
                onPay={payFromSheet}
                onSeeStatus={() => {
                  showStatus.current = true;
                  setReview(false);
                }}
                address={addressNeeded ? addressForm(view) : null}
                addressBusy={addressBusy}
                wallet={
                  walletOffered && walletStart ? (
                    <WalletButton load={loadWallet!} start={walletStart} handlers={walletHandlers} />
                  ) : null
                }
                walletKind={walletKind}
                onWalletShown={countWallet}
                cardChosen={cardChosen}
                onCardChosen={(chosen) => {
                  setBlocked(null);
                  setCardChosen(chosen);
                }}
                cardPath={cardPath}
                cardFields={
                  cardPath === 'fields' && walletAmount !== null ? (
                    <CardFields
                      load={loadCard!}
                      start={{
                        publishableKey: wallet!.publishableKey,
                        amountPence: walletAmount,
                        theme: variation.barTheme,
                      }}
                      session={cardSession}
                      onReady={setCardReady}
                      onUnavailable={() => setCardUnavailable(true)}
                    />
                  ) : null
                }
                cardReady={cardReady}
              />
            )}
            {sheet && !sheetSettings && (
              <ReviewSheet
                leaving={sheet === 'leaving'}
                view={view}
                quote={quote}
                state={state}
                declined={declined}
                giftLabel={giftLabel}
                heldUntil={heldUntil}
                busy={pay.isPending}
                problem={shownProblem}
                onPay={payByCard}
                onPayOption={payOption}
                onChange={() => {
                  track({ name: 'review_left', via: 'change' });
                  setReview(false);
                  openPanel();
                }}
                onClose={() => {
                  if (activeWallet.current) return;
                  track({ name: 'review_left', via: 'close' });
                  setReview(false);
                }}
                address={addressNeeded ? addressForm(view) : null}
                addressBusy={addressBusy}
                wallet={
                  walletOffered && walletStart ? (
                    <WalletButton load={loadWallet!} start={walletStart} handlers={walletHandlers} />
                  ) : null
                }
                walletUsable={walletOffered && Boolean(walletKind)}
              />
            )}
          </div>
        </div>
      </MotionConfig>
    </>
  );
}
