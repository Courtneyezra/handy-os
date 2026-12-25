/**
 * The pieces a visit is chosen and read back with, shared by the grown bar and the Review and pay
 * sheet (`ExpressBar.tsx`, `ReviewSheet.tsx`) and by the ready-to-pay sheet (`CheckoutSheet.tsx`).
 * None of them holds a choice or works out a price: each shows the API's and reports a tap.
 */
import {
  EARLY_START_REQUEST,
  FLEXIBLE_DAY_NOTICE_HOURS,
  type DiarySlot,
  type QuotePicksView,
} from '@handy-os/contracts';
import { ArrowDown, Check, Gift, Lock, ShieldCheck, Tag, Zap } from 'lucide-react';
import type { Ref } from 'react';
import { visitLines } from '../eitherOr';
import { firstSlot, pounds, SLOT_LABELS } from '../format';
import {
  dateOf,
  eveningOnly,
  priorityDaytimeDay,
  longDay,
  tapDay,
  tierNamed,
  type Quote,
  type VisitChoice,
} from './choice';
import type { ExpressChoice } from './useExpressChoice';

const DOWS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/**
 * Handy's price on offer: its Priority is the API's own offer, within 48 hours with no day to pick,
 * so the tiers' Priority days are not shown. `priorityPence` is null where it offers none.
 * `today` is the parts of today it sells at Priority's price, and `flexible` its Let us pick, each
 * shown only where the API offers it, and null where it does not.
 */
export interface HandyPrice {
  priorityPence: number | null;
  today: NonNullable<NonNullable<QuotePicksView['instant']>['today']> | null;
  flexible: NonNullable<QuotePicksView['instant']>['flexible'];
}

type Choosing = {
  state: ExpressChoice;
  handyPrice: HandyPrice | null;
  onChoose: (choice: VisitChoice) => void;
};

export function EarlyStartTick({
  state,
  onTick,
  inputRef,
}: {
  state: ExpressChoice;
  onTick?: (ticked: boolean) => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <label className="ex-consent">
      <input
        ref={inputRef}
        type="checkbox"
        checked={state.earlyStart}
        onChange={(event) => (onTick ?? state.setEarlyStart)(event.target.checked)}
      />
      <span>{EARLY_START_REQUEST.wording}</span>
    </label>
  );
}

/** The soonest Priority visit a tap may choose, or null where there is none or its days are all evenings. */
export function soonestPriority(state: ExpressChoice, handyPrice: HandyPrice | null): VisitChoice | null {
  if (handyPrice) return handyPrice.priorityPence === null ? null : { kind: 'priority_48h' };
  const firstDay = priorityDaytimeDay(state.tiers);
  return firstDay ? { kind: 'priority', day: firstDay.day, slot: firstSlot(firstDay.slots) } : null;
}

/**
 * The Priority row, Handy's or the tier's, with its day where the tier has several and the request
 * to start early once chosen. `askFirst` shows that request before Priority is chosen, where
 * Priority is the only visit there is: ticking it then chooses the soonest Priority visit.
 */
