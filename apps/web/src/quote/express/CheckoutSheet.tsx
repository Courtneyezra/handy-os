/**
 * Book your visit: the ready-to-pay sheet. Book and Change on the bar both open it, with the day the
 * bar shows and the deposit already chosen, and one footer button that pays: the device wallet's own
 * where the phone has one, else the card fields in the sheet and Pay with the amount, else the
 * provider's card page. The day choices open downward in place; Priority, one suggested extra and
 * deposit or all of it are beneath.
 *
 * Nothing costing more arrives chosen. Where Priority is the only visit free, it still arrives
 * unchosen: its request to start early is shown at once, and ticking it chooses it.
 *
 * No press on the footer does nothing: a press that cannot pay yet is reported to the page
 * (`onBlocked`), which hands it back as `blocked`, and the sheet moves to what is missing and says
 * so. Nothing here is worked out: every amount is the API's for the choice, or for its tier.
 */
import {
  FLEXIBLE_DAY_NOTICE_HOURS,
  type QuoteBookBlock,
  type QuotePageView,
  type QuoteSheetSettings,
  type ServiceOption,
  type ServiceOptionOffer,
} from '@handy-os/contracts';
import { Check, ChevronDown, ChevronRight, Lock, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { PrivacyLink } from '../../privacy/PrivacyLink';
import type { QuoteClient } from '../api';
import { pounds, SLOT_LABELS } from '../format';
import { optionPriceWords } from '../ServiceOptions';
import { SharedWindowNote, useWidening } from '../WindowNote';
import { ADDRESS_FORM } from './AddressForm';
import {
  DayCalendar,
  DayParts,
  jobsOnVisit,
  LetUsPick,
  PayRows,
  PriceReceipt,
  PriorityChoice,
  TodayChoice,
  TrustRow,
  VisitJobs,
  type HandyPrice,
} from './Choosing';
import {
  longDay,
  NO_DAY_WORDS,
  noDayOnOffer,
  shortDay,
  tierNamed,
  type Quote,
  type VisitChoice,
} from './choice';
import type { Due, ExpressChoice } from './useExpressChoice';
import type { WalletKind } from './wallet';

/** A press that could not pay, and how many there have been: the same one again is said again. */
export interface BlockedPress {
  reason: QuoteBookBlock;
  count: number;
}

/** Where the footer's yellow button takes a card payment: in the sheet, or to the provider's page. */
export type CardPath = 'fields' | 'hosted';

const WALLET_NAMES: Record<WalletKind, string> = { apple: 'Apple Pay', google: 'Google Pay' };

/** Off the sheet but still laid out: the provider's button mounts before the page can use it. */
const PARKED = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  opacity: 0,
  pointerEvents: 'none',
} as const;

/**
 * Priority is on offer and nothing else is: no day on the calendar and no "let us pick". Today on
 * Handy's price is sold as Priority, so it leaves Priority the only visit.
 */
export function onlyPriority(state: ExpressChoice, handyPrice: HandyPrice | null): boolean {
  const priority = handyPrice
    ? handyPrice.priorityPence !== null
    : Boolean(tierNamed(state.tiers, 'priority')?.days.length);
  const letUsPick = handyPrice ? Boolean(handyPrice.flexible) : Boolean(tierNamed(state.tiers, 'relax'));
  return priority && !letUsPick && !state.calendar.some((cell) => cell.nearby || cell.standard);
}

/**
 * What the sheet quotes while Priority is all there is and is not yet chosen: the Priority tier's
 * own amounts, so the figure by the button is the one ticking leads to.
 */
function priorityAmounts(state: ExpressChoice) {
  const tier = tierNamed(state.tiers, 'priority');
  if (!tier) return null;
  const deposit = {
    totalPence: tier.totalPence,
    duePence: tier.depositPence,
    balancePence: tier.totalPence - tier.depositPence,
  };
  const full = tier.payInFull ?? null;
  const due: Due =
    state.paymentOption === 'pay_in_full' && full
      ? { totalPence: tier.totalPence, todayPence: full.duePence, balancePence: 0 }
      : { totalPence: tier.totalPence, todayPence: deposit.duePence, balancePence: deposit.balancePence };
  return { deposit, full, due };
}

