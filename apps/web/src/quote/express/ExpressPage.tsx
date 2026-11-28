/**
 * The customer's quote page as the Express baseline (docs/handover/quote-express): the quote with
 * every free choice already made, one Book button in a sticky bar, and every other choice one tap
 * away in the bar as it grows.
 *
 * The page decides nothing. The price, the deposit, the days and what a choice comes to are what
 * the API answered; Book asks the API to hold the date and start the payment, in the device wallet
 * where the phone has one and on the provider's card page where it has not. Nothing that costs
 * extra is ever chosen for the customer: the day on arrival is a nearby one at the cheaper price,
 * the payment is the deposit, the gift is free, and no add-on is ticked.
 *
 * The sections under the price are shared with the live page: why not cheaper, the handyman with
 * his trades, the business's example work, the guarantee with the cover, the business's Google
 * reviews, and the comparison. The gallery and the reviews are hidden while the business has none.
 */
import {
  QUOTE_CHECKOUT_REFUSALS,
  type QuoteCheckoutRequest,
  type QuotePageVariation,
  type QuotePageView,
  type ServiceOption,
} from '@handy-os/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MotionConfig } from 'framer-motion';
import { MessageCircle, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { clockLabel, pounds, whatsappLink } from '../format';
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
  QuoteTimer,
  REFUSALS,
  Waiting,
} from '../QuoteCard';
import { CardBrandStrip } from '../CardBrands';
import { Explanation } from '../QuotePage';
import {
  BuyCheap,
  Compare,
  Footer,
  Guarantee,
  MeetHandyman,
  SocialProof,
  StickyHeader,
  ValueHero,
  WhyNotCheaper,
  WorkGallery,
} from '../Sections';
import '../tailwind.css';
import type { PaidFor } from './BookedSheet';
import {
  checkoutRequestFor,
  choiceLong,
  dateOf,
  isFeeRow,
  longDay,
  NO_DAY_WORDS,
  noDayOnOffer,
  tierNamed,
  weekdayOf,
  type Quote,
  type VisitChoice,
} from './choice';
import { ExpressBar } from './ExpressBar';
import './express.css';
import { GiftCard, giftTiles } from './GiftCard';
import { presentationFacts, PresentationAnswers, PresentationLead } from './Presentation';
import { AddressForm } from './AddressForm';
import { ReviewSheet } from './ReviewSheet';
import { ChooseHandyman } from '../picks/ChooseHandyman';
import { arrivedWords, useFreshOffers } from '../picks/freshOffers';
import { PicksBar } from '../picks/PicksBar';
import { PickReviewSheet } from '../picks/PickReviewSheet';
import { ProfileHead } from '../picks/ProfileHead';
import { handyAiWindow, HANDY_AI_WINDOW_DAYS, WeekWindow } from '../picks/WeekWindow';
import { useClock } from '../../lib/clock';
import { EveryPriceSheet } from '../picks/EveryPriceSheet';
import { HANDY_HEADER, HandyAiCard, PRICE_READY, YourPrice } from '../picks/YourPrice';
import { YourPhotos } from './YourPhotos';
import { Reels } from '../Reels';
import { TeamSection } from '../TeamStrip';
import { viewAs, type PicksPage } from '../picks/usePicksPage';
import type { Track } from './track';
import { useExpressChoice } from './useExpressChoice';
import type { WalletHandlers, WalletKind, WalletLoader, WalletStart } from './wallet';
import { WalletButton } from './WalletButton';
import { rowsAtTier, walletLineItems, walletVisitOptions, type VisitOption } from './walletSheet';

/** The beats of the bar's two messages (the handoff's section 3.3). */
export const EXPRESS_PACE = { toastAfterMs: 1_500, toastForMs: 3_000, nudgeAfterMs: 20_000 };
/** The days the strip under the price shows. */
const STRIP_DAYS = 6;