export function PriorityChoice({
  state,
  handyPrice,
  onChoose,
  off,
  askFirst = false,
  tickRef,
}: Choosing & {
  /** What a tap on the chosen row goes back to. */
  off: VisitChoice;
  askFirst?: boolean;
  tickRef?: Ref<HTMLInputElement>;
}) {
  const { choice, tiers } = state;
  const tier = handyPrice ? null : tierNamed(tiers, 'priority');
  const soonest = soonestPriority(state, handyPrice);
  // Every Priority date an evening: no tap on the row picks one, since an evening is its own choice
  // with its own fee, so each is offered by name beside the price.
  const eveningDays = !handyPrice && !soonest && tier ? tier.days : [];
  if (!soonest && !eveningDays.length) return null;
  const on = soonest ? choice.kind === soonest.kind : choice.kind === 'priority';
  const eveningWords = (day: string) =>
    `${longDay(day)} · Evening · 6pm to 9pm${state.eveningPriorityFeePence ? ` · +${pounds(state.eveningPriorityFeePence)}` : ''}`;
  return (
    <>
      <button
        type="button"
        className="ex-row"
        data-kind="priority"
        aria-pressed={on}
        aria-disabled={!soonest}
        onClick={() => {
          if (soonest) onChoose(on ? off : soonest);
          else if (on) onChoose(off);
        }}
      >
        <Zap size={22} strokeWidth={2.2} aria-hidden="true" />
        <span className="ex-row-name">
          Priority <span>· within 48 hours</span>
        </span>
        <span className="ex-row-price">
          {pounds(handyPrice ? handyPrice.priorityPence! : tier!.totalPence)}
        </span>
      </button>
      {eveningDays.length > 0 && (
        <div className="ex-parts" role="radiogroup" aria-label="Priority evening">
          {eveningDays.map((d) => (
            <button
              key={d.day}
              type="button"
              role="radio"
              data-evening-choice=""
              className="ex-part"
              aria-checked={choice.kind === 'priority' && choice.day === d.day}
              onClick={() => onChoose({ kind: 'priority', day: d.day, slot: 'evening' })}
            >
              {eveningWords(d.day)}
            </button>
          ))}
        </div>
      )}
      {choice.kind === 'priority' && tier && tier.days.length > 1 && !eveningDays.length && (
        <div className="ex-parts" role="radiogroup" aria-label="Priority day">
          {tier.days.map((d) => (
            <button
              key={d.day}
              type="button"
              role="radio"
              className="ex-part"
              aria-checked={choice.day === d.day}
              onClick={() => onChoose({ kind: 'priority', day: d.day, slot: firstSlot(d.slots) })}
            >
              {longDay(d.day)}
              {d.slots.every((slot) => slot === 'evening') &&
                ` · Evening · 6pm to 9pm${state.eveningPriorityFeePence ? ` · +${pounds(state.eveningPriorityFeePence)}` : ''}`}
            </button>
          ))}
        </div>
      )}
      {(on || (askFirst && soonest)) && (
        <EarlyStartTick
          state={state}
          {...(tickRef ? { inputRef: tickRef } : {})}
          {...(on
            ? {}
            : {
                onTick: (ticked: boolean) => {
                  // Choosing first: it is a Priority choice that keeps the tick.
                  if (soonest) onChoose(soonest);
                  state.setEarlyStart(ticked);
                },
              })}
        />
      )}
    </>
  );
}

/**
 * Today on Handy's price, at Priority's price: the part of today chosen, the other part where both
 * are still to be had, and Priority's request to start early, which booking it needs.
 */
export function TodayChoice({
  state,
  handyPrice,
  onChoose,
  off,
  tickRef,
}: Choosing & {
  /** What a tap on the chosen row goes back to. */
  off: VisitChoice;
  tickRef?: Ref<HTMLInputElement>;
}) {
  const offer = handyPrice?.today;
  if (!offer) return null;
  const { choice } = state;
  const on = choice.kind === 'today';
  const only = offer.slots.length === 1 ? offer.slots[0]! : null;
  return (
    <>
      <button
        type="button"
        className="ex-row"
        data-kind="priority"
        aria-pressed={on}
        onClick={() => onChoose(on ? off : { kind: 'today', day: offer.day, slot: offer.slots[0]! })}
      >
        <Zap size={22} strokeWidth={2.2} aria-hidden="true" />
        <span className="ex-row-name">
          Today{' '}
          <span>
            ·{' '}
            {only
              ? `${SLOT_LABELS[only].name.toLowerCase()}, ${SLOT_LABELS[only].hours}`
              : 'morning or afternoon'}
          </span>
        </span>
        <span className="ex-row-price">{pounds(offer.totalPence)}</span>
      </button>
      {on && offer.slots.length > 1 && (
        <div className="ex-parts" role="radiogroup" aria-label="Time today">
          {offer.slots.map((part) => (
            <button
              key={part}
              type="button"
              role="radio"
              className="ex-part"
              aria-checked={choice.slot === part}
              onClick={() => onChoose({ kind: 'today', day: offer.day, slot: part })}
            >
              {SLOT_LABELS[part].name} · {SLOT_LABELS[part].hours}
            </button>
          ))}
        </div>
      )}
      {on && <EarlyStartTick state={state} {...(tickRef ? { inputRef: tickRef } : {})} />}
    </>
  );
}

