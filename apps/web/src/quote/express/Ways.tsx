/**
 * The price card's three ways to book (Let us pick, Pick a day, Priority), the extras offered
 * before Book, and the steps that follow it. None of it holds a choice or works out a price: each
 * amount is the API's and each tap is reported to the page.
 */
import type { QuoteSheetSettings, ServiceOption, ServiceOptionOffer } from '@handy-os/contracts';
import { Check, Zap } from 'lucide-react';
import { pounds } from '../format';
import { optionPriceWords } from '../ServiceOptions';
import { WAY_NAMES, wayOfChoice, type VisitChoice, type Way } from './choice';
import type { ExpressChoice } from './useExpressChoice';

/** The way the page itself recommends: the middle one, chosen on arrival. */
const RECOMMENDED = 'day';

export function WaysToBook({
  ways,
  choice,
  notes,
  onPick,
}: {
  ways: readonly Way[];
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
          data-recommended={way.id === RECOMMENDED || undefined}
          aria-checked={chosen === way.id}
          onClick={() => onPick(way)}
        >
          {way.id === RECOMMENDED && <span className="ex-way-tag">Recommended</span>}
          <span className="ex-way-name">
            {way.id === 'priority' && <Zap size={13} strokeWidth={2.8} aria-hidden="true" />}
            {WAY_NAMES[way.id]}
          </span>
          <span className="ex-way-price">{way.pricePence === null ? '…' : pounds(way.pricePence)}</span>
          {way.savePence > 0 && chosen !== way.id && (
            <span className="ex-way-save">Save {pounds(way.savePence)}</span>
          )}
          <span className="ex-way-note">{notes[way.id]}</span>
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
              onClick={() => onToggle(offer.option)}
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
      <h3>While we’re there · optional</h3>
      <ExtrasList extras={extras} state={state} onToggle={onToggle} label="Add to this visit" />
    </div>
  );
}

export function AfterBooking({ steps }: { steps: readonly string[] }) {
  return (
    <div className="ex-after">
      <h3>What happens after you book</h3>
      <ol aria-label="What happens after you book">
        {steps.map((step, i) => (
          <li key={step}>
            <b>{i + 1}</b>
            <span>{step}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
