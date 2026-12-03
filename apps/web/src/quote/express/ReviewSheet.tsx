/**
 * Review and pay (the handoff's section 3.6, widened by the founder: a repair is not an impulse
 * buy, so every customer sees it). Book on the bar opens it; its ×, Escape, Change or a tap on the
 * page showing above it closes it. The visit, the jobs with their ticks, the price read back row by
 * row, deposit or all of it; the service address when the job still needs one; then the ways to
 * pay: the device's wallet first where it has one, the card beneath.
 *
 * Priority on the instant price takes the request to start inside the cancellation period here, and
 * neither way to pay goes ahead without it.
 *
 * While the address is needed, the foot's one button saves it, and no way to pay is offered: the
 * wallet never opens before the address is on record. Nothing on it is worked out here: the rows,
 * the total and what is due today are the API's for the choice, and the wallet charges just that.
 */
import { EARLY_START_REQUEST, type QuotePageView } from '@handy-os/contracts';
import { ArrowDown, Check, ChevronRight, Gift, Lock, ShieldCheck, Tag, X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { PrivacyLink } from '../../privacy/PrivacyLink';
import { visitLines } from '../eitherOr';
import { pounds } from '../format';
import { ADDRESS_FORM } from './AddressForm';
import { choiceLong, dateOf, weekdayOf, type Quote, type VisitChoice } from './choice';
import { PayRows } from './ExpressBar';
import type { ExpressChoice } from './useExpressChoice';

/** Off the sheet but still laid out: the provider's button mounts before the page can use it. */
const PARKED = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  opacity: 0,
  pointerEvents: 'none',
} as const;

const signed = (pence: number) => (pence < 0 ? `−${pounds(-pence)}` : pounds(pence));

/** The date tile's two lines for a choice: a day, or what stands in for one. */
function tileOf(choice: VisitChoice): [string, string] {
  switch (choice.kind) {
    case 'nearby':
      return [weekdayOf(choice.days[0]!), dateOf(choice.days[0]!)];
    case 'day':
    case 'priority':
      return [weekdayOf(choice.day), dateOf(choice.day)];
    case 'priority_48h':
      return ['Within', '48h'];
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
  address,
  addressBusy,
  wallet,
  walletUsable,
  leaving,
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
  /** The service address form, while the job still needs one; null once it is on record. */
  address: ReactNode;
  addressBusy: boolean;
  /** The device wallet's own button, when the page offers one. Kept mounted; shown once usable. */
  wallet: ReactNode;
  walletUsable: boolean;
  /** Closed and sliding away: still drawn, and no longer there to use. */
  leaving: boolean;
}) {
  useEffect(() => {
    if (leaving) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, leaving]);

  const who = view.handymanName;
  const jobs = visitLines(quote.lines, declined).filter(
    (line) => line.answer !== 'declined' && line.giftListPricePence === undefined,
  );
  const [tileTop, tileNum] = tileOf(state.choice);
  const { due } = state;
  const full = state.paymentOption === 'pay_in_full';
  const askEarlyStart = state.choice.kind === 'priority_48h';
  const walletReady = walletUsable && !address && !(askEarlyStart && !state.earlyStart);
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
                {who && <div className="ex-visit-who">with {who}</div>}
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

          {askEarlyStart && (
            <label className="ex-consent">
              <input
                type="checkbox"
                checked={state.earlyStart}
                onChange={(event) => state.setEarlyStart(event.target.checked)}
              />
              <span>{EARLY_START_REQUEST.wording}</span>
            </label>
          )}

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
          {address}
          {problem && (
            <p className="ex-bar-alert" role="alert">
              {problem}
            </p>
          )}
          <p className="ex-note">
            {walletUsable && !address
              ? 'You pay in your wallet or on our secure card page.'
              : `You pay on ${view.business.name}’s secure card page.`}{' '}
            We hold your date while you pay, and payment confirms it. <PrivacyLink />
          </p>
        </div>
        <footer className="ex-sheet-foot" data-wallet={walletReady ? 'true' : undefined}>
          <div className="ex-foot-sum">
            <small>{full ? 'Pay today' : 'Reserve today'}</small>
            <b>{due ? pounds(due.todayPence) : '…'}</b>
            <span>
              {due ? (full ? 'Nothing more to pay' : `+${pounds(due.balancePence)} on completion`) : ''}
            </span>
          </div>
          <div className="ex-foot-pay">
            {address ? (
              <button type="submit" form={ADDRESS_FORM} className="ex-book" disabled={addressBusy}>
                {addressBusy ? 'Saving…' : 'Save address'}
                <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
              </button>
            ) : (
              <>
                {/* The wallet stays mounted, out of sight, until the provider says it can pay. */}
                {wallet && <div style={walletReady ? undefined : PARKED}>{wallet}</div>}
                <button
                  type="button"
                  className={walletReady ? 'ex-card-btn' : 'ex-book'}
                  disabled={!state.ready || busy}
                  onClick={onPay}
                >
                  {due ? `Pay ${pounds(due.todayPence)} by card` : 'Pay by card'}
                  <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
