/**
 * The sticky bar (the handoff's sections 3.3 and 3.4): what is paid today, the day chosen, Change,
 * and the one Book button, for every customer. Where the page uses the ready-to-pay sheet, Book and
 * Change both open it (`CheckoutSheet.tsx`). With that switched off, Book opens Review and pay,
 * where the wallet is, and Change grows the bar over the dimmed quote into every other choice: the
 * days, Priority, "let us pick", the add-ons and how to pay.
 *
 * The bar decides nothing. Each price on it is the API's for that choice, and it reports what was
 * tapped; the page holds the choice and starts the payment.
 */
import { type QuotePageView, type ServiceOption, type ServiceOptionOffer } from '@handy-os/contracts';
import { ChevronRight, Clock, Gift } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { pounds } from '../format';
import type { QuoteClient } from '../api';
import { optionPriceWords } from '../ServiceOptions';
import { ArrivalWindowPicker } from './Ways';
import { SharedWindowNote, useWidening, type Widening } from '../WindowNote';
import {
  DayCalendar,
  DayParts,
  LetUsPick,
  PayRows,
  PriorityChoice,
  TodayChoice,
  type HandyPrice,
} from './Choosing';
import { choiceShort, eveningVisitChosen, NO_DAY_WORDS, noDayOnOffer, type VisitChoice } from './choice';
import type { ExpressChoice } from './useExpressChoice';

export interface ExpressBarProps {
  /** The window the dates were looked for in, and the client that widens it. */
  searched?: QuotePageView['window'];
  datesEmpty?: boolean;
  client?: QuoteClient;
  theme: 'dark' | 'light';
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  state: ExpressChoice;
  handymanName: string | null;
  /** The instant price's own Priority, today and Let us pick, where it is on offer. */
  handyPrice?: HandyPrice | null;
  /** The priced add-ons on offer. Empty when there are none, or once some are lines of the quote. */
  offered: readonly ServiceOptionOffer[];
  onToggleOption: (option: ServiceOption) => void;
  /** The customer chose a visit in the grown bar. */
  onChoose: (choice: VisitChoice) => void;
  onPayOption: (option: 'deposit_then_balance' | 'pay_in_full') => void;
  /**
   * The yellow Book button: starts the payment when the choice is ready, else opens the choices.
   * Pressed in the grown bar with nothing chosen, the bar itself then answers the press.
   */
  onBook: () => void;
  busy: boolean;
  toast: string | null;
  nudge: string | null;
  problem: string | null;
  /** Words in place of the chosen day and Change, where there is no day to change. */
  dayText?: string | null;
  /**
   * No day is on offer: Book would lead nowhere, so the button is a message to the business instead
   * (`href`, its WhatsApp), or says so where it has none.
   */
  noDays?: { href: string | null } | null;
  /** The way chosen on the three-ways price card, which Book names. Absent on the one-Book page. */
  wayName?: string | null;
}

