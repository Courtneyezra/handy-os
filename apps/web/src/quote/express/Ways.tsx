/**
 * The price card's three ways to book (Let us pick, Pick a day, Priority) and the extras offered
 * before Book. None of it holds a choice or works out a price: each
 * amount is the API's and each tap is reported to the page.
 */
import {
  ARRIVAL_WINDOW_HOURS,
  arrivalWindowStartsIn,
  type QuoteSheetSettings,
  type ServiceOption,
  type ServiceOptionOffer,
} from '@handy-os/contracts';
import { Check } from 'lucide-react';
import { pounds } from '../format';
import { optionPriceWords } from '../ServiceOptions';
import { eveningVisitChosen, WAY_NAMES, wayNote, wayOfChoice, type VisitChoice, type Way } from './choice';
import type { ExpressChoice } from './useExpressChoice';

export function WaysToBook({
  ways,
  choice,
  notes,
  recommended,
  onPick,
}: {
  ways: readonly Way[];
  /** The way tagged Recommended (`recommendedWayId`). */
  recommended: Way['id'];
  choice: VisitChoice;
  /** The words under each way, from what the API offered for it. */
  notes: Record<Way['id'], string>;
  onPick: (way: Way) => void;
}) {
  const chosen = wayOfChoice(choice);
  return (
    <div className="ex-ways" role="radiogroup" aria-label="How would you like to book?">
      {ways.map((way) => (
        <button
          key={way.id}
          type="button"
          role="radio"
          className="ex-way"
          data-way={way.id}
          data-full={way.fullUntil ? '' : undefined}
          disabled={way.fullUntil !== undefined}
          data-recommended={way.id === recommended || undefined}
          aria-checked={chosen === way.id}
          onClick={() => onPick(way)}
        >
          {way.id === recommended && <span className="ex-way-tag">Recommended</span>}
          <span className="ex-way-mark" aria-hidden="true">
            {chosen === way.id && <Check size={14} strokeWidth={3} />}
          </span>
          <span className="ex-way-name">{WAY_NAMES[way.id]}</span>
          {way.fullUntil ? null : way.pricePence === null ? (
            <span className="ex-way-price ex-shimmer" role="status" aria-label="Updating the price" />
          ) : (
            <span className="ex-way-price">{pounds(way.pricePence)}</span>
          )}
          {way.savePence > 0 && chosen !== way.id && (
            <span className="ex-way-save">Save {pounds(way.savePence)}</span>
          )}
          <span className="ex-way-note">
            {way.fullUntil ? wayNote(way.id, null, way.fullUntil) : notes[way.id]}
            {way.eveningOnlyPence ? ` · evening only, +${pounds(way.eveningOnlyPence)}` : ''}
          </span>
        </button>
      ))}
    </div>
  );
}

/** The extras on offer as the business's setting says, in the page's order. */
export function extrasOnCard(
  offered: readonly ServiceOptionOffer[],
  adding: readonly ServiceOption[],
  setting: QuoteSheetSettings['extrasOffered'] | undefined,
): ServiceOptionOffer[] {
  if (setting === 'after_only') return [];
  if (setting === 'all_before') return [...offered];
  // One suggested extra, and any the customer has already added.
  return offered.filter((offer, i) => i < 1 || adding.includes(offer.option));
}

const hourWords = (hour: number) => `${hour % 12 || 12}${hour < 12 ? 'am' : 'pm'}`;
/** "10am to 12pm": a window as a customer reads it. */
export const windowLabel = (start: string) =>
  `${hourWords(Number(start.slice(0, 2)))} to ${hourWords(Number(start.slice(0, 2)) + ARRIVAL_WINDOW_HOURS)}`;

/**
 * The two hours the customer wants him to arrive in, once they add the arrival window. Offered inside
 * the part of the day they picked, so it needs Pick a day; with another way there is no such part.
 */
export function ArrivalWindowPicker({ state }: { state: ExpressChoice }) {
  const { choice } = state;
  if (eveningVisitChosen(choice))
    return (
      <p className="ex-window-note" role="status">
        The two-hour window is for a morning, afternoon or all day. Remove it to keep the evening, or pick a
        daytime part.
      </p>
    );
  if (choice.kind !== 'day')
    return (
      <p className="ex-window-note" role="status">
        Choose Pick a day with a morning, afternoon or all day, then pick your two hours.
      </p>
    );
  return (
    <fieldset className="ex-window">
      <legend>Pick your two hours</legend>
      {arrivalWindowStartsIn(choice.slot).map((start) => (
        <label key={start}>
          <input
            type="radio"
            name="arrival-window"
            checked={state.arrivalWindow === start}
            onChange={() => state.setArrivalWindow(start)}
          />
          {windowLabel(start)}
        </label>
      ))}
    </fieldset>
  );
}

/** The extras on offer, each with its price and a button to add it: the card's list and the sheet's. */
export function ExtrasList({
  extras,
  state,
  onToggle,
  label,
}: {
  extras: readonly ServiceOptionOffer[];
  state: ExpressChoice;
  onToggle: (option: ServiceOption) => void;
  label?: string;
}) {
  return (
    <ul className="ex-extras" {...(label ? { 'aria-label': label } : {})}>
      {extras.map((offer) => {
        const on = state.adding.includes(offer.option);
        // The window is two hours inside a daytime part, so an evening has none to offer.
        const eveningChosen = offer.option === 'arrival_window' && eveningVisitChosen(state.choice);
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
              disabled={eveningChosen && !on}
              onClick={() => onToggle(offer.option)}
            >
              {on ? (
                <>
                  <Check size={14} strokeWidth={3} aria-hidden="true" /> Added
                </>
              ) : eveningChosen ? (
                'Not for evenings'
              ) : (
                '+ Add'
              )}
            </button>
            {on && offer.option === 'arrival_window' && <ArrivalWindowPicker state={state} />}
          </li>
        );
      })}
    </ul>
  );
}

export function ExtrasBeforeBook({
  extras,
  state,
  onToggle,
}: {
  extras: readonly ServiceOptionOffer[];
  state: ExpressChoice;
  onToggle: (option: ServiceOption) => void;
}) {
  if (extras.length === 0) return null;
  return (
    <div className="ex-extras-card">
      <h3>Optional extras</h3>
      <ExtrasList extras={extras} state={state} onToggle={onToggle} label="Add to this visit" />
    </div>
  );
}
