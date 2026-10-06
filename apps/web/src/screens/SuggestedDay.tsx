/**
 * One handyman's suggested day: the jobs in visit order, the drive between them, and his pay
 * against the aim. It shows; it does not book. The customer price is not on this screen.
 */
import { formatPence } from '@handy-os/domain';
import { Banknote, Car, Clock, Timer } from 'lucide-react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { minutesLabel, timeLabel } from '../lib/format';
import { Badge } from '../ui/badge';
import { Card, Section } from '../ui/card';
import { Fact } from '../ui/fact';
import { Empty, Failed, Loading } from '../ui/states';
import { PageTitle } from '../ui/text';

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
    <div className="mx-auto flex max-w-xl flex-col gap-8">
      <PageTitle
        title="Suggested day"
        about={`${dayLabel(view.day)}. ${formatPence(view.totalPayPence)} towards ${formatPence(view.aimPence)}.`}
      />
      {stops.length === 0 ? (
        <Empty title="No suggested jobs">
          The day is clear.{' '}
          <Link href="/work" className="font-semibold text-amber-300 hover:text-amber-200">
            My work
          </Link>
        </Empty>
      ) : (
        <Section title="Timeline" count={view.jobCount} about={minutesLabel(view.workMinutes)}>
          <ol className="flex flex-col gap-3">
            {stops.map((stop) => (
              <li key={stop.jobId} className="flex flex-col gap-2">
                {stop.driveMinutesBefore > 0 && (
                  <p className="flex items-center gap-1.5 px-1 text-xs font-semibold text-slate-400">
                    <Car aria-hidden className="h-3.5 w-3.5" />
                    {stop.driveMinutesBefore} min drive
                  </p>
                )}
                <Card className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={stop.state === 'offer' ? 'amber' : 'slate'}>
                      {stop.state === 'offer' && <Timer aria-hidden className="h-3.5 w-3.5" />}
                      {stop.state === 'offer' ? 'Offer' : 'Accepted'}
                    </Badge>
                    <span className="text-xs text-slate-400">{timeLabel(stop.startAt, now)}</span>
                  </div>
                  <h3 className="text-lg leading-snug font-bold text-white">{stop.title}</h3>
                  {stop.area && <p className="text-sm text-slate-400">{stop.area}</p>}
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <Fact icon={Clock}>{minutesLabel(stop.durationMinutes)}</Fact>
                    <Fact icon={Banknote}>Your pay {formatPence(stop.payPence)}</Fact>
                  </div>
                </Card>
              </li>
            ))}
          </ol>
          {!view.withinDriveLimit && (
            <p className="text-sm text-amber-300">
              A drive on this day is over the {view.maxDriveMinutes} min limit.
            </p>
          )}
        </Section>
      )}
    </div>
  );
}
