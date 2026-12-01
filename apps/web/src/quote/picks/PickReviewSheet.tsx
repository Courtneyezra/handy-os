/**
 * Booking a named handyman: his own sheet, with his face at the top, the day she chose, what she
 * pays today and in all, and his free extra, before she goes to pay. Nothing here prices anything:
 * every figure is his offer's, as the API gave it.
 *
 * While the job still needs its full service address, the sheet asks for it with the form Handy's
 * own Review and pay uses, and its one button saves it: there is no way to pay until it is on record.
 */
import { ChevronRight, X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { pounds } from '../format';
import { ADDRESS_FORM } from '../express/AddressForm';
import { longDay } from '../express/choice';
import '../express/express.css';
import './picks.css';
import type { PickOffer } from './model';
import { ProfileHead } from './ProfileHead';

export function PickReviewSheet({
  offer,
  day,
  jobs,
  busy,
  problem,
  address = null,
  addressBusy = false,
  onPay,
  onClose,
}: {
  offer: PickOffer;
  day: string;
  /** The jobs she is keeping, by name. */
  jobs: readonly string[];
  busy: boolean;
  problem: string | null;
  /** The service address form, while the job still needs one; null once it is on record. */
  address?: ReactNode;
  addressBusy?: boolean;
  onPay: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const rating = offer.newToHandy
    ? 'New to Handy · ID and insurance checked'
    : `★ ${offer.rating?.toFixed(1)}`;
  return (
    <div className="ex-sheet">
      <div className="ex-sheet-body" role="dialog" aria-modal="true" aria-labelledby="pk-review-title">
        <header className="ex-sheet-head">
          <h1 id="pk-review-title">Review and pay</h1>
          <button
            type="button"
            className="ex-icon-btn"
            aria-label="Close and go back to your quote"
            onClick={onClose}
          >
            <X size={22} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </header>
        <div className="ex-sheet-main">
          <ProfileHead
            picture={offer.photoUrl}
            initial={offer.firstName.charAt(0).toUpperCase()}
            title={offer.firstName}
            sub={rating}
          />
          <section className="pk-review-rows" aria-label="Your booking">
            <p>
              <span>Your day</span>
              <b>{longDay(day)}</b>
            </p>
            <p>
              <span>Jobs</span>
              <b>{jobs.join(', ')}</b>
            </p>
            <p>
              <span>Free extra</span>
              <b>{offer.freeExtra}</b>
            </p>
            <p>
              <span>Total</span>
              <b>{pounds(offer.pricePence)}</b>
            </p>
          </section>
          {address}
          {problem && (
            <p className="ex-bar-alert" role="alert">
              {problem}
            </p>
          )}
          {address ? (
            <button
              type="submit"
              form={ADDRESS_FORM}
              className="ex-book pk-review-pay"
              disabled={addressBusy}
            >
              {addressBusy ? 'Saving…' : 'Save address'}
              <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className="ex-book pk-review-pay" disabled={busy} onClick={onPay}>
              Pay {pounds(offer.depositPence)} deposit · book {offer.firstName}
              <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
            </button>
          )}
          <p className="pk-review-note">The rest is paid when the job is done.</p>
        </div>
      </div>
    </div>
  );
}
