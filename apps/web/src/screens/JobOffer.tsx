/**
 * The offer, as the first state of the one job page. His pay is the largest thing on it. Then what
 * the job is: where (an area, never a street), the customer's timeframe, how long, what the customer
 * sent, and what is to be done; then the rest of the offer pack (PRD requirement 16): what Ben heard
 * on the call, the draft quote's time and materials, and the days that suit his route, each with why.
 * Accept is the big button; decline is a small link and never the main one.
 */
import type { JobSheet, OfferCard, OfferPackView, OfferRefusalReason } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card, HandymanChip, OfferClock } from '@handy-os/ui';
import { Link } from 'wouter';
import { ApiFailure } from '../api/client';
import { offerClosed, useOfferAnswer, useRoute } from '../api/hooks';
import { minutesLabel, plural, sizeWords, workWords } from '../lib/format';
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
  const { job, distanceMiles } = offer;
  // Read for the photos and the scope. The street address is never shown while he is only offered
  // the job, so the sheet's visit is not read here at all.
  const sheet = useRoute('jobSheet', { jobId: job.jobId });
  // The rest of the pack: Ben's call summary, the draft quote and the days, each with its route reason.
  const pack = useRoute('handymanOfferPack', { offerId: offer.offerId });
  const answer = useOfferAnswer(onClosed, (result) => {
    if (result.response === 'accepted') onAccepted();
    else onDeclined();
  });
  const media = sheet.data ? mediaOf(sheet.data) : [];
  const tasks = sheet.data?.tasks ?? [];
  const points = sheet.data && !tasks.length ? scopePoints(sheet.data) : [];
  const taskRows = (rows: typeof tasks) =>
    rows.map((task) => (
      <li key={task.taskId}>
        <span title={task.title}>{task.title}</span>
        {task.estimatedMinutes !== null && <em>{sizeWords(task.estimatedMinutes)}</em>}
      </li>
    ));

  const respond = (response: 'accepted' | 'declined') => {
    if (answer.isPending) return;
    answer.mutate({ offerId: offer.offerId, response });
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
            {job.estimatedMinutes !== null && (
              <p className="hs-work-words">for {workWords(job.estimatedMinutes)}</p>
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
            distanceMiles !== null ? `about ${plural(distanceMiles, 'mile')} away` : null,
            job.customerTimeframe?.label,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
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
        <div className="hs-offer-actions">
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
      </footer>
    </section>
  );
}
