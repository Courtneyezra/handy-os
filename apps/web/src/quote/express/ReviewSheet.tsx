/**
 * Review and pay (the handoff's section 3.6): the card path. The visit, the jobs with their ticks,
 * the price read back row by row, deposit or all of it, and one button that takes the customer to
 * the provider's card page.
 *
 * It is also where "Card and more options" leads from a wallet. Nothing on it is worked out here:
 * the rows, the total and what is due today are the API's for the choice.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { ArrowDown, Check, ChevronRight, Gift, Lock, ShieldCheck, Tag, X } from 'lucide-react';
import { useEffect } from 'react';
import { PrivacyLink } from '../../privacy/PrivacyLink';
import { pounds } from '../format';
import { choiceLong, dateOf, weekdayOf, type Quote, type VisitChoice } from './choice';
import { PayRows } from './ExpressBar';
import type { ExpressChoice } from './useExpressChoice';

const signed = (pence: number) => (pence < 0 ? `−${pounds(-pence)}` : pounds(pence));

/** The date tile's two lines for a choice: a day, or what stands in for one. */
function tileOf(choice: VisitChoice): [string, string] {
  switch (choice.kind) {
    case 'nearby':
      return [weekdayOf(choice.days[0]!), dateOf(choice.days[0]!)];
    case 'day':
    case 'priority':
      return [weekdayOf(choice.day), dateOf(choice.day)];
    default:
      return ['Day', '✓'];
  }
}

export function ReviewSheet({
  view,
  quote,
  state,
  declined,
  giftLabel,
  heldUntil,
  busy,
  problem,
  onPay,
  onPayOption,
  onChange,
  onClose,
}: {
  view: QuotePageView;
  quote: Quote;
  state: ExpressChoice;
  declined: readonly string[];
  giftLabel: string | null;
  heldUntil: string | null;
  busy: boolean;
  problem: string | null;
  /** Pay by card: hold the date and go to the provider's page. */
  onPay: () => void;
  onPayOption: ExpressChoice['setPaymentOption'];
  /** Back to the days and options. */
  onChange: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const who = view.handymanName;
  const jobs = quote.lines.filter(
    (line) =>
      !declined.includes(line.key) && line.answer !== 'declined' && line.giftListPricePence === undefined,
  );
  const [tileTop, tileNum] = tileOf(state.choice);
  const { due } = state;
  const full = state.paymentOption === 'pay_in_full';
  return (
    <div className="ex-sheet">
      <div className="ex-sheet-body" role="dialog" aria-modal="true" aria-labelledby="ex-review-title">
        <header className="ex-sheet-head">
          <h1 id="ex-review-title">Review and pay</h1>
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
          <section className="ex-visit" aria-label="Your visit">
            <div className="ex-visit-top">
              <span className="ex-tile" aria-hidden="true">
                <small>{tileTop}</small>
                <b>{tileNum}</b>
              </span>
              <div className="ex-visit-words">
                <div className="ex-eyebrow">Your visit</div>
                <div className="ex-visit-when">{choiceLong(state.choice, who)}</div>
                {who && (
                  <div className="ex-visit-who">
                    with {who}
                    {view.trust?.rating ? ` · ${view.trust.rating}` : ''}
                  </div>
                )}
              </div>
              <button type="button" className="ex-pillbtn" onClick={onChange}>
                Change
              </button>
            </div>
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
          </section>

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

          <div className="ex-group" role="radiogroup" aria-labelledby="ex-review-pay">
            <h2 id="ex-review-pay">How would you like to pay?</h2>
            <PayRows
              deposit={state.depositPrice}
              full={state.fullPrice}
              paymentOption={state.paymentOption}
              onPayOption={onPayOption}
            />
          </div>

          <div className="ex-trust">
            <div>
              <Tag size={20} strokeWidth={2} aria-hidden="true" />
              Fixed price
            </div>
            <div>
              <ShieldCheck size={20} strokeWidth={2} aria-hidden="true" />
              12-month guarantee
            </div>
            <div>
              <Lock size={20} strokeWidth={2} aria-hidden="true" />
              Secure payment
            </div>
          </div>
          {problem && (
            <p className="ex-bar-alert" role="alert">
              {problem}
            </p>
          )}
          <p className="ex-note">
            You pay on {view.business.name}’s secure card page. We hold your date while you pay, and payment
            confirms it. <PrivacyLink />
          </p>
        </div>
        <footer className="ex-sheet-foot">
          <div className="ex-foot-sum">
            <small>{full ? 'Pay today' : 'Reserve today'}</small>
            <b>{due ? pounds(due.todayPence) : '…'}</b>
            <span>
              {due ? (full ? 'Nothing more to pay' : `+${pounds(due.balancePence)} on completion`) : ''}
            </span>
          </div>
          <button type="button" className="ex-book" disabled={!state.ready || busy} onClick={onPay}>
            {due ? `Pay ${pounds(due.todayPence)} by card` : 'Pay by card'}
            <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
          </button>
        </footer>
      </div>
    </div>
  );
}
