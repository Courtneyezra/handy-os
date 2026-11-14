/**
 * The offer, as the first state of the one job page: the glance card (hos-offer-screen-matcher,
 * variant A). What he decides on fits the first screen: his pay, the one time figure it is for and
 * what that is an hour, the clock, where (an area, never a street, and how far past his usual area
 * when it is), the best day for his route and the customer's timeframe. Then what the customer sent
 * and what is to be done; then the rest of the offer pack (PRD requirement 16): what Ben heard on the
 * call, the draft quote's time and materials, and the days that suit his route, each with why.
 *
 * One time figure: the priced quote's on-site minutes, which is what the pay is for. The task rows
 * carry no time of their own, so the screen never shows two different lengths for one job.
 * Accept is the big button, docked; decline is a small link and never the main one. Declining asks
 * why, optionally: the reason is kept for Ben and never counts against him.
 */
import { useState } from 'react';
import type {
  JobSheet,
  OfferCard,
  OfferDeclineReason,
  OfferPackView,
  OfferRefusalReason,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card, HandymanChip, OfferClock } from '@handy-os/ui';
import { Link } from 'wouter';
import { ApiFailure } from '../api/client';
import { offerClosed, useOfferAnswer, useRoute } from '../api/hooks';
import { minutesLabel, onSiteWords, perHourLabel, plural } from '../lib/format';
import { MediaStrip, type MediaItem } from '../ui/MediaStrip';
import { Failed, Loading } from '../ui/states';

export function secondsLeft(offer: OfferCard, now: Date): number {
  const elapsed = offer.paused ? 0 : (now.getTime() - new Date(offer.clockAt).getTime()) / 1000;
  return Math.max(0, offer.workingSecondsLeft - elapsed);
}

/** The scope as short points: one per line, or one per sentence, else the titles of the tasks. */
export function scopePoints(sheet: JobSheet): string[] {
  const text = sheet.scope.summary?.trim() ?? '';
  const parts = text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((part) => part.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);
  const points = parts.length ? parts : sheet.tasks.map((task) => task.title);
  return points.slice(0, 8);
}

function mediaOf(sheet: JobSheet): MediaItem[] {
  const sent = sheet.photos.filter(
    (photo) => (photo.kind === 'customer_photo' || photo.kind === 'customer_video') && photo.url,
  );
  return sent.map((photo, index) => ({
    url: photo.url!,
    kind: photo.kind === 'customer_video' ? 'video' : 'photo',
    label: `${photo.kind === 'customer_video' ? 'Video' : 'Photo'} ${index + 1} of ${sent.length}`,
  }));
}

/** A refusal is an answer: an offer that has closed has no pack, and nothing is wrong. */
const refusedOutright = (error: unknown) =>
  error instanceof ApiFailure && error.status >= 400 && error.status < 500;

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const dayLabel = (day: string) => DAY.format(new Date(`${day}T12:00:00Z`));
const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'full day' } as const;

/** The reasons he may give for declining, in his words. */
export const DECLINE_REASONS: ReadonlyArray<{ reason: OfferDeclineReason; label: string }> = [
  { reason: 'too_far', label: 'Too far' },
  { reason: 'busy', label: 'Busy that day' },
  { reason: 'not_my_trade', label: 'Not my trade' },
  { reason: 'pay_too_low', label: 'Pay too low' },
];

/** Miles to one decimal place, dropping a trailing ".0": "2", "2.5". */
const milesWords = (miles: number) => plural(Math.round(miles * 10) / 10, 'mile');