export function ExpressBar(props: ExpressBarProps) {
  const { state, open, theme } = props;
  // Escape closes the grown bar, as tapping the dimmed quote does.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, props.onClose]);

  const widening = useWidening(props.searched, props.client);
  const bar = useRef<HTMLDivElement>(null);
  const nothingChosen = open && state.blocker === 'day';
  // With no day on the calendar and open days past her window, widening is the way to a day.
  const showLater =
    nothingChosen && state.calendar.length === 0 && Boolean(props.searched?.laterDates && widening.target);
  /** Presses of "Pick a day" with nothing chosen: each one points at the choices again. */
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!nothingChosen) setAsked(0);
  }, [nothingChosen]);
  const press = () => {
    props.onBook();
    if (!nothingChosen) return;
    if (showLater) return widening.go();
    setAsked((n) => n + 1);
    // Focusing scrolls the choice into view in the grown bar.
    (
      bar.current?.querySelector<HTMLElement>('.ex-cal-day:not(:disabled)') ??
      bar.current?.querySelector<HTMLElement>('.ex-row')
    )?.focus();
  };

  const today = state.due ? pounds(state.due.todayPence) : '…';
  const bookText = open
    ? state.blocker === 'day'
      ? showLater
        ? 'Later dates'
        : 'Pick a day'
      : state.blocker === 'early_start' &&
          (state.choice.kind === 'priority' ||
            state.choice.kind === 'priority_48h' ||
            state.choice.kind === 'today')
        ? 'Tick to confirm'
        : `Book · ${today}`
    : props.wayName
      ? `Book ${props.wayName}`
      : 'Book';
  return (
    <div className="ex-bar-layer">
      {open && <button type="button" className="ex-scrim" aria-label="Close" onClick={props.onClose} />}
      <div
        ref={bar}
        className="ex-bar"
        role="region"
        aria-label="Book and pay"
        data-open={open}
        data-theme={theme}
      >
        {!open && props.toast && (
          <div className="ex-toast" role="status">
            <span className="ex-toast-icon" aria-hidden="true">
              <Gift size={15} strokeWidth={2.4} />
            </span>
            <span>{props.toast}</span>
          </div>
        )}
        {!open && !props.toast && props.nudge && (
          <div className="ex-nudge" role="status">
            <Clock size={13} strokeWidth={2.4} aria-hidden="true" />
            {props.nudge}
          </div>
        )}
        {open && <Panel {...props} widening={widening} />}
        {nothingChosen && !showLater && asked > 0 && (
          // Keyed by the press, so a repeated one is seen and read out again.
          <p key={asked} className="ex-bar-alert" role="status">
            {state.calendar.length > 0
              ? 'Tap a day above to choose it.'
              : 'Tap one of the choices above to continue.'}
          </p>
        )}
        {props.problem && (
          <p className="ex-bar-alert" role="alert">
            {props.problem}
          </p>
        )}
        <div className="ex-bar-row">
          <div className="ex-bar-left">
            <div className="ex-bar-now">
              {today} <small>{state.paymentOption === 'pay_in_full' ? 'today' : 'deposit today'}</small>
            </div>
            <div className="ex-bar-day">
              <span className="ex-bar-dot" aria-hidden="true" />
              <span className="ex-bar-daytext">{props.dayText ?? choiceShort(state.choice)}</span>
              {!open && !props.dayText && !props.noDays && (
                <button type="button" className="ex-bar-change" aria-expanded="false" onClick={props.onOpen}>
                  Change
                </button>
              )}
            </div>
          </div>
          <div className="ex-bar-action">
            {props.noDays ? (
              // No day to book online: the next step is a message, never a panel with nothing to pick.
              props.noDays.href ? (
                <a className="ex-book" href={props.noDays.href} target="_blank" rel="noopener noreferrer">
                  Message us
                  <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
                </a>
              ) : (
                <button type="button" className="ex-book" disabled>
                  No dates online
                </button>
              )
            ) : (
              /* Book is always the page's own: the wallet's button is on the review sheet. */
              <button
                type="button"
                className="ex-book"
                disabled={props.busy || widening.pending}
                onClick={press}
              >
                {bookText}
                <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Panel({
  state,
  handymanName,
  offered,
  onToggleOption,
  onChoose,
  onPayOption,
  onClose,
  searched,
  datesEmpty = false,
  handyPrice = null,
  widening,
}: ExpressBarProps & { widening: Widening }) {
  const who = handymanName ?? 'Your handyman';
  const full = state.fullPrice;
  const deposit = state.depositPrice;
  return (
    <div className="ex-panel">
      <div className="ex-panel-head">
        <h2>When suits you?</h2>
        <button type="button" className="ex-done" onClick={onClose}>
          Done
        </button>
      </div>
      {searched && <SharedWindowNote window={searched} datesEmpty={datesEmpty} widening={widening} />}

      {state.availability &&
        noDayOnOffer(state.availability.tiers, state.availability.dates) &&
        !handyPrice?.today &&
        !(searched?.laterDates && widening.target) && <p className="ex-nodays">{NO_DAY_WORDS}</p>}

      <TodayChoice state={state} handyPrice={handyPrice} onChoose={onChoose} off={state.standard} />
      <PriorityChoice
        state={state}
        handyPrice={handyPrice}
        onChoose={onChoose}
        off={handyPrice ? state.standard : { kind: 'none' }}
      />
      <DayCalendar
        state={state}
        who={who}
        onChoose={onChoose}
        nearbyKey={(maxDates) => `${who} is nearby: cheaper, pick up to ${maxDates}`}
      />
      <DayParts state={state} onChoose={onChoose} />
      <LetUsPick state={state} handyPrice={handyPrice} onChoose={onChoose} off={{ kind: 'none' }} />

      {offered.length > 0 && (
        <div className="ex-group">
          <h3>Add to this visit · optional</h3>
          <ul className="ex-addons" aria-label="Add to this visit">
            {offered.map((offer) => {
              const on = state.adding.includes(offer.option);
              // The window is two hours inside a daytime part, so an evening has none to offer.
              const eveningChosen = offer.option === 'arrival_window' && eveningVisitChosen(state.choice);
              const price = state.optionPrices?.find((p) => p.option === offer.option)?.pricePence;
              return (
                <li key={offer.option}>
                  <span className="ex-addon-name">
                    {offer.label} <b>· {state.pricing ? '…' : optionPriceWords(offer, price)}</b>
                  </span>
                  <button
                    type="button"
                    className="ex-add"
                    aria-pressed={on}
                    aria-label={`${on ? 'Remove' : 'Add'} ${offer.label}`}
                    disabled={eveningChosen && !on}
                    onClick={() => onToggleOption(offer.option)}
                  >
                    {on ? 'Added' : eveningChosen ? 'Not for evenings' : '+ Add'}
                  </button>
                  {on && offer.option === 'arrival_window' && <ArrivalWindowPicker state={state} />}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="ex-group" role="radiogroup" aria-labelledby="ex-pay-title">
        <h2 id="ex-pay-title">How would you like to pay?</h2>
        <PayRows
          deposit={deposit}
          full={full}
          paymentOption={state.paymentOption}
          onPayOption={onPayOption}
        />
      </div>
    </div>
  );
}
