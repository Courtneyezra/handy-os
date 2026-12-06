/**
 * The page once the instant price is paid for and no handyman holds the job yet, in the dark booked
 * screen: the tick, what she paid, the day she booked (or Priority's 48 hours), the handyman
 * confirming it within two hours, and what happens next. Booked with Let us pick, it shows the last
 * day it will be done by and no day, and, while one is asked, the earlier time to say yes or no to
 * (`EarlierTime.tsx`). It names no handyman until one has taken the job or offered a time.
 */
import { FLEXIBLE_DAY_NOTICE_HOURS, type QuotePageView } from '@handy-os/contracts';
import { CalendarDays, Check, MessageCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { useClock } from '../../lib/clock';
import type { QuoteClient } from '../api';
import { longDay } from '../express/choice';
import { bookingLabel, pounds, ukDayOf, whatsappLink } from '../format';
import '../tailwind.css';
import '../express/express.css';
import { EarlierTime } from './EarlierTime';
import type { PicksModel } from './model';

export function PicksBooked({
  client,
  view,
  booked,
  checkFirst = false,
  addressStep,
}: {
  client: QuoteClient;
  view: QuotePageView;
  booked: NonNullable<PicksModel['booked']>;
  /** Booked on an unsure scope: the team checks her photos before her handyman is confirmed. */
  checkFirst?: boolean;
  addressStep?: ReactNode;
}) {
  const clock = useClock();
  const handyman = booked.handyman?.firstName ?? null;
  // A visit today is already inside the 24 hours a free move needs.
  const today = booked.day === ukDayOf(clock());
  const paid = view.booking?.paidPence ?? 0;
  const left = view.booking?.balancePence ?? 0;
  const first = view.customerFirstName;
  const day = booked.day && booked.slot ? bookingLabel([booked.day], booked.slot) : null;
  // Let us pick was sold as its last day, and Priority as its 48 hours, with no day picked.
  const undated = day === null && booked.doneBy !== null;
  const when = booked.priority
    ? 'Done within 48 hours'
    : (day ?? (booked.doneBy ? `Done by ${longDay(booked.doneBy)}` : 'Your visit'));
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
          {addressStep}
          <div className="ex-booked-who">
            <span className="ex-avatar" aria-hidden="true">
              {handyman ? handyman.charAt(0).toUpperCase() : <CalendarDays size={22} strokeWidth={2.2} />}
            </span>
            <span className="ex-booked-words">
              <b>{handyman ? `${handyman} is doing your job` : 'Your visit'}</b>
              <span>{handyman ? day : when}</span>
            </span>
          </div>
          <EarlierTime client={client} />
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
            {undated && (
              <li>
                <span className="ex-step-mark" aria-hidden="true" />
                <span>
                  <b>We tell you the day</b>
                  <span>At least {FLEXIBLE_DAY_NOTICE_HOURS} hours before, by message and on this link.</span>
                </span>
              </li>
            )}
            {checkFirst && !handyman && (
              <li>
                <span className="ex-step-mark" aria-hidden="true" />
                <span>
                  <b>We check your photos</b>
                  <span>Then we confirm your price and your handyman.</span>
                </span>
              </li>
            )}
            {!undated && (
              <li>
                <span className="ex-step-mark" data-done={handyman ? 'true' : undefined} aria-hidden="true">
                  {handyman && <Check size={15} strokeWidth={3.2} />}
                </span>
                <span>
                  <b>{handyman ? `${handyman} confirmed for ${day}` : 'We confirm your handyman'}</b>
                  <span>
                    {handyman
                      ? !today && 'Move it free up to 24 hours before.'
                      : 'Within 2 hours, by message and on this link.'}
                  </span>
                </span>
              </li>
            )}
            <li>
              <span className="ex-step-mark" aria-hidden="true" />
              <span>
                <b>{when}</b>
                <span>If we can’t make it, we rebook free.</span>
              </span>
            </li>
          </ol>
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
