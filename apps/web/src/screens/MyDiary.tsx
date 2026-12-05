/**
 * My diary, on Me: this week and next, Monday first. Each day is a cell with its date and a small bar
 * of 8am to 6pm: Handy work amber at its real times, free time grey, time he does not work dark. A day
 * off has no bar and a dashed edge; today is outlined amber; days gone are faded.
 *
 * A tap on a day still to come moves it on: all day, morning, afternoon, off, split at 12:00. On a day
 * with work on it the first tap shows that work under the grid, and later taps move it on. A half with
 * Handy work in it never closes: he is told to ask Ben. Each tap is a one-off for that date, saved in
 * his name through the one route for his days, a moment after his last tap; his standing week is not
 * changed.
 *
 * A day held for a paid job no handyman has claimed is outlined, not filled, and says it is not his
 * yet. Its half still never closes by tap, since the hold is what keeps the customer's paid day,
 * unless the job is flexible (`movable`): she was told no day, so closing that half asks him, and on
 * his yes Handy moves the hold.
 */
import { Link } from 'wouter';
import { Button, OutlineIcon } from '@handy-os/ui';
import type { AvailabilityClash, HandymanAvailabilityView } from '@handy-os/contracts';
import { useEffect, useRef, useState } from 'react';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { HOME_VISIT_ON_DAY } from '../visits/words';
import { useNow } from '../lib/clock';
import { minutesLabel } from '../lib/format';
import { MIDDAY, clockOf, minuteOf, spanStyle } from '../ui/dayWindow';
import { DiarySkeleton } from '../ui/skeleton';
import { Failed } from '../ui/states';

type DayKind = 'full' | 'am' | 'pm' | 'off';
const NEXT_KIND: Record<DayKind, DayKind> = { full: 'am', am: 'pm', pm: 'off', off: 'full' };
const KIND_SAYS: Record<DayKind, string> = { full: 'all day', am: 'morning', pm: 'afternoon', off: 'off' };
/** The hours a day nobody has given hours for starts from: a normal trade day. */
const TRADE_DAY = { startTime: '08:00', endTime: '17:00' };
const NOON = clockOf(MIDDAY);
/** How long after his last tap the days he changed are saved, so a run of taps is one save. */
const SAVE_AFTER_MS = 600;
export const SHUTS_WORK = 'That shuts a day with Handy work on it. Ask Ben to move it.';
export const SHUTS_HELD = 'Handy is holding that time for a paid job.';
export const HELD_MOVES = 'If you shut it, Handy moves the job to another day or handyman.';
export const HELD_MOVES_EITHER =
  'Either way, Handy moves the paid job waiting for a claim to another day or handyman. Your booked work stays if you keep it. Otherwise its customer is asked to pick another day.';
export const MOVE_HELD = 'Shut it and move the job';
export const WEEK_LAPSED =
  'Customers cannot book your usual days until you confirm them. Use Confirm these days in My working days, reply YES to the weekly WhatsApp message, or tap the days you can work.';

type Hours = { startTime: string; endTime: string };
type Booking = HandymanAvailabilityView['bookings'][number];
/** Days to save that the server wrote none of, as they would shut only holds he may move. */
interface Asked {
  days: Record<string, Hours | null>;
  clashes: AvailabilityClash[];
}

const kindOf = (hours: Hours | null): DayKind =>
  !hours ? 'off' : hours.startTime >= NOON ? 'pm' : hours.endTime <= NOON ? 'am' : 'full';

