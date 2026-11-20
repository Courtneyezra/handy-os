/**
 * One handyman's suggested day: a bar of the day from 8am to 6pm, the jobs in visit order, the drive
 * between them, and his pay against the aim. It shows; it does not book. The customer price is not on
 * this screen.
 */
import { formatPence } from '@handy-os/domain';
import { Button, Timeline } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useJobSheets, useOfferAnswer, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel, plural, timeLabel } from '../lib/format';
import { PageTitle, Section } from '../ui/chrome';
import { DayBar } from './DayBar';
import { JobSheet } from './JobSheet';
import { DaySkeleton } from '../ui/skeleton';
import { Empty, Failed } from '../ui/states';

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const dayLabel = (day: string): string => DAY.format(new Date(`${day}T12:00:00Z`));
const ukToday = (now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(now);

export function SuggestedDay() {
  const day = useRoute('handymanDay', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();
  const accepted = day.data?.stops.filter((stop) => stop.state !== 'offer') ?? [];
  const sheets = useJobSheets(accepted.map((stop) => stop.jobId));
  const sheetsByJob = new Map(accepted.map((stop, index) => [stop.jobId, sheets[index]?.data]));
  const current = accepted.find((stop) => {
    const progress = sheetsByJob.get(stop.jobId)?.progress;
    return progress?.step === 'on_my_way' || progress?.step === 'arrived';
  });
  const next = accepted.find(
    (stop) =>
      sheetsByJob.get(stop.jobId)?.progress?.step !== 'complete' &&
      new Date(stop.startAt).getTime() + stop.durationMinutes * 60_000 > now.getTime(),
  );
  const expandedJobId = (current ?? next)?.jobId;

  const answer = useOfferAnswer();
  const [acceptError, setAcceptError] = useState(false);

  if (day.isPending) return <DaySkeleton />;
  if (day.isError) return <Failed what="the day" onRetry={() => void day.refetch()} />;
  const view = day.data;
  const stops = view.stops;
  const openOffers = stops.filter(
    (stop) =>
      stop.state === 'offer' &&
      stop.offerId !== null &&
      stop.expiresAt !== null &&
      new Date(stop.expiresAt).getTime() > now.getTime(),
  );

  const acceptOpen = () => {
    setAcceptError(false);
    void (async () => {
      for (const stop of openOffers) {
        if (!stop.offerId) continue;
        try {
          await answer.mutateAsync({ offerId: stop.offerId, response: 'accepted' });
        } catch {
          setAcceptError(true);
        }
      }
    })();
  };

  return (
    <div className="hs-stack">
      <PageTitle
        // The route shows his next packed day, which is not always today: say which it is.
        title={view.day === ukToday(now) ? 'Today' : 'Your next day'}
        about={`${dayLabel(view.day)}. ${formatPence(view.totalPayPence)} towards ${formatPence(view.aimPence)}.`}
      />
      {stops.length > 0 && (
        <DayBar
          // An offer that has moved on to someone else is not part of his day.
          stops={stops.filter(
            (stop) =>
              stop.state !== 'offer' ||
              (stop.expiresAt !== null && new Date(stop.expiresAt).getTime() > now.getTime()),
          )}
          now={now}
          isToday={view.day === ukToday(now)}
        />
      )}
      {stops.length === 0 ? (
        <Empty title="No suggested jobs">
          The day is clear.{' '}
          <Link href="/work">
            <b>My work</b>
          </Link>{' '}
          ·{' '}
          <Link href="/days">
            <b>My working days</b>
          </Link>
        </Empty>
      ) : (
        <Section title="Timeline" count={view.jobCount} about={minutesLabel(view.workMinutes)}>
          {stops[0]!.driveMinutesBefore > 0 && (
            <p className="hs-tiny hs-mut">{stops[0]!.driveMinutesBefore} min drive</p>
          )}
          <Timeline
            items={stops.map((stop) => {
              const movedOn =
                stop.state === 'offer' &&
                stop.expiresAt !== null &&
                new Date(stop.expiresAt).getTime() <= now.getTime();
              return {
                time: timeLabel(stop.startAt, now),
                title: stop.title,
                pay: `Your pay ${formatPence(stop.payPence)}`,
                meta: [minutesLabel(stop.durationMinutes), stop.area].filter(Boolean).join(' · '),
                chip:
                  stop.state === 'offer'
                    ? movedOn
                      ? { tone: 's' as const, text: 'Moved on' }
                      : { tone: 'a' as const, text: 'Offer' }
                    : stop.booking === 'held'
                      ? { tone: 'a' as const, text: 'Held' }
                      : stop.booking === 'confirmed'
                        ? { tone: 'g' as const, text: 'Booked' }
                        : { tone: 'g' as const, text: 'Accepted' },
                open: stop.state === 'offer' && !movedOn,
              };
            })}
            legs={stops.map((_, index) => {
              const next = stops[index + 1];
              return next && next.driveMinutesBefore > 0 ? `${next.driveMinutesBefore} min drive` : '';
            })}
          />
          <section aria-label="Your stops" className="hs-stack">
            {stops.map((stop) =>
              stop.state === 'offer' ? (
                <Link key={stop.jobId} href={`/jobs/${stop.jobId}`} className="hs-btn hs-btn-ghost">
                  Open offer: {stop.title}
                </Link>
              ) : (
                <details
                  key={stop.jobId}
                  className="hs-disc"
                  open={stop.jobId === expandedJobId ? true : undefined}
                >
                  <summary>{stop.title} · open job</summary>
                  <JobSheet jobId={stop.jobId} backHref="/day" />
                </details>
              ),
            )}
          </section>
          {!view.withinDriveLimit && <p>A drive on this day is over the {view.maxDriveMinutes} min limit.</p>}
          {openOffers.length > 0 && (
            <Button onClick={acceptOpen} busy={answer.isPending}>
              Accept the {plural(openOffers.length, 'open offer')}
            </Button>
          )}
          {acceptError && (
            <p role="alert">
              One offer did not go through. The ones that went through still stand. Try again.
            </p>
          )}
          {stops.some((stop) => stop.state === 'offer') && (
            <p>
              <Link href="/work">Open an offer on My work</Link> to accept or decline it on its own. Declining
              costs nothing.
            </p>
          )}
        </Section>
      )}
    </div>
  );
}
