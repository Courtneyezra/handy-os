/**
 * The offer, as the first state of the one job page. His pay is the largest thing on it. Then what
 * the job is: where (an area, never a street), the customer's timeframe, how long, what the customer
 * sent, and what is to be done. Accept is the big button; decline is a small link and never the
 * main one.
 */
import type { JobSheet, OfferCard } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card, HandymanChip, OfferClock } from '@handy-os/ui';
import { Link } from 'wouter';
import { offerClosed, useOfferAnswer, useRoute } from '../api/hooks';
import { plural, sizeWords, workWords } from '../lib/format';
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
  const answer = useOfferAnswer(onClosed, (result) => {
    if (result.response === 'accepted') onAccepted();
    else onDeclined();
  });
  const media = sheet.data ? mediaOf(sheet.data) : [];
  const points = sheet.data ? scopePoints(sheet.data) : [];

  const respond = (response: 'accepted' | 'declined') => {
    if (answer.isPending) return;
    answer.mutate({ offerId: offer.offerId, response });
  };

  return (
    <section aria-label="New job offer" className="hs-offer">
      <Link href="/work" className="hs-tap">
        Back to my work
      </Link>
      {media.length > 0 && (
        <section aria-label="From the customer" className="hs-offer-hero">
          <MediaStrip items={media} hero />
        </section>
      )}
      <div className="hs-offer-price">
        <div>
          <h1 className="hs-pay">
            <span className="hs-pay-lab">About</span>{' '}
            <span className="hs-pay-amt">{formatPence(offer.payPence)}</span>
          </h1>
          {job.estimatedMinutes !== null && (
            <p className="hs-work-words">for {workWords(job.estimatedMinutes)}</p>
          )}
        </div>
        {offer.paused ? (
          <HandymanChip>Paused until 8am</HandymanChip>
        ) : (
          <OfferClock
            className="hs-clock-compact"
            seconds={secondsLeft(offer, now)}
            total={offer.workingSecondsTotal}
          />
        )}
      </div>
      <p className="hs-mut">
        {[
          job.area,
          distanceMiles !== null ? `about ${plural(distanceMiles, 'mile')} away` : null,
          job.customerTimeframe?.label,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <Card className="hs-offer-summary">
        <h2 title={job.title}>{job.title}</h2>
        {sheet.data && <p className="hs-ey">AI summary · {plural(sheet.data.tasks.length, 'job')}</p>}
        {points.length > 0 && (
          <section aria-label="The job">
            <ul className="hs-points">
              {points.map((point, index) => (
                <li key={index}>{point}</li>
              ))}
            </ul>
          </section>
        )}
        {sheet.data && (
          <ul>
            {sheet.data.tasks.map((task) => (
              <li key={task.taskId} className="hs-row hs-sp">
                <span>{task.title}</span>
                {task.estimatedMinutes !== null && (
                  <span className="hs-tiny hs-mut">{sizeWords(task.estimatedMinutes)}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {sheet.data?.materials.some((material) => material.unitCostPence !== undefined) && (
          <section aria-label="Material costs">
            <h3>Materials</h3>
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
          </section>
        )}
      </Card>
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