const ukToday = (now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(now);
const NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const LONG = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const SHORT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' });
const noon = (day: string) => new Date(`${day}T12:00:00Z`);

/** This week's Monday and the thirteen days after it. */
function fortnight(today: string): string[] {
  const monday = noon(today);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return Array.from({ length: 14 }, (_, index) => {
    const day = new Date(monday);
    day.setUTCDate(monday.getUTCDate() + index);
    return day.toISOString().slice(0, 10);
  });
}

/** "16 to 29 November", or across a month "30 November to 13 December". */
function rangeWords(first: string, last: string): string {
  const a = SHORT.format(noon(first));
  const b = SHORT.format(noon(last));
  return a.split(' ')[1] === b.split(' ')[1] ? `${a.split(' ')[0]} to ${b}` : `${a} to ${b}`;
}

/** Which halves of a day have Handy work in them. */
function workHalves(work: ReadonlyArray<Pick<Booking, 'startTime' | 'minutes'>>) {
  return {
    am: work.some((job) => minuteOf(job.startTime) < MIDDAY),
    pm: work.some((job) => minuteOf(job.startTime) + job.minutes > MIDDAY),
  };
}

export function MyDiary({ partyId }: { partyId: string }) {
  const now = useNow();
  const diary = useRoute('handymanAvailability', { partyId });
  const save = usePost('setHandymanAvailability', { partyId }, ['handymanAvailability']);
  const [picked, setPicked] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  /** What he has tapped and the server has not yet shown back. */
  const [tapped, setTapped] = useState<Readonly<Record<string, DayKind>>>({});
  const [asked, setAsked] = useState<Asked | null>(null);
  const waiting = useRef<Record<string, Hours | null>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const send = (changed: Record<string, Hours | null>, clashes?: 'move') =>
    void save
      .mutateAsync({
        days: Object.entries(changed).map(([day, hours]) =>
          hours ? { day, isAvailable: true, ...hours } : { day, isAvailable: false },
        ),
        ...(clashes ? { clashes } : {}),
      })
      .then((result) => {
        setAsked(null);
        if (!result.saved && result.clashes.every((clash) => clash.movable)) {
          setAsked({ days: changed, clashes: result.clashes });
          return;
        }
        // A change that would shut work he could not see here is not written.
        if (!result.saved) setWarn(SHUTS_WORK);
        setTapped({});
      })
      .catch((error: unknown) => {
        setAsked(null);
        setTapped({});
        setWarn(
          refusalOf(error) === 'past_day'
            ? 'A day already gone cannot be changed.'
            : refusalOf(error) === 'home_visit'
              ? HOME_VISIT_ON_DAY
              : 'That was not saved. Try again.',
        );
      });
  const flush = () => {
    const changed = waiting.current;
    waiting.current = {};
    if (Object.keys(changed).length) send(changed);
    else setTapped({});
  };
  // Leaving the screen before the pause is up still saves what he tapped.
  const latestFlush = useRef(flush);
  latestFlush.current = flush;
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      latestFlush.current();
    },
    [],
  );

  if (diary.isPending) return <DiarySkeleton />;
  if (diary.isError) return <Failed what="your diary" onRetry={() => void diary.refetch()} />;
  const view = diary.data;
  const today = ukToday(now);
  const days = fortnight(today);

  const weekRow = (day: string) => view.week.find((item) => item.dayOfWeek === noon(day).getUTCDay());
  /** His standing hours for a weekday, when somebody has vouched for them. */
  const usual = (day: string): Hours | null => {
    const row = weekRow(day);
    return row?.isActive && row.vouchedBy && row.startTime < row.endTime
      ? { startTime: row.startTime, endTime: row.endTime }
      : null;
  };
  /** The hours a day is open, as saved: a typed day wins over his standing week. */
  const storedHours = (day: string): Hours | null => {
    const typed = view.typedDays.find((item) => item.day === day);
    if (!typed) return weekRow(day)?.lapsed ? null : usual(day);
    return typed.isAvailable && typed.startTime && typed.endTime
      ? { startTime: typed.startTime, endTime: typed.endTime }
      : null;
  };
  /** The hours a kind opens: his usual hours for that day, cut at 12:00 for a half. */
  const hoursFor = (day: string, kind: DayKind): Hours | null => {
    if (kind === 'off') return null;
    const base = usual(day) ?? TRADE_DAY;
    if (kind === 'full') return base.startTime < NOON && base.endTime > NOON ? base : TRADE_DAY;
    return kind === 'am'
      ? { startTime: base.startTime < NOON ? base.startTime : TRADE_DAY.startTime, endTime: NOON }
      : { startTime: NOON, endTime: base.endTime > NOON ? base.endTime : TRADE_DAY.endTime };
  };
  const hoursNow = (day: string): Hours | null => {
    const kind = tapped[day];
    return kind ? hoursFor(day, kind) : storedHours(day);
  };
  const workOn = (day: string) => view.bookings.filter((job) => job.day === day);
  const visitsOn = (day: string) => (view.homeVisits ?? []).filter((visit) => visit.day === day);

  const tap = (day: string) => {
    setWarn(null);
    const work = workOn(day);
    const visits = visitsOn(day);
    if (work.length + visits.length > 0 && picked !== day) {
      // The first tap on a day with work on it shows the work; it changes nothing.
      setPicked(day);
      return;
    }
    setPicked(day);
    const busy = workHalves([...work.filter((job) => !job.movable), ...visits]);
    const allowed = (['full', 'am', 'pm', 'off'] as const).filter(
      (kind) =>
        !((busy.am && (kind === 'pm' || kind === 'off')) || (busy.pm && (kind === 'am' || kind === 'off'))),
    );
    const current = kindOf(hoursNow(day));
    let next = NEXT_KIND[current];
    while (!allowed.includes(next) && next !== current) next = NEXT_KIND[next];
    if (allowed.length < 2 || next === current) {
      setWarn(SHUTS_WORK);
      return;
    }
    // A tap in place of an answer puts the question's days back with the ones waiting to be saved.
    if (asked) {
      waiting.current = { ...asked.days, ...waiting.current };
      setAsked(null);
    }
    // Back where it was saved: nothing to write for that day.
    const others = Object.fromEntries(Object.entries(waiting.current).filter(([key]) => key !== day));
    waiting.current = next === kindOf(storedHours(day)) ? others : { ...others, [day]: hoursFor(day, next) };
    setTapped((now) => ({ ...now, [day]: next }));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_AFTER_MS);
  };

  const pickedWork = picked ? workOn(picked) : [];
  const pickedVisits = picked ? visitsOn(picked) : [];
  return (
    <section className="hs-diary" aria-label="My diary">
      <header>
        <span className="hs-extra-icon" aria-hidden="true">
          <OutlineIcon>
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M3 10h18M8 3v4M16 3v4" />
          </OutlineIcon>
        </span>
        <b>My diary</b>
        <small>{rangeWords(days[0]!, days[13]!)}</small>
        {/* His standing week, one tap from the diary it fills: the row that used to carry it is gone. */}
        <Link href="/days" className="hs-diary-more" aria-label="My working days">
          <OutlineIcon>
            <path d="M9 6l6 6-6 6" />
          </OutlineIcon>
        </Link>
      </header>
      {view.week.some((row) => row.lapsed) && <p className="hs-diary-warn">{WEEK_LAPSED}</p>}
      <div className="hs-diary-grid">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((letter, index) => (
          <span key={NAMES[index]} className="hs-diary-dn" aria-hidden="true">
            {letter}
          </span>
        ))}
        {days.map((day, index) => {
          const hours = hoursNow(day);
          const work = workOn(day);
          const visits = visitsOn(day);
          const off = !hours && !work.length && !visits.length;
          const past = day < today;
          const className = [off ? 'off' : '', past ? 'past' : '', day === today ? 'today' : '']
            .filter(Boolean)
            .join(' ');
          const waits = work.filter((job) => job.status === 'to_claim').length;
          const words = `${NAMES[index % 7]} ${noon(day).getUTCDate()}: ${[
            work.length > waits ? `${work.length - waits} booked` : null,
            waits ? `${waits} waiting for a claim` : null,
            visits.length ? `${visits.length} home ${visits.length === 1 ? 'visit' : 'visits'} booked` : null,
            hours ? KIND_SAYS[kindOf(hours)] : 'off',
          ]
            .filter(Boolean)
            .join(', ')}`;
          return (
            <button
              key={day}
              type="button"
              className={className || undefined}
              disabled={past}
              aria-pressed={picked === day}
              aria-label={words}
              onClick={() => tap(day)}
            >
              {noon(day).getUTCDate()}
              {!off && (
                <span className="hs-diary-bar" aria-hidden="true">
                  {hours && (
                    <i
                      className="free"
                      style={spanStyle(minuteOf(hours.startTime), minuteOf(hours.endTime))}
                    />
                  )}
                  {work.map((job) => (
                    <i
                      key={`${job.jobId}-${job.startTime}`}
                      className={job.status === 'to_claim' ? 'to-claim' : 'job'}
                      style={spanStyle(minuteOf(job.startTime), minuteOf(job.startTime) + job.minutes)}
                    />
                  ))}
                  {visits.map((visit) => (
                    <i
                      key={visit.visitId}
                      className="job"
                      style={spanStyle(minuteOf(visit.startTime), minuteOf(visit.startTime) + visit.minutes)}
                    />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {picked && pickedWork.length + pickedVisits.length > 0 && (
        <div className="hs-diary-day">
          <b>{picked === today ? 'Today' : LONG.format(noon(picked))}</b>
          {pickedWork.map((job) => (
            <div key={`${job.jobId}-${job.startTime}`}>
              <time>
                {job.startTime} · {minutesLabel(job.minutes)}
              </time>
              <span>
                <b>{job.title}</b>
                {job.area ? ` · ${job.area}` : ''}
                {job.status === 'to_claim' && <small>Paid job waiting for a claim. Not yours yet.</small>}
              </span>
            </div>
          ))}
          {pickedVisits.map((visit) => (
            <div key={visit.visitId}>
              <time>
                {visit.startTime} · {minutesLabel(visit.minutes)}
              </time>
              <span>
                <Link href={`/visits/${visit.visitId}`}>
                  <b>Home visit</b>
                </Link>
                {visit.area ? ` · ${visit.area}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      {asked && (
        <div className="hs-card hs-stack hs-clash-sheet" role="group" aria-label="Handy work on those days">
          <p>
            <b>{SHUTS_HELD}</b>
          </p>
          <ul className="hs-stack">
            {asked.clashes.map((clash) => (
              <li key={`${clash.jobId}:${clash.day}`}>{`${LONG.format(noon(clash.day))}: ${clash.title}`}</li>
            ))}
          </ul>
          <p>{HELD_MOVES}</p>
          <div className="hs-row">
            <Button variant="amber" disabled={save.isPending} onClick={() => send(asked.days, 'move')}>
              {MOVE_HELD}
            </Button>
            <Button
              variant="ghost"
              disabled={save.isPending}
              onClick={() => {
                setAsked(null);
                setTapped({});
              }}
            >
              Change nothing
            </Button>
          </div>
        </div>
      )}
      {warn && (
        <p role="alert" className="hs-diary-warn">
          {warn}
        </p>
      )}
    </section>
  );
}