const PRICE_MOVED = 'The price changed while you were paying, so we stopped. Please check it and book again.';

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short' });
/** When the price stops being held, as the customer reads it: "Thu 11:00". */
const heldUntilWords = (iso: string | null) =>
  iso ? `${WEEKDAY.format(new Date(iso))} ${clockLabel(iso)}` : null;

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
  /** The wallet took the payment: show the booked screen and wait for the API to confirm it. */
  onWalletPaid: (paidFor: PaidFor) => void;
  onWalletActive: (active: boolean) => void;
  onWalletFailed: () => void;
  pace?: typeof EXPRESS_PACE;
  /** The customer-picks model: named offers under Handy's price. Absent where the API has none. */
  picks?: PicksPage | null;
  /** The handymen's prices seen on this link when she last left, or null when none are kept. */
  seenOffers?: readonly string[] | null;
  /** Keep the handymen's prices she has now seen. */
  onOffersSeen?: (ids: string[]) => void;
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
  onWalletPaid,
  onWalletActive,
  onWalletFailed,
  pace = EXPRESS_PACE,
  picks = null,
  seenOffers = null,
  onOffersSeen,
}: ExpressPageProps) {
  const [picked, setPicked] = useState<ServiceOption[]>([]);
  const [pickReview, setPickReview] = useState(false);
  /** "Every price for your job", opened from the folded line under her price. */
  const [allPrices, setAllPrices] = useState(false);
  const [chosenDeclines, setDeclined] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState(false);
  /** The service address on Review and pay: being saved, and saved before the page has read it back. */
  const [addressBusy, setAddressBusy] = useState(false);
  const [addressSaved, setAddressSaved] = useState(false);
  /** The checkout said the address is still needed, whatever the page last read. */
  const [addressAsked, setAddressAsked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [walletKind, setWalletKind] = useState<WalletKind | null>(null);
  const [toast, setToast] = useState(false);
  const [arrivedToast, setArrivedToast] = useState<string | null>(null);
  const [nudge, setNudge] = useState(false);
  const activeWallet = useRef<WalletStart | null>(null);
  const sheetOption = useRef<WalletSelection | null>(null);
  const sheetOptions = useRef<(VisitOption & WalletSelection)[]>([]);
  /** What the customer had chosen when the wallet took the payment. */
  const paidFor = useRef<PaidFor | null>(null);

  const declined = quote.lines
    .filter(
      (line) =>
        line.answer === 'declined' ||
        (quote.answerable && line.answer === null && chosenDeclines.includes(line.key)),
    )
    .map((line) => line.key);
  // The gift card is one arm of an A/B test: in the other, no gift is offered and none is booked.
  // A named handyman selected: his price, his diary and his own booking replace Handy's, and the
  // welcome gift (which rides on Handy's checkout) is not offered with it.
  // Jobs crossed off: each handyman's price as booking him with those jobs dropped would charge, from
  // the API (the same charge the booking takes), refreshed as offers arrive.
  const kept = useQuery({
    queryKey: ['picks-kept', declined.join(',')],
    queryFn: () => client.picks!(declined),
    enabled: Boolean(picks && declined.length > 0 && client.picks),
    refetchInterval: 5_000,
    retry: false,
  });
  const keptPrices = useMemo(
    () =>
      new Map(
        (declined.length > 0 ? (kept.data?.offers ?? []) : []).map((o) => [
          o.offerId,
          {
            pricePence: o.totalPence,
            depositPence: o.depositPence,
            unbookable: !o.bookable,
          },
        ]),
      ),
    [declined.length, kept.data],
  );
  const pricedOffer = useCallback(
    <T extends { id: string; pricePence: number; depositPence: number; unbookable?: boolean }>(o: T): T => {
      const found = keptPrices.get(o.id);
      return found ? { ...o, ...found } : o;
    },
    [keptPrices],
  );
  const picksShown = useMemo(
    () => (picks ? { ...picks.view, offers: picks.view.offers.map(pricedOffer) } : null),
    [picks, pricedOffer],
  );
  const rawPick = picks?.selection.offer ?? null;
  const pick = rawPick ? pricedOffer(rawPick) : null;
  // The handyman she had picked can no longer be booked for the jobs she keeps: back to Handy AI (or to
  // no choice, on a job with no Handy AI price), and his greyed row says why.
  const pickedOff = Boolean(pick?.unbookable);
  useEffect(() => {
    if (pickedOff) picks?.selection.select(null);
  }, [pickedOff, picks?.selection]);
  // Ben has kept this job to the guide, or it is not judged yet: no Handy AI price to book, only the
  // handymen's. The same page, in its range state.
  const rangeOnly = Boolean(picks && !picks.view.instant);
  const guide = picks?.view.guide ?? null;
  // Handy AI on an unsure scope, selected: its price is fixed once her photos are checked.
  const checkFirst = Boolean(picks?.view.instant?.checkFirst);
  const clock = useClock();
  // Handy AI's price is done within a window, not on a day she picks: the bar and the sheet say so.
  const handyAi = picks?.view.instant && !pick ? handyAiWindow(clock()) : null;
  // Under customer picks with an instant price, Handy AI's card takes the gift card's place: no
  // welcome gift is offered there.
  const offer =
    variation.giftCard === 'shown' && !pick && !picks?.view.instant ? view.welcomeGift : undefined;
  const dropGift = useCallback(() => {
    onGiftChange(null);
    setProblem(GIFT_GONE);
  }, [onGiftChange]);
  const dropOptions = useCallback(() => {
    setPicked([]);
    setProblem(OPTION_GONE);
  }, []);
  const state = useExpressChoice({
    view: offer ? view : { ...view, welcomeGift: undefined },
    quote,
    client,
    declined,
    gift: offer ? gift : null,
    picked,
    presetDay: variation.defaultDay === 'preset',
    onGiftRefused: dropGift,
    onOptionRefused: dropOptions,
  });
  const { choice, due, tiers } = state;
  // Her price for the jobs she keeps, as the page priced it: crossing one off moves it.
  const instantPrice = due?.totalPence ?? picks?.view.instant?.pricePence ?? 0;
  const giftOption = offer?.options.find((option) => option.id === gift) ?? null;
  const giftLabel = state.activeGift && giftOption ? giftOption.label : null;
  const heldUntil = heldUntilWords(view.priceLockedUntil);
  // With picks the page is Handy's own until a handyman is picked, then his: the header, "Checked by"
  // and "Meet your handyman" follow the selection.
  const shown = picks ? viewAs({ ...view, handymanName: null, skin: null }, pick) : view;
  const who = shown.handymanName;
  const offeredOptions = useMemo(
    () =>
      client.price && !quote.lines.some((line) => line.serviceOption) ? (view.serviceOptions ?? []) : [],
    [client.price, quote.lines, view.serviceOptions],
  );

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
  // A return visit: the handymen's prices that came while she was away are marked new, and said once.
  const { fresh, away } = useFreshOffers(picks?.view.offers ?? null, seenOffers, onOffersSeen);
  const arrived = arrivedWords(away);
  const toldArrived = useRef(false);
  useEffect(() => {
    if (!arrived || toldArrived.current) return;
    const show = setTimeout(() => {
      toldArrived.current = true;
      setArrivedToast(arrived);
    }, pace.toastAfterMs);
    return () => clearTimeout(show);
  }, [arrived, pace.toastAfterMs]);
  useEffect(() => {
    if (!arrivedToast) return;
    const hide = setTimeout(() => setArrivedToast(null), pace.toastForMs);
    return () => clearTimeout(hide);
  }, [arrivedToast, pace.toastForMs]);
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
  const chooseFrom = (source: 'strip' | 'panel', next: VisitChoice) => {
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
  const refused = (error: unknown, fallback: string) => {
    const code = error instanceof QuoteFailure ? error.code : '';
    if (code === 'gift_unavailable') onGiftChange(null);
    if (code === 'option_unavailable') setPicked([]);
    if (code === 'service_address_required' && client.serviceAddress) {
      // The address is the one thing missing: the sheet asks for it again, not to message us.
      setAddressSaved(false);
      setAddressAsked(true);
      setReview(true);
    }
    setProblem(
      REFUSALS[code] ??
        (['quote_expired', 'already_accepted', 'payment_in_progress'].includes(code) ? null : fallback),
    );
    state.refresh();
    // Whatever changed under the customer, the page shows it as it stands now.
    onChanged();
  };
  const pay = useMutation({
    mutationFn: () => client.checkout(state.request!),
    onSuccess: (started) => onPay(started.payUrl),
    onError: (error) => refused(error, COULD_NOT_START),
  });
  const payByCard = () => {
    if (!state.request || pay.isPending) return;
    setProblem(null);
    pay.mutate();
  };
  // A job with no full service address on record takes it on Review and pay, before any way to pay.
  const addressNeeded =
    Boolean(client.serviceAddress) && !addressSaved && (view.serviceAddress?.needed === true || addressAsked);
  // Book is the bar's, for everyone: it opens Review and pay, where the ways to pay are.
  const book = () => {
    track({ name: 'book_tapped' });
    if (!state.ready) return open ? undefined : openPanel();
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
            // The wallet charges exactly what the sheet shows, and asks for no address of its own:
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
        setReview(false);
        openPanel();
        return null;
      }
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
      endWallet();
      onChanged();
    },
    onApprove: async () => {
      const selected = sheetOption.current;
      if (!selected) return { kind: 'unhandled' };
      try {
        const started = await client.checkoutWallet!(selected.request);
        // The payment is for what the sheet showed, or it is not confirmed at all.
        if (started.amountPence !== selected.due.todayPence) {
          await client.cancel().catch(() => undefined);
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
        return { kind: 'unhandled' };
      }
    },
    onPaid: () => {
      const chosen = paidFor.current ?? { when: sheetOption.current?.when ?? choiceLong(choice, who) };
      endWallet();
      setReview(false);
      onWalletPaid(chosen);
    },
    onFailed: () => {
      endWallet();
      onWalletFailed();
    },
  };
  // wallet_shown: the wallet's own button is on Review and pay, ready to pay, once per opening.
  const walletOnSheet = review && !addressNeeded && walletOffered && walletKind !== null;
  useEffect(() => {
    if (walletOnSheet && walletKind) track({ name: 'wallet_shown', wallet: walletKind });
  }, [walletOnSheet, walletKind, track]);
  // ---- the page
  const flex = tierNamed(tiers, 'flex');
  const cheapest = Math.min(...tiers.filter((t) => !t.premiumPence).map((t) => t.totalPence), Infinity);
  // Every day the first available handyman can come; the strip shows the first few of them.
  const bookable = state.calendar.filter((cell) => cell.nearby || cell.standard);
  const strip = bookable.slice(0, STRIP_DAYS);
  const facts = presentationFacts(
    quote.lines.filter((line) => !declined.includes(line.key)),
    state.availability,
  );
  const selectedDay = (day: string) =>
    (choice.kind === 'nearby' && choice.days.length === 1 && choice.days[0] === day) ||
    (choice.kind === 'day' && choice.day === day);
  const priceProblem = state.priceFailed
    ? state.priceFailed === 'needs_confirmation'
      ? REFUSALS.needs_confirmation!
      : COULD_NOT_PRICE
    : null;
  const shownProblem = problem ?? priceProblem;

  // Her jobs, each with its price and a way to cross it off, then the total: under the price under
  // customer picks, lower down on the plain page.
  const jobLines = (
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
        setDeclined(declined.includes(key) ? declined.filter((k) => k !== key) : [...declined, key]);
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
        // Charged on top of the jobs (fast-track, the fixed-price guarantee): shown above
        // the total so the list adds up to it.
        !pick && state.rows.some(isFeeRow) ? (
          <ul className="ex-fee-rows" aria-label="Also in your price">
            {state.rows.filter(isFeeRow).map((row) => (
              <li key={row.label}>
                <span>{row.label}</span>
                <span>{pounds(row.pence)}</span>
              </li>
            ))}
          </ul>
        ) : null
      }
      totalPence={due ? due.totalPence : null}
    />
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="cq-tw">
        <div className="ex min-h-screen bg-slate-50 font-sans relative text-slate-900">
          {/* The instant price selected: her quote is Handy's, a plain "H", until she picks a handyman. Handy AI is only its byline. */}
          {picks?.view.instant && !pick ? (
            <StickyHeader
              business={view.business}
              skin={{ name: HANDY_HEADER.name, photoUrl: null, intro: null, trades: [] }}
              tagline={HANDY_HEADER.tagline}
              initial={HANDY_HEADER.initial}
              outline
            />
          ) : (
            <StickyHeader business={view.business} skin={shown.skin ?? null} outline />
          )}
          <ValueHero view={shown} greeting={picks?.view.instant ? PRICE_READY : null}>
            {quote.explanation && !picks?.view.instant && <Explanation text={quote.explanation} />}
          </ValueHero>
          <div className="relative z-30 -mt-20 mb-4 px-4">
            <div className="w-full max-w-lg mx-auto">
              <QuoteTimer
                lockedUntil={rangeOnly ? null : view.priceLockedUntil}
                totalPence={quote.totalPence}
                calm={!firstVisit}
              >
                <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 rounded-3xl overflow-hidden shadow-[0_-12px_48px_-8px_rgba(2,6,23,0.9),0_24px_60px_-12px_rgba(0,0,0,0.85)]">
                  <div className="p-6 text-center" role="region" aria-label="Your price">
                    <PresentationLead view={view} quote={quote} tiers={tiers} facts={facts} />
                    {/* Under customer picks the cards name the price, so the instant price needs no caption. */}
                    {!picks && (
                      <div className="text-slate-400 text-sm mb-1">
                        {pick
                          ? `${pick.firstName}’s price`
                          : view.customerFirstName
                            ? `${view.customerFirstName}, your quote`
                            : 'Your quote'}
                      </div>
                    )}
                    {rangeOnly && !pick ? (
                      // No Handy AI price on this job (Ben keeps it to the guide): the range, and the
                      // handymen's prices below are the only things to book.
                      <>
                        <div className="text-slate-400 text-sm mb-1">Handy&rsquo;s guide for this job</div>
                        <div
                          className="text-4xl font-black tabular-nums text-white"
                          data-testid="quote-guide"
                        >
                          {guide
                            ? `${pounds(guide.lowPence)} to ${pounds(guide.highPence)}`
                            : 'Prices are coming'}
                        </div>
                        <p className="text-xs mt-1 text-slate-300">
                          Handymen name a fixed price within this guide. Pick one to book.
                        </p>
                      </>
                    ) : (
                      <div className="text-5xl font-black tabular-nums text-white" data-testid="quote-total">
                        {pick ? pounds(pick.pricePence) : due ? pounds(due.totalPence) : '…'}
                      </div>
                    )}
                    {/* The insurer's cover, straight under the price. */}
                    <CoverBadge trust={view.trust} />
                    {!(rangeOnly && !pick) && (
                      <div className="text-xs mt-1 leading-snug">
                        <span className="font-bold text-white">
                          {checkFirst && !pick ? 'Fixed once checked' : 'All-in fixed price.'}
                        </span>{' '}
                        {checkFirst && !pick && due && state.paymentOption !== 'pay_in_full' ? (
                          // Kept to one line on a phone: the photo check takes the room "Just" had.
                          <span style={{ color: 'var(--quote-green)' }}>
                            · {pounds(due.todayPence)} to reserve today
                          </span>
                        ) : pick ? (
                          <span style={{ color: 'var(--quote-green)' }}>
                            Just {pounds(pick.depositPence)} to reserve today.
                          </span>
                        ) : (
                          due && (
                            <span style={{ color: 'var(--quote-green)' }}>
                              {state.paymentOption === 'pay_in_full'
                                ? `Pay ${pounds(due.todayPence)} in full today.`
                                : `Just ${pounds(due.todayPence)} to reserve today.`}
                            </span>
                          )
                        )}
                      </div>
                    )}
                    {rangeOnly && pick && guide && (
                      <p className="pk-guide">
                        Handy&rsquo;s guide for this job: {pounds(guide.lowPence)} to{' '}
                        {pounds(guide.highPence)}
                      </p>
                    )}
                    {!rangeOnly && <PriceAdjustments adjustments={state.adjustments} />}
                    {/* Under customer picks her one price stands alone: no cheaper day is held out beside it. */}
                    {!pick && !rangeOnly && !picks?.view.instant && due && cheapest < due.totalPence && (
                      <p className="ex-flexhint">From {pounds(cheapest)} if you’re flexible on the day</p>
                    )}
                    {facts?.oneVisit && !picks && <span className="ex-pill">All done in one visit</span>}

                    {/* Under customer picks, what her price covers comes straight under it, before Handy AI's card. */}
                    {picks?.view.instant && jobLines}
                    {picks?.view.instant && !pick && !view.checkout && (
                      <HandyAiCard
                        instant={picks.view.instant}
                        why={quote.explanation}
                        lines={quote.lines.filter(
                          (line) =>
                            !declined.includes(line.key) && !line.giftListPricePence && !line.serviceOption,
                        )}
                      />
                    )}
                    {offer && (
                      <GiftCard
                        offer={offer}
                        picked={giftOption && giftTiles(offer).includes(giftOption) ? giftOption.id : null}
                        paused={state.giftPaused}
                        handymanName={who}
                        heldUntil={heldUntil}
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

                    {!view.checkout &&
                      !view.datesRefreshing &&
                      state.availability &&
                      noDayOnOffer(state.availability.tiers, state.availability.dates) && (
                        <p className="ex-nodays" role="status">
                          {NO_DAY_WORDS}
                        </p>
                      )}
                    {!view.checkout && !picks && strip.length > 0 && (
                      <div className="ex-strip">
                        <p>
                          <strong>Earliest: {longDay(strip[0]!.day)}</strong>
                          {flex?.days.length
                            ? ` · from ${pounds(flex.totalPence)} when ${who ?? 'we are'} ${who ? 'is ' : ''}nearby`
                            : ''}
                        </p>
                        <ul aria-label="Pick a day">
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
                                        : { kind: 'day', day: cell.day, slot: cell.standard!.slots[0]! },
                                    )
                                  }
                                >
                                  <span className="ex-strip-dow">{weekdayOf(cell.day)}</span>
                                  <span className="ex-strip-num">{dateOf(cell.day)}</span>
                                  <span className="ex-strip-price">
                                    {cell.pricePence === null ? '' : pounds(cell.pricePence)}
                                  </span>
                                  <span className="ex-strip-tag">
                                    {on ? 'Your day' : cell.nearby ? 'Nearby' : ''}
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    {picks && picksShown?.instant && !view.checkout && (
                      // A price to book now: hers, chosen for her, and the handymen's as a calm bonus.
                      <YourPrice
                        picks={{ ...picksShown, instant: picksShown.instant }}
                        selection={picks.selection}
                        pricePence={instantPrice}
                        fresh={fresh}
                        media={view.customerMedia}
                        onSeeAll={() => setAllPrices(true)}
                      />
                    )}
                    {picks && picksShown && !picksShown.instant && !view.checkout && (
                      // Nothing to book until a handyman prices: Handy's guide and the handymen's lobby.
                      <ChooseHandyman
                        picks={picksShown}
                        selection={picks.selection}
                        fresh={fresh}
                        windowOpen={picks.windowOpen}
                        media={view.customerMedia}
                      />
                    )}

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
                      quote.lines.some((line) => (line.materialsPence ?? 0) > 0) && (
                        <p className="mt-2 text-[11px] text-center leading-snug text-slate-400">
                          Your deposit covers your materials in full, plus a share of the labour.
                        </p>
                      )}
                    {!picks?.view.instant && jobLines}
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
                      <div className="mt-4 text-left">
                        <Waiting checkout={view.checkout} client={client} onChanged={onChanged} />
                      </div>
                    )}
                    <div className="mt-4 text-left">
                      <Protection businessName={view.business.name} trust={view.trust} />
                    </div>
                    {view.business.whatsapp && (
                      <a
                        className="ex-ask"
                        href={whatsappLink(view.business.whatsapp, 'Hi, I have a question about my quote')}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <MessageCircle size={16} strokeWidth={2.2} aria-hidden="true" />
                        Ask a question on WhatsApp
                      </a>
                    )}
                  </div>
                </div>
              </QuoteTimer>
            </div>
          </div>
          {/* One story, light and navy in turn so no two light sections meet: why not cheaper, the
              people (his band and the team's run together), their work, what customers say, the
              kind of work, the guarantee, the comparison, and the closing line. */}
          <WhyNotCheaper view={view} />
          <MeetHandyman
            view={shown}
            minutes={quote.estimatedMinutes + (giftOption && state.activeGift ? giftOption.minutes : 0)}
          />
          <TeamSection team={view.team} dark />
          <Reels view={view} />
          <SocialProof view={view} dark />
          <WorkGallery view={view} />
          <Guarantee
            businessName={view.business.name}
            trust={view.trust}
            imageUrl={view.skin?.scenes?.guarantee}
          />
          <Compare />
          <BuyCheap dark />
          <Footer business={view.business} />
          {/* Room under the footer for the sticky bar and the chip above it, so the footer and its
              link to the privacy notice can be scrolled clear of them. */}
          <div className="h-48 bg-slate-50" aria-hidden="true" />

          {allPrices && picks && picksShown?.instant && !view.checkout && (
            <EveryPriceSheet
              picks={picksShown}
              selection={picks.selection}
              pricePence={instantPrice}
              fresh={fresh}
              onClose={() => setAllPrices(false)}
            />
          )}
          {pick && picks?.day && !view.checkout && !pickReview && (
            <PicksBar
              offer={pick}
              day={picks.day}
              theme={variation.barTheme}
              busy={picks.busy}
              problem={picks.problem}
              onBook={() => setPickReview(true)}
            />
          )}
          {pick && picks?.day && pickReview && !view.checkout && (
            <PickReviewSheet
              offer={pick}
              day={picks.day}
              jobs={quote.lines
                .filter((line) => !declined.includes(line.key))
                .map((line) => line.description)}
              busy={picks.busy}
              problem={picks.problem}
              onPay={() => picks.book(declined)}
              onClose={() => setPickReview(false)}
            />
          )}
          {!pick && !rangeOnly && !activeWallet.current && !view.checkout && !review && (
            <ExpressBar
              theme={variation.barTheme}
              open={open}
              onOpen={openPanel}
              onClose={() => setOpen(false)}
              state={state}
              client={client}
              datesEmpty={view.dates.length === 0}
              {...(view.window ? { searched: view.window } : {})}
              handymanName={who}
              offered={offeredOptions}
              onToggleOption={toggleOption}
              onChoose={(next) => chooseFrom('panel', next)}
              onPayOption={payOption}
              onBook={book}
              busy={pay.isPending}
              toast={toast && giftLabel ? `Welcome gift added: ${giftLabel}, free` : arrivedToast}
              toastIcon={toast && giftLabel ? 'gift' : 'price'}
              nudge={
                // Customer picks shows no "price held" pill on the bar: the price card already says it is locked.
                !picks && nudge && heldUntil
                  ? giftLabel
                    ? `Your free job is saved · price held till ${heldUntil}`
                    : `Price held till ${heldUntil}`
                  : null
              }
              problem={shownProblem}
              dayText={handyAi ? `Within ${HANDY_AI_WINDOW_DAYS} days` : null}
            />
          )}
          {(review || activeWallet.current) && (
            <ReviewSheet
              profile={
                picks?.view.instant ? (
                  <>
                    <ProfileHead
                      picture={null}
                      initial={HANDY_HEADER.initial}
                      title={HANDY_HEADER.name}
                      sub={HANDY_HEADER.tagline}
                    />
                    <WeekWindow />
                  </>
                ) : null
              }
              visit={
                handyAi
                  ? {
                      top: 'Within',
                      num: `${HANDY_AI_WINDOW_DAYS}d`,
                      when: handyAi.words,
                      sub: 'Your handyman confirms the day within 2 hours',
                    }
                  : null
              }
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
                setReview(false);
                openPanel();
              }}
              onClose={() => {
                if (!activeWallet.current) setReview(false);
              }}
              address={
                addressNeeded ? (
                  <AddressForm
                    view={view}
                    client={client}
                    onBusy={setAddressBusy}
                    onSaved={() => {
                      setAddressSaved(true);
                      setAddressAsked(false);
                      setProblem(null);
                      // The page reads the quote again: the address is on record.
                      onChanged();
                    }}
                  />
                ) : null
              }
              addressBusy={addressBusy}
              wallet={
                walletOffered && walletStart ? (
                  <WalletButton load={loadWallet!} start={walletStart} handlers={walletHandlers} />
                ) : null
              }
              walletUsable={walletOffered && walletKind !== null}
            />
          )}
        </div>
      </div>
    </MotionConfig>
  );
}