/** The offer pack beyond the job sheet: no customer name, door, number or price is in it. */
function OfferPackDetails({ pack }: { pack: OfferPackView }) {
  return (
    <>
      {pack.callSummary && (
        <Card className="hs-offer-call">
          <h2>From Ben’s call</h2>
          <p>{pack.callSummary}</p>
        </Card>
      )}
      {pack.draftQuote.length > 0 && (
        <Card className="hs-offer-quote">
          <h2>The draft quote</h2>
          <ul className="hs-offer-lines" aria-label="Draft quote lines">
            {pack.draftQuote.map((line, index) => (
              <li key={index}>
                <span title={line.description}>{line.description}</span>
                <em>{minutesLabel(line.minutes)}</em>
                {line.materials.length > 0 && (
                  <small>{line.materials.map((m) => `${m.name} × ${m.quantity}`).join(', ')}</small>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {pack.suggestedDays.length > 0 && (
        <Card className="hs-offer-days">
          <h2>Days that suit your route</h2>
          <ul aria-label="Suggested days">
            {pack.suggestedDays.map((day) => (
              <li key={day.day}>
                <b>{dayLabel(day.day)}</b> <span>{day.reason}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

export function JobOffer({
  offer,
  now,
  onAccepted,
  onDeclined,
  onClosed,
}: {
  offer: OfferCard;
  now: Date;
  onAccepted: () => void;
  onDeclined: () => void;
  onClosed: (reason: OfferRefusalReason) => void;
}) {
  const { job, distanceMiles, distanceFromDistrict } = offer;
  // Read for the photos and the scope. The street address is never shown while he is only offered
  // the job, so the sheet's visit is not read here at all.
  const sheet = useRoute('jobSheet', { jobId: job.jobId });
  // The rest of the pack: Ben's call summary, the draft quote and the days, each with its route reason.
  const pack = useRoute('handymanOfferPack', { offerId: offer.offerId });
  const answer = useOfferAnswer(onClosed, (result) => {
    if (result.response === 'accepted') onAccepted();
    else onDeclined();
  });
  const [declining, setDeclining] = useState(false);
  const media = sheet.data ? mediaOf(sheet.data) : [];
  const tasks = sheet.data?.tasks ?? [];
  const points = sheet.data && !tasks.length ? scopePoints(sheet.data) : [];
  const taskRows = (rows: typeof tasks) =>
    rows.map((task) => (
      <li key={task.taskId}>
        <span title={task.title}>{task.title}</span>
      </li>
    ));
  // The one time figure: what the pay is for. The job's own estimate only when nothing is priced.
  const minutes = offer.payMinutes ?? job.estimatedMinutes;
  const rate = perHourLabel(offer.payPence, minutes);
  const [bestDay] = pack.data?.suggestedDays ?? [];

  const awaitingBookedDays = (job.stage === 'scheduled' || !!sheet.data?.booking) && !pack.data;

  const respond = (response: 'accepted' | 'declined', declineReason?: OfferDeclineReason) => {
    if (answer.isPending || (response === 'accepted' && awaitingBookedDays)) return;
    answer.mutate({ offerId: offer.offerId, response, ...(declineReason ? { declineReason } : {}) });
  };

  return (
    <section aria-label="New job offer" className="hs-offer">
      <Link href="/work" className="hs-offer-back hs-tap">
        <span aria-hidden="true">‹</span>
        <span className="hs-sr">Back to my work</span>
      </Link>
      {media.length > 0 && (
        <section aria-label="From the customer" className="hs-offer-hero">
          <MediaStrip items={media} hero wholePhoto />
          {offer.paused && (
            <span className="hs-offer-paused">
              <HandymanChip>Paused until 8am</HandymanChip>
            </span>
          )}
        </section>
      )}
      <div className="hs-offer-content">
        <div className="hs-offer-price">
          <div>
            <h1 className="hs-pay">
              <span className="hs-pay-lab">About</span>{' '}
              <span className="hs-pay-amt">{formatPence(offer.payPence).replace(/\.00$/, '')}</span>
            </h1>
            {minutes !== null && (
              <p className="hs-work-words">
                for {onSiteWords(minutes)} on site
                {rate && (
                  <>
                    {' · '}
                    <b className="hs-offer-rate">{rate}</b>
                  </>
                )}
              </p>
            )}
          </div>
          {offer.paused ? (
            media.length === 0 && <HandymanChip>Paused until 8am</HandymanChip>
          ) : (
            <OfferClock
              className="hs-clock-compact"
              seconds={secondsLeft(offer, now)}
              total={offer.workingSecondsTotal}
            />
          )}
        </div>
        <p className="hs-offer-where">
          {[
            job.area,
            distanceMiles !== null
              ? `about ${plural(distanceMiles, 'mile')} away${distanceFromDistrict ? ', from the district' : ''}`
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <ul className="hs-offer-chips" aria-label="When and where">
          {offer.outsideRadiusMiles !== null && (
            <li className="hs-offer-chip">{milesWords(offer.outsideRadiusMiles)} past your usual area</li>
          )}
          {pack.data?.booked && (
            <li className="hs-offer-chip hs-offer-chip-day">
              <b>
                Booked: {pack.data.booked.days.map(dayLabel).join(', ')}, {SLOT_WORDS[pack.data.booked.slot]}
              </b>{' '}
              <span>The customer has these days. Fixed pay: accept or decline.</span>
            </li>
          )}
          {bestDay && (
            <li className="hs-offer-chip hs-offer-chip-day">
              <b>Best day: {dayLabel(bestDay.day)}</b> <span>{bestDay.reason}</span>
            </li>
          )}
          {job.customerTimeframe?.label && (
            <li className="hs-offer-chip">Customer: {job.customerTimeframe.label}</li>
          )}
        </ul>
        <Card className="hs-offer-summary">
          <h2 title={job.title}>{job.title}</h2>
          {sheet.isPending && <Loading label="Loading the job details" />}
          {sheet.isError && <Failed what="the job details" onRetry={() => void sheet.refetch()} />}
          {sheet.data && (
            <>
              <p className="hs-offer-ai">
                AI summary{tasks.length > 0 ? ` · ${plural(tasks.length, 'job')}` : ''}
              </p>
              <section aria-label="The job">
                {tasks.length > 0 ? (
                  <>
                    <ul className="hs-offer-lines">{taskRows(tasks.slice(0, 2))}</ul>
                    {tasks.length > 2 && (
                      <details className="hs-offer-more">
                        <summary>+{tasks.length - 2} more</summary>
                        <ul className="hs-offer-lines">{taskRows(tasks.slice(2))}</ul>
                      </details>
                    )}
                  </>
                ) : points.length > 0 ? (
                  <ul className="hs-points">
                    {points.map((point, index) => (
                      <li key={index}>{point}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="hs-mut">No further scope details supplied.</p>
                )}
              </section>
            </>
          )}
          {sheet.data?.materials.some((material) => material.unitCostPence !== undefined) && (
            <details className="hs-offer-materials">
              <summary>Material costs</summary>
              <ul>
                {sheet.data.materials.map((material, index) => (
                  <li key={index} className="hs-row hs-sp">
                    <span>{material.name}</span>
                    {material.unitCostPence !== undefined && material.quantity !== null ? (
                      <span>
                        {formatPence(material.unitCostPence)} each ·{' '}
                        {formatPence(material.unitCostPence * material.quantity)}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Card>
        {pack.data && <OfferPackDetails pack={pack.data} />}
        {pack.isError && !refusedOutright(pack.error) && (
          <Failed what="the call summary and the dates" onRetry={() => void pack.refetch()} />
        )}
      </div>
      <footer className="hs-offer-foot">
        {answer.isError && !offerClosed(answer.error) && (
          <p role="alert">Accept or decline did not go through. The offer is still yours. Try again.</p>
        )}
        {declining ? (
          <div role="group" aria-label="Why not?" className="hs-offer-decline">
            <p>
              Why not? <span>Optional. It never counts against you.</span>
            </p>
            <div className="hs-offer-reasons">
              {DECLINE_REASONS.map(({ reason, label }) => (
                <button
                  key={reason}
                  type="button"
                  className="hs-offer-reason"
                  onClick={() => respond('declined', reason)}
                  disabled={answer.isPending}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="hs-offer-actions">
              <Button variant="slate" onClick={() => respond('declined')} busy={answer.isPending}>
                Decline without a reason
              </Button>
              <button
                type="button"
                className="hs-linkbtn"
                onClick={() => setDeclining(false)}
                disabled={answer.isPending}
              >
                Keep the offer
              </button>
            </div>
          </div>
        ) : (
          <div className="hs-offer-actions">
            <Button
              variant="amber"
              size="lg"
              onClick={() => respond('accepted')}
              busy={answer.isPending}
              disabled={awaitingBookedDays}
            >
              Accept job
            </Button>
            <button
              type="button"
              className="hs-linkbtn"
              onClick={() => setDeclining(true)}
              disabled={answer.isPending}
            >
              Decline
            </button>
          </div>
        )}
      </footer>
    </section>
  );
}