/** The visit chosen, in the sheet's words: the day, what sets its price apart, and who sets the time. */
function visitWords(
  state: ExpressChoice,
  who: string | null,
  handyPrice: HandyPrice | null,
  allPriority: boolean,
): { when: string; note: string | null; more: string | null } {
  const { choice } = state;
  const name = who ?? 'Your handyman';
  const saved = state.savingPence > 0 ? `${pounds(state.savingPence)} less` : null;
  const part = (slot: keyof typeof SLOT_LABELS) => SLOT_LABELS[slot].name.toLowerCase();
  const withWho = who ? `with ${who}` : null;
  switch (choice.kind) {
    case 'nearby': {
      const days = [...choice.days].sort();
      return {
        when: days.length === 1 ? longDay(days[0]!) : days.map(shortDay).join(', '),
        note: saved ? `Nearby day · ${saved}` : 'Nearby day',
        more: days.length === 1 ? `${name} confirms the time` : `${name} confirms one of these days`,
      };
    }
    case 'day': {
      const band = state.parts.routeBandPence;
      return {
        when: `${longDay(choice.day)} · ${part(choice.slot)}`,
        note: band > 0 ? `This day adds ${pounds(band)}` : 'Standard day',
        more: withWho,
      };
    }
    case 'priority':
      return {
        when: `Priority · ${longDay(choice.day)} · ${part(choice.slot)}`,
        note: 'Our fastest visit',
        more: withWho,
      };
    case 'priority_48h':
      return { when: 'Within 48 hours', note: 'Our fastest visit', more: null };
    case 'today':
      return {
        when: `Today, ${longDay(choice.day)} · ${part(choice.slot)}, ${SLOT_LABELS[choice.slot].hours}`,
        note: 'At Priority’s price',
        more: null,
      };
    case 'relax':
      return {
        when: 'We pick the day',
        note: saved ? `${saved} than a standard day` : null,
        more: handyPrice?.flexible
          ? `Done by ${longDay(handyPrice.flexible.through)}. We tell you the day at least ${FLEXIBLE_DAY_NOTICE_HOURS} hours before.`
          : 'We tell you the day ahead',
      };
    default:
      return {
        when: allPriority ? 'Priority is the only visit free just now' : 'Pick a day',
        note: null,
        more: null,
      };
  }
}

export interface CheckoutSheetProps {
  view: QuotePageView;
  quote: Quote;
  state: ExpressChoice;
  settings: QuoteSheetSettings;
  client: QuoteClient;
  declined: readonly string[];
  giftLabel: string | null;
  heldUntil: string | null;
  who: string | null;
  handyPrice: HandyPrice | null;
  /** The instant price on an unsure scope: it is fixed once the photos are checked. */
  checkFirst: boolean;
  offered: readonly ServiceOptionOffer[];
  /** The price card already offers the extras: the sheet does not offer them again. */
  extrasOnCard?: boolean;
  /** No day is on offer: the footer is a message to the business (`href`) instead of paying. */
  noDays: { href: string | null } | null;
  onChoose: (next: VisitChoice) => void;
  onPayOption: ExpressChoice['setPaymentOption'];
  onToggleOption: (option: ServiceOption) => void;
  onDaysOpened: () => void;
  onClose: () => void;
  /** A payment is under way: in the phone's wallet, or being confirmed from the card fields. */
  paying: 'wallet' | 'card' | null;
  /** The card page is being asked for. */
  busy: boolean;
  problem: string | null;
  /** What became of a payment that did not go through. */
  notice: string | null;
  blocked: BlockedPress | null;
  onBlocked: (reason: QuoteBookBlock) => void;
  /** The footer's own button, other than the wallet's: pay by card, wherever `cardPath` takes it. */
  onPay: () => void;
  /** The payment waiting from before: close the sheet and show where it stands. */
  onSeeStatus: () => void;
  /** The service address form, while paying still needs the address; null once it is on record. */
  address: ReactNode;
  addressBusy: boolean;
  /** The device wallet's own button, where the page offers one. `walletKind` is undefined until heard. */
  wallet: ReactNode;
  walletKind: WalletKind | null | undefined;
  /** The wallet's own button has become the footer's. Stable across renders, or it counts again. */
  onWalletShown: (kind: WalletKind) => void;
  /** The customer asked for the card over the wallet. */
  cardChosen: boolean;
  onCardChosen: (chosen: boolean) => void;
  cardPath: CardPath;
  /** The provider's card fields, and whether they are there to be typed in. */
  cardFields: ReactNode;
  cardReady: boolean;
  /** Closed and sliding away: still drawn, and no longer there to use. */
  leaving: boolean;
}

