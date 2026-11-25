/**
 * The page once Handy AI's price is paid for and no handyman holds the job yet, in the same dark
 * booked screen as a named handyman's: the tick, what she paid, Handy AI's robot and its promise
 * (done within seven days, her handyman confirming the day within two hours), and what happens
 * next. It names no day until a handyman has taken the job: the promise is the window, not a date.
 */
import { INSTANT_WINDOW_DAYS, type QuotePageView } from '@handy-os/contracts';
import { Check, MessageCircle } from 'lucide-react';
import robot from '../../assets/robot-handyman.svg';
import type { QuoteClient } from '../api';
import { AddressAfterPayment } from '../express/AddressAfterPayment';
import { bookingLabel, dayLabel, pounds, whatsappLink } from '../format';
import '../tailwind.css';
import '../express/express.css';
import { HANDY_AI_NAME } from './ChooseHandyman';
import type { PicksModel } from './model';
import { PricedMark } from './PricedMark';

export function PicksBooked({
  view,
  booked,
  checkFirst = false,
  client,
  onChanged,
}: {
  view: QuotePageView;
  booked: NonNullable<PicksModel['booked']>;
  /** The paid page asks for the job's full address while it has none; absent, it does not. */
  client?: QuoteClient;
  onChanged?: () => void;
  /** Booked on an unsure scope: the team checks her photos before her handyman is confirmed. */
  checkFirst?: boolean;
}) {
  const handyman = booked.handyman?.firstName ?? null;
  const paid = view.booking?.paidPence ?? 0;
  const left = view.booking?.balancePence ?? 0;
  const first = view.customerFirstName;
  // Claimed: his day. Not yet: done by the last day of the window.
  const day = booked.day && booked.slot ? bookingLabel([booked.day], booked.slot) : null;
  const doneBy = !day && booked.window ? `Done by ${dayLabel(booked.window.through)}` : null;
  return (
    <div className="cq-tw">
      <section className="ex ex-booked" aria-labelledby="pk-booked-title">
        <div className="ex-booked-body">
          <div className="ex-booked-tick" aria-hidden="true">
            <Check size={38} strokeWidth={3} />
          </div>
          <h2 id="pk-booked-title" role="status">
            You’re booked{first ? `, ${first}` : ''}
          </h2>
          <p className="ex-booked-paid">
            {left > 0
              ? `Paid ${pounds(paid)} deposit · ${pounds(left)} after the job`
              : `Paid ${pounds(paid)} in full`}
          </p>
          <div className="ex-booked-who">
            <span className="ex-avatar" aria-hidden="true">
              {handyman ? handyman.charAt(0).toUpperCase() : <img src={robot} alt="" />}
            </span>
            <span className="ex-booked-words">
              <b>
                {handyman ? (
                  `${handyman} is doing your job`
                ) : (
                  <>
                    {HANDY_AI_NAME}
                    <PricedMark />
                  </>
                )}
              </b>
              <span>{day ?? doneBy ?? `Done within ${INSTANT_WINDOW_DAYS} days`}</span>
            </span>
          </div>
          <ol className="ex-steps" aria-label="What happens next">
            <li>
              <span className="ex-step-mark" data-done="true" aria-hidden="true">
                <Check size={15} strokeWidth={3.2} />
              </span>
              <span>
                <b>Booking confirmed</b>
                <span>
                  {checkFirst ? 'Your payment is in.' : 'Your price is fixed and your payment is in.'}
                </span>
              </span>
            </li>
            {checkFirst && !handyman && (
              <li>
                <span className="ex-step-mark" aria-hidden="true" />
                <span>
                  <b>We check your photos</b>
                  <span>Then we confirm your price and your handyman.</span>
                </span>
              </li>
            )}
            <li>
              <span className="ex-step-mark" data-done={handyman ? 'true' : undefined} aria-hidden="true">
                {handyman && <Check size={15} strokeWidth={3.2} />}
              </span>
              <span>
                <b>{handyman ? `${handyman} confirmed for ${day}` : 'Your handyman confirms the day'}</b>
                <span>
                  {handyman
                    ? 'Move it free up to 24 hours before.'
                    : 'Within 2 hours, by message and on this link.'}
                </span>
              </span>
            </li>
            <li>
              <span className="ex-step-mark" aria-hidden="true" />
              <span>
                <b>{doneBy ?? `Done within ${INSTANT_WINDOW_DAYS} days`}</b>
                <span>If we can’t make it, we rebook free.</span>
              </span>
            </li>
          </ol>
          {client && <AddressAfterPayment view={view} client={client} onSaved={() => onChanged?.()} />}
          {view.business.whatsapp && (
            <div className="ex-booked-actions">
              <a
                className="ex-ask"
                href={whatsappLink(view.business.whatsapp, 'Hi, I have a question about my booking')}
                target="_blank"
                rel="noopener noreferrer"
              >
                <MessageCircle size={16} strokeWidth={2.2} aria-hidden="true" />
                Message us on WhatsApp
              </a>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