/** The two weeks of days, each with its price, and the ones the handyman is nearby marked. */
export function DayCalendar({
  state,
  who,
  onChoose,
  nearbyKey,
}: {
  state: ExpressChoice;
  who: string;
  onChoose: (choice: VisitChoice) => void;
  /** The line under the calendar that says what the marked days are, given how many may be picked. */
  nearbyKey: (maxDates: number) => string;
}) {
  const { choice } = state;
  const flex = tierNamed(state.tiers, 'flex');
  const selected = (day: string) =>
    (choice.kind === 'nearby' && choice.days.includes(day)) || (choice.kind === 'day' && choice.day === day);
  if (state.calendar.length === 0) return null;
  return (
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
                    : `${cell.nearby ? `, ${who} is nearby` : eveningOnly(cell) ? ', evening only' : ''}${price ? `, ${price}` : ''}`
                }`}
                onClick={() => onChoose(tapDay(choice, cell, flex?.maxDates ?? 1))}
              >
                <span className="ex-cal-num">{dateOf(cell.day)}</span>
                <span className="ex-cal-price">{offeredDay ? (price ?? '') : '–'}</span>
                <span className="ex-cal-tag">
                  {cell.nearby ? 'Nearby' : eveningOnly(cell) ? 'Evening' : ''}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {flex && flex.days.length > 0 && (
        <div className="ex-cal-key" aria-hidden="true">
          <i />
          {nearbyKey(flex.maxDates ?? 1)}
        </div>
      )}
    </div>
  );
}

/** Morning or afternoon, where the day chosen has both. */
export function DayParts({
  state,
  onChoose,
}: {
  state: ExpressChoice;
  onChoose: (choice: VisitChoice) => void;
}) {
  const { choice } = state;
  if (choice.kind !== 'day' && choice.kind !== 'priority') return null;
  const parts: DiarySlot[] =
    choice.kind === 'day'
      ? (state.calendar.find((cell) => cell.day === choice.day)?.standard?.slots ?? [])
      : (tierNamed(state.tiers, 'priority')?.days.find((d) => d.day === choice.day)?.slots ?? []);
  const eveningFee = choice.kind === 'priority' ? state.eveningPriorityFeePence : state.eveningFeePence;
  if (parts.length === 1 && parts[0] === 'evening')
    return (
      <p className="ex-window-note" role="status">
        Evening · {SLOT_LABELS.evening.hours}
        {eveningFee ? ` · +${pounds(eveningFee)}` : ''}
      </p>
    );
  if (parts.length <= 1) return null;
  return (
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
          {part === 'evening' && eveningFee ? ` · +${pounds(eveningFee)}` : ''}
        </button>
      ))}
    </div>
  );
}

/** Let us pick: the tier's row, or Handy's with the days that do not suit. */
export function LetUsPick({ state, handyPrice, onChoose, off }: Choosing & { off: VisitChoice }) {
  const { choice } = state;
  const relax = handyPrice ? null : tierNamed(state.tiers, 'relax');
  return (
    <>
      {relax && (
        <button
          type="button"
          className="ex-row"
          aria-pressed={choice.kind === 'relax'}
          onClick={() => onChoose(choice.kind === 'relax' ? off : { kind: 'relax' })}
        >
          <span className="ex-box" aria-hidden="true">
            <Check size={14} strokeWidth={3.4} />
          </span>
          <span className="ex-row-name">
            Let us pick{' '}
            <span>
              · any day, {relax.windowDays} days{state.eveningFeePence !== null ? ', daytime' : ''}
            </span>
          </span>
          <span className="ex-row-price">{pounds(relax.totalPence)}</span>
        </button>
      )}
      {handyPrice?.flexible && (
        <AnyDayUpTo
          offer={handyPrice.flexible}
          choice={choice}
          off={off}
          onChoose={onChoose}
          daytime={state.eveningFeePence !== null}
        />
      )}
    </>
  );
}

/** Handy's price booked with no day: any weekday up to the last one, with no days crossed out. */
function AnyDayUpTo({
  offer,
  choice,
  off,
  onChoose,
  daytime,
}: {
  offer: NonNullable<NonNullable<QuotePicksView['instant']>['flexible']>;
  choice: VisitChoice;
  off: VisitChoice;
  onChoose: (choice: VisitChoice) => void;
  /** The quote offers evenings, so Let us pick says it is daytime. */
  daytime: boolean;
}) {
  const on = choice.kind === 'relax';
  return (
    <>
      <button
        type="button"
        className="ex-row"
        aria-pressed={on}
        onClick={() => onChoose(on ? off : { kind: 'relax' })}
      >
        <span className="ex-box" aria-hidden="true">
          <Check size={14} strokeWidth={3.4} />
        </span>
        <span className="ex-row-name">
          Let us pick{' '}
          <span>
            · any day up to <span className="ex-row-date">{longDay(offer.through)}</span>
            {daytime ? ', daytime' : ''}
          </span>
        </span>
        <span className="ex-row-price">{pounds(offer.totalPence)}</span>
      </button>
      <FlexibleDetail offer={offer} />
    </>
  );
}

/** What Let us pick on Handy's price tells the customer, with no days to cross out. */
export function FlexibleDetail({
  offer,
}: {
  offer: NonNullable<NonNullable<QuotePicksView['instant']>['flexible']>;
}) {
  return (
    <p className="ex-flex-note">
      Done by {longDay(offer.through)}. Any weekday in that time, and we tell you the day at least{' '}
      {FLEXIBLE_DAY_NOTICE_HOURS} hours before.
    </p>
  );
}

/** Deposit or all of it: two rows, the same wherever it is chosen. */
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

const signed = (pence: number) => (pence < 0 ? `−${pounds(-pence)}` : pounds(pence));

/** The jobs on the visit, the gift among them. */
export function VisitJobs({
  quote,
  declined,
  giftLabel,
}: {
  quote: Quote;
  declined: readonly string[];
  giftLabel: string | null;
}) {
  const jobs = jobsOnVisit(quote, declined);
  return (
    <ul className="ex-visit-jobs" aria-label="Jobs on this visit">
      {jobs.map((line) => (
        <li key={line.key}>
          <span className="ex-tickbox" aria-hidden="true">
            <Check size={13} strokeWidth={3.4} />
          </span>
          {line.description}
        </li>
      ))}
      {giftLabel && (
        <li>
          <span className="ex-tickbox" data-gift="true" aria-hidden="true">
            <Gift size={13} strokeWidth={2.4} />
          </span>
          <span>{giftLabel}</span>
          <span className="ex-gifttag">Free gift</span>
        </li>
      )}
    </ul>
  );
}

export const jobsOnVisit = (quote: Quote, declined: readonly string[]) =>
  visitLines(quote.lines, declined).filter(
    (line) => line.answer !== 'declined' && line.giftListPricePence === undefined,
  );

/** The price read back row by row, as the API answered it for the choice. */
export function PriceReceipt({ state, heldUntil }: { state: ExpressChoice; heldUntil: string | null }) {
  const { due } = state;
  return (
    <section className="ex-receipt" aria-label="Your price">
      {state.rows.map((row) => (
        <div key={row.label} className="ex-receipt-row" data-good={row.good ? 'true' : undefined}>
          <span>{row.label}</span>
          <span>{row.free ? 'Free' : signed(row.pence)}</span>
        </div>
      ))}
      <hr aria-hidden="true" />
      <div className="ex-receipt-total">
        <span>Total</span>
        <b>{due ? pounds(due.totalPence) : '…'}</b>
      </div>
      {state.savingPence > 0 && (
        <span className="ex-saving">
          <ArrowDown size={14} strokeWidth={2.6} aria-hidden="true" />
          You’re saving {pounds(state.savingPence)} on this visit
        </span>
      )}
      <details className="ex-why">
        <summary>Why this price?</summary>
        <p>
          Prices reflect how busy we are and how flexible your dates are.
          {heldUntil ? ` Your price is fixed until ${heldUntil}.` : ''}
        </p>
      </details>
    </section>
  );
}

export function TrustRow() {
  return (
    <div className="ex-trust">
      <div>
        <Tag size={20} strokeWidth={2} aria-hidden="true" />
        Fixed price
      </div>
      <div>
        <ShieldCheck size={20} strokeWidth={2} aria-hidden="true" />
        Handy Guarantee
      </div>
      <div>
        <Lock size={20} strokeWidth={2} aria-hidden="true" />
        Secure payment
      </div>
    </div>
  );
}
