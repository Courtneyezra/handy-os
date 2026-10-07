/**
 * One handyman's suggested day: the jobs in visit order, the drive between them, and his pay
 * against the aim. It shows; it does not book. The customer price is not on this screen.
 */
import { formatPence } from '@handy-os/domain';
import { Card, Chip } from '@handy-os/ui';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel, timeLabel } from '../lib/format';
import { PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const dayLabel = (day: string): string => DAY.format(new Date(`${day}T12:00:00Z`));

export function SuggestedDay() {
  const day = useRoute('handymanDay', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow();

  if (day.isPending) return <Loading label="The route is being arranged" />;
  if (day.isError) return <Failed what="the day" onRetry={() => void day.refetch()} />;
  const view = day.data;
  const stops = view.stops;

  return (
    <div className="hs-stack">
      <PageTitle
        title="Suggested day"
        about={`${dayLabel(view.day)}. ${formatPence(view.totalPayPence)} towards ${formatPence(view.aimPence)}.`}
      />
      {stops.length === 0 ? (
        <Empty title="No suggested jobs">
          The day is clear.{' '}
          <Link href="/work">
            <b>My work</b>
          </Link>
        </Empty>
      ) : (
        <Section title="Timeline" count={view.jobCount} about={minutesLabel(view.workMinutes)}>
          <ol className="hs-stack">
            {stops.map((stop) => (
              <li key={stop.jobId} className="hs-stack">
                {stop.driveMinutesBefore > 0 && (
                  <p className="hs-tiny hs-mut">{stop.driveMinutesBefore} min drive</p>
                )}
                <Card>
                  <div className="hs-stack">
                    <div className="hs-row">
                      <Chip tone={stop.state === 'offer' ? 'a' : 'g'}>
                        {stop.state === 'offer' ? 'Offer' : 'Accepted'}
                      </Chip>
                      <span className="hs-tiny hs-mut">{timeLabel(stop.startAt, now)}</span>
                    </div>
                    <h3 className="hs-big">{stop.title}</h3>
                    {stop.area && <p className="hs-tiny hs-mut">{stop.area}</p>}
                    <div className="hs-row">
                      <span>{minutesLabel(stop.durationMinutes)}</span>
                      <span>Your pay {formatPence(stop.payPence)}</span>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ol>
          {!view.withinDriveLimit && <p>A drive on this day is over the {view.maxDriveMinutes} min limit.</p>}
        </Section>
      )}
    </div>
  );
}
