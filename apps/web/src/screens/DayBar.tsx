/**
 * Today's day bar: 8am to 6pm, full width. Each stop is an amber block at its real start and length,
 * each drive a striped block before it, free time grey, and a white line where it is now. Under it
 * the hours, and the longest stretch still free.
 */
import type { SuggestedDayStop } from '@handy-os/contracts';
import { minutesLabel } from '../lib/format';
import { DAY_END, DAY_START, along, clockWords, spanStyle, ukMinute } from '../ui/dayWindow';

const HOURS = [8, 10, 12, 14, 16, 18];

interface Block {
  kind: 'job' | 'drive';
  start: number;
  end: number;
}

/** The blocks of the day, in order, inside the window. */
export function dayBlocks(
  stops: readonly Pick<SuggestedDayStop, 'startAt' | 'durationMinutes' | 'driveMinutesBefore'>[],
): Block[] {
  return stops.flatMap((stop): Block[] => {
    const start = ukMinute(stop.startAt);
    const end = start + stop.durationMinutes;
    return [
      ...(stop.driveMinutesBefore > 0
        ? [{ kind: 'drive' as const, start: start - stop.driveMinutesBefore, end: start }]
        : []),
      { kind: 'job' as const, start, end },
    ];
  });
}

/** The longest free stretch of the window from `from` on: what nothing is in. */
export function longestFree(
  blocks: readonly Block[],
  from: number,
): { start: number; minutes: number } | null {
  const taken = blocks
    .map((block) => ({ start: Math.max(block.start, DAY_START), end: Math.min(block.end, DAY_END) }))
    .filter((block) => block.end > block.start)
    .sort((a, b) => a.start - b.start);
  let cursor = Math.max(DAY_START, from);
  let best: { start: number; minutes: number } | null = null;
  for (const block of [...taken, { start: DAY_END, end: DAY_END }]) {
    if (block.start > cursor && (!best || block.start - cursor > best.minutes))
      best = { start: cursor, minutes: block.start - cursor };
    cursor = Math.max(cursor, block.end);
  }
  return best;
}

export function DayBar({
  stops,
  now,
  isToday,
}: {
  stops: readonly Pick<SuggestedDayStop, 'startAt' | 'durationMinutes' | 'driveMinutesBefore'>[];
  now: Date;
  isToday: boolean;
}) {
  const blocks = dayBlocks(stops);
  const nowMinute = isToday ? ukMinute(now) : null;
  const free = longestFree(blocks, nowMinute ?? DAY_START);
  const summary = free
    ? `${minutesLabel(free.minutes)} free from ${clockWords(free.start)}`
    : 'No free time left';
  const jobs = blocks.filter((block) => block.kind === 'job');
  const words = [
    'Your day from 8am to 6pm',
    jobs.length
      ? `work ${jobs.map((job) => `${clockWords(job.start)} to ${clockWords(job.end)}`).join(', ')}`
      : 'no work',
    summary.toLowerCase(),
    nowMinute !== null && nowMinute >= DAY_START && nowMinute <= DAY_END
      ? `it is ${clockWords(nowMinute)} now`
      : null,
  ]
    .filter(Boolean)
    .join('; ');
  return (
    <div className="hs-daybar" role="img" aria-label={`${words}.`}>
      <div className="hs-daybar-track">
        {blocks.map((block) => (
          <i
            key={`${block.kind}-${block.start}`}
            className={`hs-daybar-${block.kind}`}
            style={spanStyle(block.start, block.end)}
          />
        ))}
        {nowMinute !== null && nowMinute >= DAY_START && nowMinute <= DAY_END && (
          <i className="hs-daybar-now" style={{ left: `${along(nowMinute)}%` }} />
        )}
      </div>
      <div className="hs-daybar-hours" aria-hidden="true">
        {HOURS.map((hour) => (
          <span key={hour} style={{ left: `${along(hour * 60)}%` }}>
            {clockWords(hour * 60)}
          </span>
        ))}
      </div>
      <span className="hs-daybar-sum" aria-hidden="true">
        {summary}
      </span>
    </div>
  );
}
