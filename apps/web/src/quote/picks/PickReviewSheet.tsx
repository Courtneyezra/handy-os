/**
 * Booking a named handyman: his own sheet, with his face at the top, the day she chose, what she
 * pays today and in all, and his free extra; then deposit or all of it, and she pays here, in her
 * wallet or by card, without leaving the page. Nothing here prices anything: every figure is his
 * offer's, as the API gave it, and paying in full is offered only where the API priced it.
 */
import type { PaymentOption } from '@handy-os/contracts';
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PrivacyLink } from '../../privacy/PrivacyLink';
import type { QuoteClient, QuoteFailure } from '../api';
import { pounds } from '../format';
import { longDay } from '../express/choice';
import { PayRows } from '../express/ExpressBar';
import { beginAfresh, PayPanel } from '../express/PayPanel';
import type { WalletLineItem, WalletLoader } from '../express/wallet';
import '../express/express.css';
import './picks.css';
import type { PickOffer } from './model';
import { ProfileHead } from './ProfileHead';

/** What she pays today on his offer, by the way she pays, and the wallet sheet's rows for it. */
export function pickDue(offer: PickOffer, option: PaymentOption) {
  const full = option === 'pay_in_full' && offer.payInFullPence !== undefined;
  const todayPence = full ? offer.payInFullPence! : offer.depositPence;
  const lineItems: WalletLineItem[] = [{ name: `${offer.firstName}’s price`, amount: offer.pricePence }];
  if (full && offer.pricePence > todayPence)
    lineItems.push({ name: 'Pay in full saving', amount: todayPence - offer.pricePence });
  if (!full) lineItems.push({ name: 'Due after the job', amount: todayPence - offer.pricePence });
  return { todayPence, lineItems, full };
}

export function PickReviewSheet({
  offer,
  day,
  jobs,
  client,
  loadWallet,
  publishableKey,
  theme,
  begin,
  refusal,
  onPaid,
  onUnknown,
  onClose,
}: {
  offer: PickOffer;
  day: string;
  /** The jobs she is keeping, by name. */
  jobs: readonly string[];
  client: QuoteClient;
  loadWallet: WalletLoader | undefined;
  /** The provider's public key, from the page; null when no payment can be taken. */
  publishableKey: string | null;
  theme: 'dark' | 'light';
  /** Hold him on the day and start the one payment, deposit or all of it. */
  begin: (option: PaymentOption) => ReturnType<QuoteClient['checkout']>;
  refusal: (error: QuoteFailure) => string;
  /** The provider took it: wait for the booking. */
  onPaid: (option: PaymentOption) => void;
  onUnknown: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const [option, setOption] = useState<PaymentOption>('deposit_then_balance');
  const due = pickDue(offer, option);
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
          <div className="ex-group" role="radiogroup" aria-labelledby="pk-review-how">
            <h2 id="pk-review-how">How would you like to pay?</h2>
            <PayRows
              deposit={{
                duePence: offer.depositPence,
                balancePence: offer.pricePence - offer.depositPence,
                totalPence: offer.pricePence,
              }}
              full={
                offer.payInFullPence !== undefined
                  ? {
                      duePence: offer.payInFullPence,
                      discountPence: Math.max(0, offer.pricePence - offer.payInFullPence),
                    }
                  : null
              }
              paymentOption={option}
              onPayOption={setOption}
            />
          </div>
          <PayPanel
            load={loadWallet}
            publishableKey={publishableKey}
            amountPence={due.todayPence}
            lineItems={due.lineItems}
            theme={theme}
            payLabel={
              due.full
                ? `Pay ${pounds(due.todayPence)} · book ${offer.firstName}`
                : `Pay ${pounds(due.todayPence)} deposit · book ${offer.firstName}`
            }
            begin={() => beginAfresh(client, () => begin(option))}
            refusal={refusal}
            onPaid={() => onPaid(option)}
            onUnknown={onUnknown}
          />
          <p className="pk-review-note">
            {due.full ? 'Nothing more to pay.' : 'The rest is paid when the job is done.'} We hold his day
            while you pay, and payment confirms it. <PrivacyLink />
          </p>
        </div>
      </div>
    </div>
  );
}
