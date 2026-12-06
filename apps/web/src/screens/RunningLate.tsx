import { RUNNING_LATE_MINUTES, type RunningLateMinutes, type RunningLateResponse } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';

const SHORT_WAITS: readonly RunningLateMinutes[] = RUNNING_LATE_MINUTES.filter((minutes) => minutes <= 60);
const LONG_WAITS: readonly RunningLateMinutes[] = RUNNING_LATE_MINUTES.filter((minutes) => minutes > 60);

const waitWords = (minutes: number): string =>
  minutes <= 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60}` : 's'}`;

/** He says how late, once; the app works out who today has to be told. */
export function RunningLate({
  report,
  asks,
  one,
  refused,
}: {
  report: {
    mutate: (body: { minutes: RunningLateMinutes }) => void;
    isPending: boolean;
    isError: boolean;
    data: RunningLateResponse | undefined;
  };
  asks: string;
  /** Who is counted, in the singular. */
  one: string;
  /** Why it was refused, when there is more to say than that nobody was told. */
  refused: string | null;
}) {
  const people = (count: number): string => (count === 1 ? `1 ${one} is` : `${count} ${one}s are`);
  const [asking, setAsking] = useState(false);
  const [more, setMore] = useState(false);
  const say = (minutes: RunningLateMinutes) => {
    setAsking(false);
    setMore(false);
    report.mutate({ minutes });
  };
  return (
    <>
      <Button
        variant="ghost"
        aria-expanded={asking}
        onClick={() => setAsking(!asking)}
        busy={report.isPending}
      >
        Running late
      </Button>
      {asking && (
        <div role="group" aria-label="How late are you" className="hs-stack">
          <p>How late are you? {asks}</p>
          <div className="hs-row" style={{ flexWrap: 'wrap' }}>
            {SHORT_WAITS.map((minutes) => (
              <Button key={minutes} variant="ghost" onClick={() => say(minutes)}>
                {waitWords(minutes)}
              </Button>
            ))}
            <Button variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>
              More
            </Button>
          </div>
          {more && (
            <div className="hs-row" style={{ flexWrap: 'wrap' }}>
              {LONG_WAITS.map((minutes) => (
                <Button key={minutes} variant="ghost" onClick={() => say(minutes)}>
                  {waitWords(minutes)}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
      {report.isError && <p role="alert">{refused ?? 'Nobody has been told. Try again.'}</p>}
      {report.data && !asking && (
        <p role="status">
          {report.data.told + report.data.toMove === 0
            ? 'Noted. There is nobody left to tell today.'
            : [
                report.data.told && `${people(report.data.told)} being told the new time.`,
                report.data.toMove &&
                  `${people(report.data.toMove)} being told the visit no longer fits the day.`,
              ]
                .filter(Boolean)
                .join(' ')}
        </p>
      )}
    </>
  );
}
