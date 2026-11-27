/**
 * "Every price for your job": a bottom sheet opened from the folded line under her price. Her own
 * price first, ticked while it is the one she has, then every handyman's on one line each. Tapping
 * one picks him and opens his days and his free extra, as on the page. Nothing here prices
 * anything: every figure is the API's.
 */
import { Check, X } from 'lucide-react';
import { useEffect } from 'react';
import { pounds } from '../format';
import '../express/express.css';
import type { PicksModel } from './model';
import type { PickSelection } from './usePicks';
import { BYLINE, defaultOf, OfferLine, YOUR_PRICE } from './YourPrice';
import './picks.css';

export const EVERY_PRICE_TITLE = 'Every price for your job';
export const EVERY_PRICE_SUB = 'Same vetted handymen, same guarantee. Pick any.';

export function EveryPriceSheet({
  picks,
  selection,
  pricePence,
  fresh,
  onClose,
}: {
  picks: PicksModel;
  selection: PickSelection;
  /** Her price for the jobs she keeps. */
  pricePence: number;
  fresh?: ReadonlySet<string>;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const base = defaultOf(picks, pricePence);
  const on = selection.offer === null;
  return (
    <div className="pk-sheet" onClick={onClose}>
      <div
        className="pk-sheet-body"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pk-sheet-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="pk-sheet-head">
          <div>
            <h2 id="pk-sheet-title">{EVERY_PRICE_TITLE}</h2>
            <p>{EVERY_PRICE_SUB}</p>
          </div>
          <button type="button" className="ex-icon-btn" aria-label="Close" onClick={onClose}>
            <X size={22} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </header>
        <ul className="pk-sheet-list" aria-label="Every price">
          <li>
            <div className="pk-card pk-line" data-compact={true} data-on={on}>
              <div className="pk-head">
                <span className="pk-face" aria-hidden="true">
                  H<span className="pk-tick">{on && <Check size={11} strokeWidth={3.5} />}</span>
                </span>
                <div className="pk-who">
                  <button
                    type="button"
                    className="pk-pick pk-row-pick"
                    aria-pressed={on}
                    aria-label={YOUR_PRICE}
                    onClick={() => selection.select(null)}
                  >
                    <span className="pk-name">{YOUR_PRICE}</span>
                  </button>
                  <p className="pk-vs">{BYLINE}</p>
                </div>
                <p className="pk-price">{pounds(pricePence)}</p>
              </div>
            </div>
          </li>
          {picks.offers.map((offer) => (
            <li key={offer.id}>
              <OfferLine
                offer={offer}
                base={base}
                selection={selection}
                isNew={fresh?.has(offer.id) ?? false}
              />
            </li>
          ))}
        </ul>
        <button type="button" className="pk-sheet-done" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}
