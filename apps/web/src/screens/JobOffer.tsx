/**
 * The offer, as the first state of the one job page. His pay is the largest thing on it. Then what
 * the job is: where (an area, never a street), when it is proposed, how long, what the customer
 * sent, and what is to be done. Accept is the big button; decline is a small link and never the
 * main one.
 */
import type { JobSheet, OfferCard } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, OfferClock } from '@handy-os/ui';
import { Link } from 'wouter';
import { offerClosed, useOfferAnswer, useRoute } from '../api/hooks';
import { dayTimeLabel, minutesLabel, plural } from '../lib/format';
import { MediaStrip, type MediaItem } from '../ui/MediaStrip';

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
  onClosed: () => void;
}) {
  const { job, distanceMiles } = offer;
  // Read for the photos and the scope. The street address is never shown while he is only offered
  // the job, so the sheet's visit is not read here at all.
  const sheet = useRoute('jobSheet', { jobId: job.jobId });
  const day = useRoute('handymanDay');
  const answer = useOfferAnswer(onClosed);
  const stop = day.data?.stops.find((candidate) => candidate.offerId === offer.offerId);
  const media = sheet.data ? mediaOf(sheet.data) : [];
  const points = sheet.data ? scopePoints(sheet.data) : [];

  const respond = (response: 'accepted' | 'declined') => {
    if (answer.isPending) return;
    answer.mutate(
      { offerId: offer.offerId, response },
      {
        onSuccess: (result) => {
          if (result.response === 'accepted') onAccepted();
          else onDeclined();
        },
      },
    );
  };

  return (
    <section aria-label="New job offer" className="hs-int hs-dark hs-body">
      <Link href="/work" className="hs-tap">
        Back to my work
      </Link>
      <h1 className="hs-pay">
        {offer.payPence !== null ? (
          <>
            <span className="hs-pay-lab">You earn</span>{' '}
            <span className="hs-pay-amt">{formatPence(offer.payPence)}</span>
          </>
        ) : (
          <>
            <span className="hs-pay-lab">You earn</span>{' '}
            <span className="hs-pay-next">Pay confirmed on the next step</span>
          </>
        )}
      </h1>
      <p className="hs-note">Materials you buy are paid back against a receipt. Paid after sign-off.</p>
      <h2 className="hs-title" title={job.title}>
        {job.title}
      </h2>
      <OfferClock seconds={secondsLeft(offer, now)} total={offer.workingSecondsTotal} paused={offer.paused} />
      <dl className="hs-facts">
        {job.area && (
          <div className="hs-fact">
            <dt>Where</dt>
            <dd>
              {job.area}
              {distanceMiles !== null && `, about ${plural(distanceMiles, 'mile')} away`}
            </dd>
          </div>
        )}
        {stop && (
          <div className="hs-fact">
            <dt>Proposed</dt>
            <dd>{dayTimeLabel(stop.startAt)}</dd>
          </div>
        )}
        {/* The customer's own timeframe goes here once the API sends it. Nothing is made up before then. */}
        {job.estimatedMinutes !== null && (
          <div className="hs-fact">
            <dt>Time</dt>
            <dd>About {minutesLabel(job.estimatedMinutes)}</dd>
          </div>
        )}
      </dl>
      {media.length > 0 && (
        <section aria-labelledby="offer-sent" className="hs-block">
          <h2 id="offer-sent" className="hs-ey">
            From the customer
          </h2>
          <MediaStrip items={media} />
        </section>
      )}
      {points.length > 0 && (
        <section aria-labelledby="offer-scope" className="hs-block">
          <h2 id="offer-scope" className="hs-ey">
            The job
          </h2>
          <ul className="hs-points">
            {points.map((point, index) => (
              <li key={index}>{point}</li>
            ))}
          </ul>
        </section>
      )}
      <p>
        <Link href="/day" className="hs-tap">
          See how it fits your day
        </Link>
      </p>
      {answer.isError && !offerClosed(answer.error) && (
        <p role="alert">Accept or decline did not go through. The offer is still yours. Try again.</p>
      )}
      <div className="hs-actions">
        <Button variant="amber" size="lg" onClick={() => respond('accepted')} busy={answer.isPending}>
          Accept job
        </Button>
        <button
          type="button"
          className="hs-linkbtn"
          onClick={() => respond('declined')}
          disabled={answer.isPending}
        >
          Decline
        </button>
      </div>
    </section>
  );
}
