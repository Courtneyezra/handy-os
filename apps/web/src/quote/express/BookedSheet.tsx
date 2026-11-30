/**
 * The booked screen (the handoff's section 3.7): the tick, what was paid, who is coming and when,
 * and what happens next.
 *
 * It says "booked" only for an accepted quote with booking days and a slot. A wallet that closes, or a customer back from the card
 * page, is a payment the provider still has to tell the API about: while the quote remains open
 * the screen says it is confirming, and it says so plainly if that takes longer than it should.
 * Nothing on it names a channel the customer may not have: the steps are what this link shows.
 *
 * Paid before the address (the founder's decision of 23 Nov 2026): once booked, the first thing it
 * asks is where we are coming, while the job has no full address on record.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Check, MessageCircle } from 'lucide-react';
import type { QuoteClient } from '../api';
import type { Track } from './track';
import { Where } from '../portal/Portal';
import { QUOTE_QUERY_KEY } from './useQuoteView';
import { bookingLabel, pounds, whatsappLink } from '../format';
import { calendarLink, skinOf } from '../Sections';
import '../tailwind.css';
import './express.css';

/** What the customer had chosen when they paid: shown until the API confirms the booking itself. */
export interface PaidFor {
  when: string;
}

export function BookedSheet({
  view,
  client,
  onChanged,
  track,
  paidFor,
  waitedTooLong,
  onClose,
}: {
  view: QuotePageView;
  client: QuoteClient;
  /** The page has changed here: read it again. */
  onChanged: () => void;
  /** The page's own record of what she did, from Book through to her address. */
  track?: Track | undefined;
  paidFor: PaidFor | null;
  /** The payment has not been confirmed within the time the page keeps asking. */
  waitedTooLong: boolean;
  onClose: () => void;
}) {
  const queries = useQueryClient();
  const booking = view.state === 'accepted' ? view.booking : null;
  if (view.state === 'accepted' && !(booking?.slot && booking.days.length > 0)) return null;
  const needsAddress = Boolean(booking && view.visitAddress && !view.visitAddress.address);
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
          {needsAddress && (
            <Where
              view={view}
              client={client}
              track={track}
              onSaved={(next) => {
                queries.setQueryData(QUOTE_QUERY_KEY, next);
                onChanged();
              }}
            />
          )}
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
                <span
                  className="ex-step-mark"
                  data-done={needsAddress ? undefined : 'true'}
                  aria-hidden="true"
                >
                  {!needsAddress && <Check size={15} strokeWidth={3.2} />}
                </span>
                <span>
                  <b>{needsAddress ? 'Tell us where we’re coming' : 'Address saved'}</b>
                  <span>
                    {needsAddress
                      ? `${view.handymanName ?? 'Your handyman'} is confirmed once we have it.`
                      : 'Change it on this link until the day.'}
                  </span>
                </span>
              </li>
              <li>
                <span className="ex-step-mark" aria-hidden="true" />
                <span>
                  <b>{when ? `Booked for ${when}` : 'We confirm your day'}</b>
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
