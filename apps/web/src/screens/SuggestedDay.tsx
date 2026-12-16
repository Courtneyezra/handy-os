/**
 * One handyman's suggested day: a bar of the day from 8am to 6pm, the jobs and home visits in the
 * order he reaches them, the drive between them, and his pay against the aim. It shows; it does not book. The customer price is not on
 * this screen.
 */
import { formatPence } from '@handy-os/domain';
import { Timeline } from '@handy-os/ui';
import { Link } from 'wouter';
import type { SuggestedDayStop } from '@handy-os/contracts';
import { LIVE_REFRESH_MS, useJobSheets, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel, timeLabel } from '../lib/format';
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

type JobStop = SuggestedDayStop & { jobId: string };
const isJob = (stop: SuggestedDayStop): stop is JobStop => stop.jobId !== null;
const keyOf = (stop: SuggestedDayStop): string => stop.jobId ?? stop.visitId!;

export function SuggestedDay() {
  const day = useRoute('handymanDay', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();
  const accepted = day.data?.stops.filter(isJob).filter((stop) => stop.state !== 'offer') ?? [];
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

  if (day.isPending) return <DaySkeleton />;
  if (day.isError) return <Failed what="the day" onRetry={() => void day.refetch()} />;
  const view = day.data;
  const stops = view.stops;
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
                meta: [
                  minutesLabel(stop.durationMinutes),
                  stop.area,
                  stop.parts?.length
                    ? `Parts: ${stop.parts.map((part) => part.merchantName).join(', ')}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · '),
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
              !isJob(stop) ? (
                <Link key={keyOf(stop)} href={`/visits/${stop.visitId}`} className="hs-btn hs-btn-ghost">
                  Open home visit{stop.area ? ` in ${stop.area}` : ''}
                </Link>
              ) : stop.state === 'offer' ? (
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
        </Section>
      )}
    </div>
  );
}
