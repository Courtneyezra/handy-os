/**
 * The sticky bar while a named handyman is selected: what is paid today, his day, and "Book Sam".
 * The same bar as the Express page's, with nothing to change in it: his diary is above.
 */
import { ChevronRight } from 'lucide-react';
import { pounds } from '../format';
import { shortDay } from '../express/choice';
import '../express/express.css';
import type { PickOffer } from './model';

export function PicksBar({
  offer,
  day,
  theme,
  busy,
  problem,
  onBook,
}: {
  offer: PickOffer;
  day: string;
  theme: 'dark' | 'light';
  busy: boolean;
  problem: string | null;
  onBook: () => void;
}) {
  return (
    <div className="ex-bar-layer">
      <div className="ex-bar" role="region" aria-label="Book and pay" data-open={false} data-theme={theme}>
        {problem && (
          <p className="ex-bar-alert" role="alert">
            {problem}
          </p>
        )}
        <div className="ex-bar-row">
          <div className="ex-bar-left">
            <div className="ex-bar-now">
              {pounds(offer.depositPence)} <small>deposit today</small>
            </div>
            <div className="ex-bar-day">
              <span className="ex-bar-dot" aria-hidden="true" />
              <span className="ex-bar-daytext">
                {shortDay(day)} with {offer.firstName}
              </span>
            </div>
          </div>
          <div className="ex-bar-action">
            <button type="button" className="ex-book" disabled={busy} onClick={onBook}>
              Book {offer.firstName}
              <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
