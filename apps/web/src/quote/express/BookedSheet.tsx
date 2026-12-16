/**
 * The booked screen (the handoff's section 3.7): the tick, what was paid, who is coming and when,
 * and what happens next.
 *
 * It says "booked" only for an accepted quote with booking days and a slot. A wallet that closes, or a customer back from the card
 * page, is a payment the provider still has to tell the API about: while the quote remains open
 * the screen says it is confirming, and it says so plainly if that takes longer than it should.
 * Nothing on it names a channel the customer may not have: the steps are what this link shows.
 */
import { CANCELLATION_PERIOD_WORDS, type QuotePageView } from '@handy-os/contracts';
import { Check, MessageCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { useClock } from '../../lib/clock';
import { bookingLabel, pounds, ukDayOf, whatsappLink } from '../format';
import { calendarLink, showsCancellationWords, skinOf } from '../Sections';
import '../tailwind.css';
import './express.css';
import type { WalletBillingAddress } from './wallet';

/** What the customer had chosen when they paid: shown until the API confirms the booking itself. */
export interface PaidFor {
  when: string;
  /** The address a wallet payment came with, to suggest on the address step. Kept in the page only. */
  billing?: WalletBillingAddress;
}

export function BookedSheet({
  view,
  paidFor,
  waitedTooLong,
  onClose,
  addressStep,
}: {
  view: QuotePageView;
  paidFor: PaidFor | null;
  /** The payment has not been confirmed within the time the page keeps asking. */
  waitedTooLong: boolean;
  onClose: () => void;
  addressStep?: ReactNode;
}) {
  const clock = useClock();
  const booking = view.state === 'accepted' ? view.booking : null;
  if (view.state === 'accepted' && !(booking?.slot && booking.days.length > 0)) return null;
  // A visit today is already inside the 24 hours a free move needs.
  const today = booking?.days[0] === ukDayOf(clock());
  const confirmingPayment = view.state === 'open' && !waitedTooLong && Boolean(paidFor || view.checkout);
  const first = view.customerFirstName;
  const skin = skinOf(view);
  const who = view.handymanName ?? view.business.name;
  const when = booking
    ? booking.slot && booking.days.length > 0
      ? bookingLabel(booking.days, booking.slot)
      : null
    : (paidFor?.when ?? (view.checkout ? bookingLabel([view.checkout.day], view.checkout.slot) : null));
  const calendar = booking ? calendarLink(view, booking) : null;
  const paid = booking
    ? booking.balancePence > 0
      ? `Paid ${pounds(booking.paidPence)} deposit · ${pounds(booking.balancePence)} after the job`
      : `Paid ${pounds(booking.paidPence)} in full`
    : null;
  const title = booking
    ? `You’re booked${first ? `, ${first}` : ''}`
    : confirmingPayment
      ? 'Confirming your payment'
      : 'No payment received yet';
  return (
    <div className="cq-tw">
      <div className="ex ex-booked" role="dialog" aria-modal="true" aria-labelledby="ex-booked-title">
        <div className="ex-booked-body">
          <div className="ex-booked-tick" data-waiting={booking ? undefined : 'true'} aria-hidden="true">
            <Check size={38} strokeWidth={3} />
          </div>
          <h2 id="ex-booked-title" role="status">
            {title}
          </h2>
          <p className="ex-booked-paid">
            {paid ??
              (waitedTooLong
                ? 'Your payment has not reached us yet. If you paid, please check back shortly.'
                : confirmingPayment
                  ? 'We are confirming your payment. Your booking will appear once confirmed.'
                  : 'No payment has reached us for this quote yet. If you paid, please check back shortly.')}
          </p>
          {booking && addressStep}
          {(booking || confirmingPayment) && (
            <div className="ex-booked-who">
              <span className="ex-avatar" aria-hidden="true">
                {skin?.photoUrl ? <img src={skin.photoUrl} alt="" /> : who.charAt(0).toUpperCase()}
              </span>
              <span className="ex-booked-words">
                <b>
                  {booking
                    ? view.handymanName
                      ? `${view.handymanName} is coming`
                      : 'Your visit'
                    : 'Your chosen visit'}
                </b>
                <span>{when ?? 'No date confirmed yet'}</span>
              </span>
            </div>
          )}
          {booking && (
            <ol className="ex-steps" aria-label="What happens next">
              <li>
                <span className="ex-step-mark" data-done="true" aria-hidden="true">
                  <Check size={15} strokeWidth={3.2} />
                </span>
                <span>
                  <b>Booking confirmed</b>
                  <span>Your date is held and your payment is in.</span>
                </span>
              </li>
              <li>
                <span className="ex-step-mark" aria-hidden="true" />
                <span>
                  <b>{when ? `Booked for ${when}` : 'We confirm your day'}</b>
                  {!today && <span>Move it free up to 24 hours before.</span>}
                </span>
              </li>
              <li>
                <span className="ex-step-mark" aria-hidden="true" />
                <span>
                  <b>Follow the visit on this link</b>
                  <span>It shows when {view.handymanName ?? 'your handyman'} is on the way.</span>
                </span>
              </li>
            </ol>
          )}
          {booking && showsCancellationWords(view.quote?.presentation.fears ?? 'neutral') && (
            <p className="ex-booked-cancel">{CANCELLATION_PERIOD_WORDS}</p>
          )}
          <div className="ex-booked-actions">
            {calendar && (
              <a className="ex-outline" href={calendar} download="handy-booking.ics">
                Add to calendar
              </a>
            )}
            <button type="button" className={calendar ? 'ex-quiet' : 'ex-outline'} onClick={onClose}>
              {booking ? 'See my booking' : 'Back to my quote'}
            </button>
            {view.business.whatsapp && (
              <a
                className="ex-ask"
                href={whatsappLink(view.business.whatsapp, 'Hi, I have a question about my quote')}
                target="_blank"
                rel="noopener noreferrer"
              >
                <MessageCircle size={16} strokeWidth={2.2} aria-hidden="true" />
                Message us on WhatsApp
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