export function CheckoutSheet(props: CheckoutSheetProps) {
  const { view, quote, state, settings, who, handyPrice, offered, blocked, paying, leaving } = props;
  const ids = useId();
  const [daysOpen, setDaysOpen] = useState(false);
  const [moreExtras, setMoreExtras] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const daysToggle = useRef<HTMLButtonElement>(null);
  const tick = useRef<HTMLInputElement>(null);
  const cardSection = useRef<HTMLElement>(null);
  const fold = useRef<HTMLDivElement>(null);
  const refusal = useRef<HTMLDivElement>(null);

  const { choice } = state;
  const checkoutOpen = Boolean(view.checkout) && !paying;
  const allPriority = onlyPriority(state, handyPrice);
  const awaitingPriority = allPriority && choice.kind === 'none';
  const priority = awaitingPriority && !view.checkout ? priorityAmounts(state) : null;
  const due = priority?.due ?? state.due;
  const full = state.paymentOption === 'pay_in_full';
  const priorityOutside = settings.priorityRow || allPriority;
  const jobCount = jobsOnVisit(quote, props.declined).length;
  const words = visitWords(state, who, handyPrice, allPriority);

  // ---- the days
  const openDays = () => {
    setDaysOpen(true);
    props.onDaysOpened();
  };
  const noOtherDay = !state.calendar.some((cell) => cell.nearby || cell.standard);
  const nothingAtAll = Boolean(
    state.availability && noDayOnOffer(state.availability.tiers, state.availability.dates),
  );
  const widening = useWidening(view.window, props.client);
  const laterToShow = Boolean(view.window?.laterDates && widening.target);
  // With no day on the calendar and open days past her window, widening is the way to a day.
  const showLater = state.blocker === 'day' && !awaitingPriority && noOtherDay && laterToShow;
  // From a standard day, the cheaper nearby one is a tap away.
  const flex = tierNamed(state.tiers, 'flex');
  const pick = tierNamed(state.tiers, 'pick_a_day');
  const nearest = flex?.days.map((d) => d.day).sort()[0];
  const lessPence = flex && pick ? pick.totalPence - flex.totalPence : 0;
  const swap = choice.kind === 'day' && nearest && lessPence > 0 ? nearest : null;

  // ---- a press that could not pay: move to what is missing
  const stillMissing =
    blocked &&
    (blocked.reason === 'day'
      ? state.blocker === 'day' && !awaitingPriority
      : blocked.reason === 'early_start'
        ? state.blocker === 'early_start' || awaitingPriority
        : blocked.reason === 'pricing'
          ? state.blocker === 'pricing'
          : blocked.reason === 'card');
  const missing = stillMissing ? blocked.reason : null;
  useEffect(() => {
    if (!blocked) return;
    const opens = blocked.reason === 'day' || (blocked.reason === 'early_start' && !priorityOutside);
    if (opens) setDaysOpen(true);
    // After the fold has opened, so that what it holds is there to move to.
    const moving = setTimeout(() => {
      const target =
        blocked.reason === 'day'
          ? (fold.current?.querySelector<HTMLElement>(
              '.ex-cal-day:not(:disabled), .ex-row, .ex-window-btn',
            ) ?? daysToggle.current)
          : blocked.reason === 'early_start'
            ? tick.current
            : blocked.reason === 'card'
              ? cardSection.current
              : null;
      target?.scrollIntoView?.({ block: 'center' });
      // The card fields take their own focus from the page: the provider owns what is inside them.
      if (blocked.reason !== 'card') target?.focus();
    }, 0);
    return () => clearTimeout(moving);
    // A new press, not a new render of the same one.
  }, [blocked?.count]);

  // A refusal is drawn at the foot of what scrolls: out of sight, the press would seem to do nothing.
  useEffect(() => {
    if (props.problem || props.notice) refusal.current?.scrollIntoView?.({ block: 'nearest' });
  }, [props.problem, props.notice]);

  const hint = (reason: QuoteBookBlock, text: string) =>
    missing === reason ? (
      <p key={blocked!.count} className="ex-hint" role="alert">
        {text}
      </p>
    ) : null;

  // ---- leaving and arriving
  const { onClose } = props;
  useEffect(() => {
    if (leaving) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, leaving]);
  useEffect(() => dialog.current?.focus({ preventScroll: true }), []);

  // ---- the footer
  const walletOffered = props.wallet !== null;
  // False while the footer does something else, and then nothing to pay with is shown either.
  const footerPays = !props.address && !checkoutOpen && !props.noDays && !showLater;
  const showWallet = footerPays && walletOffered && Boolean(props.walletKind) && !props.cardChosen;
  // Counted from here, so that only a wallet the footer really shows is counted.
  const shownKind = showWallet && !leaving ? props.walletKind : null;
  const { onWalletShown } = props;
  useEffect(() => {
    if (shownKind) onWalletShown(shownKind);
  }, [shownKind, onWalletShown]);
  const showFields =
    footerPays &&
    props.cardPath === 'fields' &&
    !showWallet &&
    (!walletOffered || props.walletKind === null || props.cardChosen);
  // Once drawn the fields stay, so going back to the wallet and returning keeps what was typed.
  const [fieldsDrawn, setFieldsDrawn] = useState(showFields);
  if (showFields && !fieldsDrawn) setFieldsDrawn(true);
  const amount = due ? pounds(due.todayPence) : null;

  const primary = () => {
    if (props.address)
      return (
        <button type="submit" form={ADDRESS_FORM} className="ex-book" disabled={props.addressBusy}>
          {props.addressBusy ? 'Saving…' : 'Save address'}
          <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
        </button>
      );
    if (checkoutOpen)
      return (
        <button type="button" className="ex-book" onClick={props.onSeeStatus}>
          See payment status
        </button>
      );
    if (props.noDays)
      return props.noDays.href ? (
        <a className="ex-book" href={props.noDays.href} target="_blank" rel="noopener noreferrer">
          Message us
          <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
        </a>
      ) : (
        <button type="button" className="ex-book" disabled>
          No dates online
        </button>
      );
    if (showLater)
      return (
        <button
          type="button"
          className="ex-book"
          disabled={widening.pending}
          onClick={() => {
            props.onBlocked('day');
            widening.go();
          }}
        >
          Later dates
          <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
        </button>
      );
    if (showWallet) return null;
    const underWay = paying === 'card' || props.busy;
    return (
      <button
        type="button"
        className="ex-book"
        disabled={underWay}
        aria-busy={underWay || undefined}
        onClick={() => {
          // Still hearing from the wallet: the card is there without waiting for it.
          if (props.cardPath === 'fields' && !showFields) {
            props.onCardChosen(true);
            cardSection.current?.scrollIntoView?.({ block: 'center' });
            return;
          }
          props.onPay();
        }}
      >
        {paying === 'card'
          ? 'Confirming…'
          : props.busy
            ? 'One moment…'
            : props.cardPath === 'fields'
              ? `Pay ${amount ?? ''}`.trim()
              : amount
                ? `Pay ${amount} by card`
                : 'Pay by card'}
      </button>
    );
  };

  const otherWay =
    !footerPays || paying ? null : showWallet ? (
      <button
        type="button"
        className="ex-alt"
        onClick={() => (props.cardPath === 'fields' ? props.onCardChosen(true) : props.onPay())}
      >
        Pay by card instead
      </button>
    ) : walletOffered && props.walletKind && props.cardChosen ? (
      <button type="button" className="ex-alt" onClick={() => props.onCardChosen(false)}>
        Use {WALLET_NAMES[props.walletKind]} instead
      </button>
    ) : null;

  const priorityRows = (
    <>
      <TodayChoice
        state={state}
        handyPrice={handyPrice}
        onChoose={props.onChoose}
        off={state.standard}
        tickRef={tick}
      />
      <PriorityChoice
        state={state}
        handyPrice={handyPrice}
        onChoose={props.onChoose}
        off={state.standard}
        // Today chosen shows its own tick: one request to start early on the sheet at a time.
        askFirst={allPriority && choice.kind !== 'today'}
        tickRef={tick}
      />
      {hint('early_start', `Tick the box to book ${choice.kind === 'today' ? 'today' : 'Priority'}.`)}
    </>
  );

  // ---- the extras
  const lead = settings.extrasOffered === 'one_then_after' ? 1 : 2;
  const extras =
    settings.extrasOffered === 'after_only' || props.extrasOnCard
      ? []
      : moreExtras
        ? offered
        : offered.filter((offer, i) => i < lead || state.adding.includes(offer.option));
  const more = settings.extrasOffered === 'all_before' && extras.length < offered.length;

  return (
    <div
      className="ex-sheet"
      data-leaving={leaving || undefined}
      aria-hidden={leaving || undefined}
      // React 18 knows no `inert` prop: it is passed through as the attribute.
      {...(leaving ? { inert: '' } : {})}
      // Only the dimmed page around the sheet, never a tap on it.
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        className="ex-sheet-body ex-checkout"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
      >
        <header className="ex-sheet-head">
          <div>
            <h1 id={`${ids}-title`}>Book your visit</h1>
            <p>
              {jobCount} job{jobCount === 1 ? '' : 's'} ·{' '}
              {props.checkFirst ? 'fixed once checked' : 'fixed price'}
            </p>
          </div>
          <button
            type="button"
            className="ex-icon-btn"
            aria-label="Close and go back to your quote"
            disabled={paying === 'card'}
            onClick={onClose}
          >
            <X size={22} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </header>
        <div className="ex-sheet-main" {...(paying === 'card' ? { inert: '' } : {})}>
          {props.address}

          <section className="ex-sec" aria-label="Your visit" data-nudge={missing === 'day' || undefined}>
            <div className="ex-when">
              <div className="ex-when-words">
                <small>Your visit</small>
                <b>{words.when}</b>
                {words.note && <span data-good="true">{words.note}</span>}
                {words.more && <span>{words.more}</span>}
              </div>
              {!view.checkout && (
                <button
                  ref={daysToggle}
                  type="button"
                  className="ex-link"
                  aria-expanded={daysOpen}
                  aria-controls={`${ids}-days`}
                  aria-label={daysOpen ? 'Close the day choices' : 'Change the day'}
                  onClick={() => (daysOpen ? setDaysOpen(false) : openDays())}
                >
                  {daysOpen ? 'Close' : 'Change'}
                </button>
              )}
            </div>
            {swap && !daysOpen && !view.checkout && (
              <button
                type="button"
                className="ex-link ex-swap"
                onClick={() => props.onChoose({ kind: 'nearby', days: [swap] })}
              >
                {longDay(swap)} is {pounds(lessPence)} less
              </button>
            )}
            {hint('day', 'Pick a day to book.')}
            {/* With only Priority free, the way to later dates is not left behind Change. */}
            {allPriority && laterToShow && !daysOpen && !view.checkout && (
              <SharedWindowNote
                window={view.window}
                datesEmpty={view.dates.length === 0}
                widening={widening}
              />
            )}
            <div
              ref={fold}
              id={`${ids}-days`}
              className="ex-fold"
              hidden={!daysOpen || Boolean(view.checkout)}
            >
              {daysOpen && !view.checkout && (
                <>
                  <SharedWindowNote
                    window={view.window}
                    datesEmpty={view.dates.length === 0}
                    widening={widening}
                  />
                  {nothingAtAll && !laterToShow ? (
                    <p className="ex-nodays">{NO_DAY_WORDS}</p>
                  ) : (
                    noOtherDay && <p className="ex-flex-note">No other days are free to book just now.</p>
                  )}
                  <DayCalendar
                    state={state}
                    who={who ?? 'Your handyman'}
                    onChoose={props.onChoose}
                    nearbyKey={(maxDates) =>
                      `Green days cost less: ${who ?? 'we are'} ${who ? 'is' : 'already'} nearby.${
                        maxDates > 1 ? ` Pick up to ${maxDates}.` : ''
                      }`
                    }
                  />
                  <DayParts
                    state={state}
                    onChoose={(next) => {
                      props.onChoose(next);
                      setDaysOpen(false);
                      daysToggle.current?.focus();
                    }}
                  />
                  <LetUsPick
                    state={state}
                    handyPrice={handyPrice}
                    onChoose={props.onChoose}
                    off={state.standard}
                  />
                  {!priorityOutside && priorityRows}
                </>
              )}
            </div>
          </section>

          {priorityOutside && !view.checkout && (
            <div className="ex-sec-bare" data-nudge={missing === 'early_start' || undefined}>
              {priorityRows}
            </div>
          )}

          {extras.length > 0 && !view.checkout && (
            <section className="ex-sec" aria-labelledby={`${ids}-extras`}>
              <h2 id={`${ids}-extras`}>Add to this visit · optional</h2>
              <ul className="ex-extras">
                {extras.map((offer) => {
                  const on = state.adding.includes(offer.option);
                  const price = state.optionPrices?.find((p) => p.option === offer.option)?.pricePence;
                  return (
                    <li key={offer.option} data-on={on || undefined}>
                      <span className="ex-extra-words">
                        <b>
                          {offer.label} <em>{state.pricing ? '…' : optionPriceWords(offer, price)}</em>
                        </b>
                        <span>{offer.summary}</span>
                      </span>
                      <button
                        type="button"
                        className="ex-add"
                        aria-pressed={on}
                        aria-label={`${on ? 'Remove' : 'Add'} ${offer.label}`}
                        onClick={() => props.onToggleOption(offer.option)}
                      >
                        {on ? (
                          <>
                            <Check size={14} strokeWidth={3} aria-hidden="true" /> Added
                          </>
                        ) : (
                          '+ Add'
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {more && (
                <button type="button" className="ex-link" onClick={() => setMoreExtras(true)}>
                  More extras
                </button>
              )}
            </section>
          )}

          {!view.checkout && (
            <div className="ex-pays" role="radiogroup" aria-label="How would you like to pay?">
              <PayRows
                deposit={priority ? priority.deposit : state.depositPrice}
                full={priority ? priority.full : state.fullPrice}
                paymentOption={state.paymentOption}
                onPayOption={props.onPayOption}
              />
            </div>
          )}

          {fieldsDrawn && props.cardPath === 'fields' && !props.address && (
            <section
              ref={cardSection}
              className="ex-sec"
              aria-labelledby={`${ids}-card`}
              data-nudge={missing === 'card' || undefined}
              hidden={!showFields}
            >
              <h2 id={`${ids}-card`}>Card details</h2>
              {!props.cardReady && (
                <p className="ex-flex-note" role="status">
                  Loading the card fields…
                </p>
              )}
              {props.cardFields}
              {hint(
                'card',
                props.cardReady
                  ? 'Enter your card details to pay.'
                  : 'One moment: the card fields are loading.',
              )}
            </section>
          )}

          {!awaitingPriority && (
            <details className="ex-price-fold">
              <summary>
                What you are paying for
                <ChevronDown size={16} strokeWidth={2.4} aria-hidden="true" />
              </summary>
              <div className="ex-visit">
                <VisitJobs quote={quote} declined={props.declined} giftLabel={props.giftLabel} />
              </div>
              <PriceReceipt state={state} heldUntil={props.heldUntil} />
            </details>
          )}

          <TrustRow />

          {(props.problem || props.notice) && (
            // Keyed by the press, so that the same words are read out again.
            <div ref={refusal} key={blocked?.count ?? 0} className="ex-bar-alert" role="alert">
              {props.problem && <p>{props.problem}</p>}
              {props.notice && <p>{props.notice}</p>}
            </div>
          )}

          <p className="ex-note">
            <Lock size={12} strokeWidth={2.4} aria-hidden="true" />{' '}
            {showWallet || !footerPays
              ? ''
              : props.cardPath === 'fields'
                ? 'Your card details go straight to our payment provider. '
                : `You pay on ${view.business.name}’s secure card page. `}
            We hold your date while you pay, and payment confirms it. <PrivacyLink />
          </p>
        </div>
        <footer className="ex-sheet-foot ex-checkout-foot">
          {hint('pricing', 'One moment: we are pricing your choice.')}
          <div className="ex-foot-row">
            <div className="ex-foot-sum">
              <small>{full ? 'Pay today' : 'Reserve today'}</small>
              <b>{amount ?? '…'}</b>
              <span>
                {due
                  ? due.balancePence > 0
                    ? `+${pounds(due.balancePence)} after the job`
                    : 'Nothing after the job'
                  : ''}
              </span>
            </div>
            <div className="ex-foot-pay">
              {/* The wallet stays mounted, out of sight, until the provider says it can pay. */}
              {walletOffered && !props.address && (
                <div style={showWallet ? undefined : PARKED} {...(showWallet ? {} : { inert: '' })}>
                  {props.wallet}
                </div>
              )}
              {primary()}
            </div>
          </div>
          {otherWay}
        </footer>
      </div>
    </div>
  );
}
