/**
 * The sticky bar (the handoff's sections 3.3 and 3.4): what is paid today, the day chosen, Change,
 * and the one Book button, for every customer: Book opens Review and pay, where the wallet is. Change grows the bar over the dimmed quote into every other choice: the
 * days, Priority, "let us pick", the add-ons and how to pay.
 *
 * The bar decides nothing. Each price on it is the API's for that choice, and it reports what was
 * tapped; the page holds the choice and starts the payment.
 */
import {
  EARLY_START_REQUEST,
  FLEXIBLE_DAY_NOTICE_HOURS,
  type DiarySlot,
  type QuotePageView,
  type QuotePicksView,
  type ServiceOption,
  type ServiceOptionOffer,
} from '@handy-os/contracts';
import { Check, ChevronRight, Clock, Gift, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { pounds, SLOT_LABELS } from '../format';
import type { QuoteClient } from '../api';
import { optionPriceWords } from '../ServiceOptions';
import { SharedWindowNote, useWidening, type Widening } from '../WindowNote';
import {
  choiceShort,
  dateOf,
  longDay,
  NO_DAY_WORDS,
  noDayOnOffer,
  shortDay,
  tapDay,
  tierNamed,
  type VisitChoice,
} from './choice';
import type { ExpressChoice } from './useExpressChoice';

const DOWS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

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
  /**
   * The instant price is on offer: its Priority is the API's own offer, within 48 hours with no day
   * to pick, so the tiers' Priority days are not shown. `priorityPence` is null where it offers none.
   * `flexible` is its Let us pick, shown only where the API offers it, and null where it does not.
   */
  handyPrice?: {
    priorityPence: number | null;
    flexible: NonNullable<QuotePicksView['instant']>['flexible'];
  } | null;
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
        ? 'Show later dates'
        : 'Pick a day'
      : state.blocker === 'early_start' &&
          (state.choice.kind === 'priority' || state.choice.kind === 'priority_48h')
        ? 'Tick to confirm'
        : `Book · ${today}`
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
  const { choice, tiers } = state;
  const who = handymanName ?? 'Your handyman';
  const priority = handyPrice ? null : tierNamed(tiers, 'priority');
  const relax = handyPrice ? null : tierNamed(tiers, 'relax');
  const flex = tierNamed(tiers, 'flex');
  const priorityDay = priority?.days[0];
  const exact = choice.kind === 'day' ? state.calendar.find((cell) => cell.day === choice.day) : null;
  const parts: DiarySlot[] =
    choice.kind === 'day'
      ? (exact?.standard?.slots ?? [])
      : choice.kind === 'priority'
        ? (priority?.days.find((d) => d.day === choice.day)?.slots ?? [])
        : [];
  const selected = (day: string) =>
    (choice.kind === 'nearby' && choice.days.includes(day)) || (choice.kind === 'day' && choice.day === day);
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
        !(searched?.laterDates && widening.target) && <p className="ex-nodays">{NO_DAY_WORDS}</p>}

      {handyPrice && handyPrice.priorityPence !== null && (
        <>
          <button
            type="button"
            className="ex-row"
            data-kind="priority"
            aria-pressed={choice.kind === 'priority_48h'}
            onClick={() =>
              onChoose(choice.kind === 'priority_48h' ? state.standard : { kind: 'priority_48h' })
            }
          >
            <Zap size={22} strokeWidth={2.2} aria-hidden="true" />
            <span className="ex-row-name">
              Priority <span>· within 48 hours</span>
            </span>
            <span className="ex-row-price">{pounds(handyPrice.priorityPence)}</span>
          </button>
          {choice.kind === 'priority_48h' && (
            <label className="ex-consent">
              <input
                type="checkbox"
                checked={state.earlyStart}
                onChange={(event) => state.setEarlyStart(event.target.checked)}
              />
              <span>{EARLY_START_REQUEST.wording}</span>
            </label>
          )}
        </>
      )}

      {priority && priorityDay && (
        <button
          type="button"
          className="ex-row"
          data-kind="priority"
          aria-pressed={choice.kind === 'priority'}
          onClick={() =>
            onChoose(
              choice.kind === 'priority'
                ? { kind: 'none' }
                : { kind: 'priority', day: priorityDay.day, slot: priorityDay.slots[0]! },
            )
          }
        >
          <Zap size={22} strokeWidth={2.2} aria-hidden="true" />
          <span className="ex-row-name">
            Priority <span>· within 48 hours</span>
          </span>
          <span className="ex-row-price">{pounds(priority.totalPence)}</span>
        </button>
      )}
      {choice.kind === 'priority' && priority && (
        <>
          {priority.days.length > 1 && (
            <div className="ex-parts" role="radiogroup" aria-label="Priority day">
              {priority.days.map((d) => (
                <button
                  key={d.day}
                  type="button"
                  role="radio"
                  className="ex-part"
                  aria-checked={choice.day === d.day}
                  onClick={() => onChoose({ kind: 'priority', day: d.day, slot: d.slots[0]! })}
                >
                  {longDay(d.day)}
                </button>
              ))}
            </div>
          )}
          <label className="ex-consent">
            <input
              type="checkbox"
              checked={state.earlyStart}
              onChange={(event) => state.setEarlyStart(event.target.checked)}
            />
            <span>{EARLY_START_REQUEST.wording}</span>
          </label>
        </>
      )}

      {state.calendar.length > 0 && (
        <div className="ex-cal">
          <div className="ex-cal-dows" aria-hidden="true">
            {DOWS.map((dow, i) => (
              <span key={i}>{dow}</span>
            ))}
          </div>
          <ul className="ex-cal-days" aria-label="Dates and prices">
            {state.calendar.map((cell) => {
              const on = selected(cell.day);
              const offeredDay = cell.nearby || cell.standard !== null;
              const price = cell.pricePence === null ? null : pounds(cell.pricePence);
              return (
                <li key={cell.day}>
                  <button
                    type="button"
                    className="ex-cal-day"
                    data-nearby={cell.nearby}
                    aria-pressed={on}
                    disabled={!offeredDay}
                    aria-label={`${longDay(cell.day)}${
                      !offeredDay
                        ? ', unavailable'
                        : `${cell.nearby ? `, ${who} is nearby` : ''}${price ? `, ${price}` : ''}`
                    }`}
                    onClick={() => onChoose(tapDay(choice, cell, flex?.maxDates ?? 1))}
                  >
                    <span className="ex-cal-num">{dateOf(cell.day)}</span>
                    <span className="ex-cal-price">{offeredDay ? (price ?? '') : '–'}</span>
                    <span className="ex-cal-tag">{cell.nearby ? 'Nearby' : ''}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {flex && flex.days.length > 0 && (
            <div className="ex-cal-key" aria-hidden="true">
              <i />
              {who} is nearby: cheaper, pick up to {flex.maxDates}
            </div>
          )}
        </div>
      )}

      {parts.length > 1 && (choice.kind === 'day' || choice.kind === 'priority') && (
        <div className="ex-parts" role="radiogroup" aria-label="Time of day">
          {parts.map((part) => (
            <button
              key={part}
              type="button"
              role="radio"
              className="ex-part"
              aria-checked={choice.slot === part}
              onClick={() => onChoose({ ...choice, slot: part })}
            >
              {SLOT_LABELS[part].name} · {SLOT_LABELS[part].hours}
            </button>
          ))}
        </div>
      )}

      {relax && (
        <button
          type="button"
          className="ex-row"
          aria-pressed={choice.kind === 'relax'}
          onClick={() => onChoose(choice.kind === 'relax' ? { kind: 'none' } : { kind: 'relax' })}
        >
          <span className="ex-box" aria-hidden="true">
            <Check size={14} strokeWidth={3.4} />
          </span>
          <span className="ex-row-name">
            Let us pick <span>· any day, {relax.windowDays} days</span>
          </span>
          <span className="ex-row-price">{pounds(relax.totalPence)}</span>
        </button>
      )}

      {handyPrice?.flexible && <LetUsPick offer={handyPrice.flexible} choice={choice} onChoose={onChoose} />}

      {offered.length > 0 && (
        <div className="ex-group">
          <h3>Add to this visit · optional</h3>
          <ul className="ex-addons" aria-label="Add to this visit">
            {offered.map((offer) => {
              const on = state.adding.includes(offer.option);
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
                    onClick={() => onToggleOption(offer.option)}
                  >
                    {on ? 'Added' : '+ Add'}
                  </button>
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

/** Handy's price booked with no day: any day up to the last one, less those she crosses out. */
function LetUsPick({
  offer,
  choice,
  onChoose,
}: {
  offer: NonNullable<NonNullable<QuotePicksView['instant']>['flexible']>;
  choice: VisitChoice;
  onChoose: (choice: VisitChoice) => void;
}) {
  const on = choice.kind === 'relax';
  const out = choice.kind === 'relax' ? (choice.notDays ?? []).filter((day) => offer.days.includes(day)) : [];
  return (
    <>
      <button
        type="button"
        className="ex-row"
        aria-pressed={on}
        onClick={() => onChoose(on ? { kind: 'none' } : { kind: 'relax' })}
      >
        <span className="ex-box" aria-hidden="true">
          <Check size={14} strokeWidth={3.4} />
        </span>
        <span className="ex-row-name">
          Let us pick{' '}
          <span>
            · any day up to <span className="ex-row-date">{longDay(offer.through)}</span>
          </span>
        </span>
        <span className="ex-row-price">{pounds(offer.totalPence)}</span>
      </button>
      <p className="ex-flex-note">
        Done by {longDay(offer.through)}. We tell you the day at least {FLEXIBLE_DAY_NOTICE_HOURS} hours
        before.
      </p>
      {on && (
        <div className="ex-flex-days">
          <h3>Cross out any days that do not suit</h3>
          <div className="ex-parts" role="group" aria-label="Days that do not suit">
            {offer.days.map((day) => {
              const crossed = out.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  className="ex-part ex-flex-day"
                  aria-pressed={crossed}
                  aria-label={`${longDay(day)}${crossed ? ', crossed out' : ''}`}
                  // One day has to be left to do the job on.
                  disabled={!crossed && out.length === offer.days.length - 1}
                  onClick={() =>
                    onChoose({
                      kind: 'relax',
                      notDays: crossed ? out.filter((d) => d !== day) : [...out, day],
                    })
                  }
                >
                  {shortDay(day)}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

/** Deposit or all of it: two rows, the same on the grown bar and the review sheet. */
export function PayRows({
  deposit,
  full,
  paymentOption,
  onPayOption,
}: {
  deposit: ExpressChoice['depositPrice'];
  full: ExpressChoice['fullPrice'];
  paymentOption: 'deposit_then_balance' | 'pay_in_full';
  onPayOption: (option: 'deposit_then_balance' | 'pay_in_full') => void;
}) {
  return (
    <>
      <button
        type="button"
        role="radio"
        className="ex-pay"
        aria-checked={paymentOption === 'deposit_then_balance'}
        onClick={() => onPayOption('deposit_then_balance')}
      >
        <span className="ex-pay-icon" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" />
          </svg>
        </span>
        <span className="ex-pay-words">
          <b>{deposit ? `${pounds(deposit.duePence)} today` : 'Deposit today'}</b>
          <span>{deposit ? `${pounds(deposit.balancePence)} after the job` : 'The rest after the job'}</span>
        </span>
        <span className="ex-ring" aria-hidden="true">
          <i />
        </span>
      </button>
      {full && (
        <button
          type="button"
          role="radio"
          className="ex-pay"
          aria-checked={paymentOption === 'pay_in_full'}
          onClick={() => onPayOption('pay_in_full')}
        >
          <span className="ex-pay-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="9" fill="currentColor" fillOpacity=".25" />
              <path d="m8.5 12 2.5 2.5 4.5-5" />
            </svg>
          </span>
          <span className="ex-pay-words">
            <b>{pounds(full.duePence)} in full</b>
            <span data-good="true">Save {pounds(full.discountPence)}</span>
          </span>
          <span className="ex-ring" aria-hidden="true">
            <i />
          </span>
        </button>
      )}
    </>
  );
}
