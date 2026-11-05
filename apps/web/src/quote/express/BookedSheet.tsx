/**
 * The booked screen (the handoff's section 3.7): the tick, what was paid, who is coming and when,
 * and what happens next.
 *
 * It says "booked" only when the API does. A wallet that closes, or a customer back from the card
 * page, is a payment the provider still has to tell the API about: until the page reads `accepted`
 * the screen says it is confirming, and it says so plainly if that takes longer than it should.
 * Nothing on it names a channel the customer may not have: the steps are what this link shows.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Check, MessageCircle } from 'lucide-react';
import { bookingLabel, pounds, whatsappLink } from '../format';
import { calendarLink, skinOf } from '../Sections';
import '../tailwind.css';
import './express.css';

/** What the customer had chosen when they paid: shown until the API confirms the booking itself. */
export interface PaidFor {
  when: string;
  /** What "your day" will be confirmed as, for a choice with no single day yet. Null for an exact day. */
  confirming: string | null;
}

export function BookedSheet({
  view,
  paidFor,
  waitedTooLong,
  onClose,
}: {
  view: QuotePageView;
  paidFor: PaidFor | null;
  /** The payment has not been confirmed within the time the page keeps asking. */
  waitedTooLong: boolean;
  onClose: () => void;
}) {
  const booking = view.state === 'accepted' ? view.booking : null;
  const first = view.customerFirstName;
  const skin = skinOf(view);
  const who = view.handymanName ?? view.business.name;
  const when =
    booking && booking.slot && booking.days.length > 0
      ? bookingLabel(booking.days, booking.slot)
      : (paidFor?.when ?? null);
  const calendar = booking ? calendarLink(view, booking) : null;
  const paid = booking
    ? booking.balancePence > 0
      ? `Paid ${pounds(booking.paidPence)} deposit · ${pounds(booking.balancePence)} after the job`
      : `Paid ${pounds(booking.paidPence)} in full`
    : null;
  const title = booking
    ? `You’re booked${first ? `, ${first}` : ''}`
    : waitedTooLong
      ? 'Still confirming your payment'
      : 'Confirming your booking';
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
                ? 'Your payment has not reached us yet. If you paid, it will show here shortly; you will not be charged twice.'
                : 'Your payment is going through. This takes a few seconds.')}
          </p>
          <div className="ex-booked-who">
            <span className="ex-avatar" aria-hidden="true">
              {skin?.photoUrl ? <img src={skin.photoUrl} alt="" /> : who.charAt(0).toUpperCase()}
            </span>
            <span className="ex-booked-words">
              <b>{view.handymanName ? `${view.handymanName} is coming` : 'Your visit'}</b>
              <span>{when ?? 'We are confirming your date'}</span>
            </span>
          </div>
          <ol className="ex-steps" aria-label="What happens next">
            <li>
              <span className="ex-step-mark" data-done={booking ? 'true' : undefined} aria-hidden="true">
                {booking && <Check size={15} strokeWidth={3.2} />}
              </span>
              <span>
                <b>{booking ? 'Booking confirmed' : 'Confirming your booking'}</b>
                <span>Your date is held and your payment is in.</span>
              </span>
            </li>
            <li>
              <span className="ex-step-mark" aria-hidden="true" />
              <span>
                <b>{paidFor?.confirming ?? (when ? `Booked for ${when}` : 'We confirm your day')}</b>
                <span>Move it free up to 24 hours before.</span>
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
                href={whatsappLink(view.business.whatsapp, 'Hi, I have a question about my booking')}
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
