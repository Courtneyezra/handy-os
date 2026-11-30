/**
 * The page once Handy AI's price is paid for and no handyman holds the job yet, in the same dark
 * booked screen as a named handyman's: the tick, what she paid, Handy AI's robot and its promise
 * (her handyman confirming the day within two hours), and what happens next. The promise is worded
 * from the day booked, as the quote page worded it before she paid (`handyAiWindow`): done within
 * seven days only while that day is inside them, otherwise its earliest start. It names no visit
 * until a handyman has taken the job.
 *
 * Paid before the address (the founder's decision of 23 Nov 2026): it asks where we are coming
 * first thing, and no handyman can take the job until she has said. Beneath, her portal.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import type { QuoteClient } from '../api';
import type { Track } from '../express/track';
import { QUOTE_QUERY_KEY } from '../express/useQuoteView';
import { Portal, Where } from '../portal/Portal';
import robot from '../../assets/robot-handyman.svg';
import { useClock } from '../../lib/clock';
import { bookingLabel, pounds } from '../format';
import '../tailwind.css';
import '../express/express.css';
import { HANDY_AI_NAME } from './ChooseHandyman';
import type { PicksModel } from './model';
import { PricedMark } from './PricedMark';
import { handyAiWindow } from './WeekWindow';

export function PicksBooked({
  view,
  client,
  onChanged,
  track,
  booked,
  checkFirst = false,
}: {
  view: QuotePageView;
  client: QuoteClient;
  /** The page has changed here: read it again. */
  onChanged: () => void;
  /** The page's own record of what she did, from Book through to her address. */
  track?: Track | undefined;
  booked: NonNullable<PicksModel['booked']>;
  /** Booked on an unsure scope: the team checks her photos before her handyman is confirmed. */
  checkFirst?: boolean;
}) {
  const handyman = booked.handyman?.firstName ?? null;
  const paid = view.booking?.paidPence ?? 0;
  const left = view.booking?.balancePence ?? 0;
  const first = view.customerFirstName;
  const day = handyman ? bookingLabel([booked.day], booked.slot) : null;
  const queries = useQueryClient();
  const needsAddress = Boolean(view.visitAddress && !view.visitAddress.address);
  // `booked` always carries its day, so there is always a window.
  const promise = handyAiWindow([booked.day], useClock()())!.heading;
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
              <span>{day ?? promise}</span>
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
            {needsAddress && (
              <li>
                <span className="ex-step-mark" aria-hidden="true" />
                <span>
                  <b>Tell us where we’re coming</b>
                  <span>Your handyman can take the job once we have it.</span>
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
                <b>{promise}</b>
                <span>If we can’t make it, we rebook free.</span>
              </span>
            </li>
          </ol>
          <Portal
            view={view}
            client={client}
            onChanged={onChanged}
            who={handyman ?? HANDY_AI_NAME}
            where={!needsAddress}
            whoAndWhen={false}
          />
        </div>
      </section>
    </div>
  );
}
