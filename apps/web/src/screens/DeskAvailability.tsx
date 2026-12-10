/**
 * One handyman's working days, as Ben keeps them or as he keeps his own: the standing week, the days
 * off and one-off days, the evenings, and the fortnight ahead as customers are offered it. Saving vouches for what
 * is saved in the name of whoever saves it; a day nobody has vouched for is never offered, and a
 * usual weekday confirmed too long ago is shown closed until the usual days are confirmed again. Ben's
 * screen and the handyman's (`HandymanDays`) are the one panel on the one route.
 */
import type {
  AssignedJobCard,
  AvailabilityChangeRequest,
  AvailabilityClash,
  HandymanAvailabilityView,
  StandingWeekState,
} from '@handy-os/contracts';
import { daytimeHours, usualDaysWords } from '@handy-os/domain';
import { Button, Chip, OutlineIcon } from '@handy-os/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { HOME_VISIT_ON_DAY } from '../visits/words';
import { useNow } from '../lib/clock';
import { PageTitle } from '../ui/chrome';
import { CardsSkeleton } from '../ui/skeleton';
import { Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { HELD_MOVES, HELD_MOVES_EITHER, MOVE_HELD, SHUTS_HELD, SHUTS_WORK, WEEK_LAPSED } from './MyDiary';
import { visitsOf } from './WeekStrip';

/** The hours a weekday nobody has written yet starts from: a normal trade day. */
const DEFAULT_HOURS = { startTime: '08:00', endTime: '17:00' };

const STATE_WORDS: Record<StandingWeekState, { tone: 'g' | 'a' | 's'; words: string }> = {
  published: { tone: 'g', words: 'Offered to customers' },
  lapsed: { tone: 'a', words: 'Usual days not confirmed lately: closed to customers' },
  unconfirmed: { tone: 'a', words: 'Not confirmed: no day is offered' },
  switched_off: { tone: 'a', words: 'Every weekday switched off' },
  never_published: { tone: 'a', words: 'No working week yet' },
  retired: { tone: 's', words: 'No longer works with us' },
};

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const dayWords = (day: string) => DAY.format(new Date(`${day}T12:00:00Z`));
const ukToday = (now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(now);

/** Who the panel is for: Ben, keeping a handyman's diary, or the handyman keeping his own. */
type Keeper = 'desk' | 'self';
/** The main button on each keeper's surface: the desk is light, the handyman's app dark. */
const PRIMARY = { desk: 'dark', self: 'amber' } as const;

/** What a refusal means to whoever saved. */
function refusedWords(error: unknown): string {
  const code = refusalOf(error);
  if (code === 'past_day') return 'A day already gone cannot be changed.';
  if (code === 'home_visit') return HOME_VISIT_ON_DAY;
  if (code === 'invalid') return 'That was not saved: check each day’s hours end after they start.';
  if (code === 'not_found') return 'This diary is not one you can change.';
  return 'That was not saved. Try again.';
}

const SLOT_WORDS: Record<AvailabilityClash['slot'], string> = {
  am: 'morning',
  pm: 'afternoon',
  full_day: 'full day',
};

/**
 * A job a customer has bought that nobody has claimed: what the sheet calls it, and what happens to it
 * when Ben shuts its day, which is not what happens to booked work.
 */
const UNCLAIMED: Partial<Record<AvailabilityClash['status'], { mark: string; shut: string }>> = {
  to_claim: {
    mark: 'paid job waiting for a claim',
    shut: 'Moving a paid job nobody has claimed passes its day to another handyman. If nobody can take it, you get a Paid, no date card.',
  },
  awaiting_payment: {
    mark: 'job being paid for',
    shut: 'Whether you keep or move it, a job being paid for passes to another handyman when the payment lands. If nobody can take its day, you get a Paid, no date card.',
  },
};

/** The same for a flexible job's held place, which has no day she was told. */
const MOVES_FLEXIBLE =
  'Moving a paid flexible job nobody has claimed moves it to another day or handyman. If nobody can take it, you get a Paid, no date card.';

/** A change waiting on what to do with the Handy work on the days it shuts. */
interface Pending {
  body: AvailabilityChangeRequest;
  clashes: AvailabilityClash[];
  done: () => void;
}

/**
 * Save a change to his diary. A change that would shut a day under Handy work is not written: the
 * work is named, and Ben keeps it on the day or asks for it to be moved (captain, 25 Oct 2026: never
 * silent). `choice` is that question, while it is open. A handyman shutting a day held for a job
 * nobody has claimed has no choice to make: the job is named as not theirs and they ask Ben. A
 * flexible job's held place (`movable`) he may shut: it moves, and any booked work shut with it keeps
 * the two usual choices.
 */
function useDiaryChange(
  partyId: string,
  keeper: Keeper,
  refused: (words: string) => void,
  /** He was shown the Handy work a change would shut and chose to change nothing. */
  cancelled?: () => void,
) {
  const save = usePost('setHandymanAvailability', { partyId }, ['handymanAvailability']);
  const [pending, setPending] = useState<Pending | null>(null);
  const send = (body: AvailabilityChangeRequest, done: () => void) =>
    void save
      .mutateAsync(body)
      .then((result) => {
        if (result.saved) {
          setPending(null);
          done();
        } else setPending({ body, clashes: result.clashes, done });
      })
      .catch((error: unknown) => refused(refusedWords(error)));
  const clashes = pending?.clashes ?? [];
  const unclaimed = clashes.filter((clash) => UNCLAIMED[clash.status]);
  const askBen = keeper === 'self' && unclaimed.some((clash) => !clash.movable);
  const movesHeld = keeper === 'self' && unclaimed.length > 0 && !askBen;
  const mustMove = movesHeld && unclaimed.length === clashes.length;
  const onlyHeld = unclaimed.length === clashes.length && unclaimed.every((clash) => clash.movable);
  const standingOf = ({ status }: AvailabilityClash) => {
    const job = UNCLAIMED[status];
    if (!job) return status === 'held' ? 'held for a customer' : 'booked';
    return keeper === 'self' ? `${job.mark}, not yours yet` : job.mark;
  };
  const moveWords = () => {
    if (keeper === 'self') return mustMove ? MOVE_HELD : 'Ask the customer to pick a day';
    if (!unclaimed.length) return 'Move it to another day';
    if (unclaimed.length < clashes.length) return 'Move the work';
    return onlyHeld ? 'Move the held job' : 'Pass it to another handyman';
  };
  const heading = () => {
    if (askBen) return SHUTS_WORK;
    return mustMove ? SHUTS_HELD : 'That shuts a day with Handy work on it.';
  };
  const shutWords = [
    ...new Set(unclaimed.map((clash) => (clash.movable ? MOVES_FLEXIBLE : UNCLAIMED[clash.status]!.shut))),
  ];
  const choice: ReactNode = pending ? (
    // On his own screen it is a sheet fixed above the tab bar, so the calendar stays where it is (the
    // founder, 24 Nov 2026); on the desk it stays a card in the page.
    <div
      className={`hs-card hs-stack${keeper === 'self' ? ' hs-clash-sheet' : ''}`}
      role="group"
      aria-label="Handy work on those days"
    >
      <p>
        <b>{heading()}</b>
      </p>
      <ul className="hs-stack">
        {pending.clashes.map((clash) => (
          <li key={`${clash.jobId}:${clash.day}`}>
            {`${dayWords(clash.day)}, ${SLOT_WORDS[clash.slot]}: ${clash.title} (${standingOf(clash)})`}
          </li>
        ))}
      </ul>
      {keeper === 'desk' && shutWords.map((words) => <p key={words}>{words}</p>)}
      {movesHeld && <p>{mustMove ? HELD_MOVES : HELD_MOVES_EITHER}</p>}
      <div className="hs-row">
        {!askBen && (
          <>
            {!mustMove && (
              <Button
                variant={PRIMARY[keeper]}
                disabled={save.isPending}
                onClick={() => send({ ...pending.body, clashes: 'keep' }, pending.done)}
              >
                {movesHeld ? 'Keep my booked work' : 'Keep the Handy job'}
              </Button>
            )}
            <Button
              variant={mustMove ? PRIMARY[keeper] : undefined}
              disabled={save.isPending}
              onClick={() => send({ ...pending.body, clashes: 'move' }, pending.done)}
            >
              {moveWords()}
            </Button>
          </>
        )}
        <Button
          variant={askBen ? PRIMARY[keeper] : 'ghost'}
          disabled={save.isPending}
          onClick={() => {
            setPending(null);
            cancelled?.();
          }}
        >
          Change nothing
        </Button>
      </div>
    </div>
  ) : null;
  return { send, busy: save.isPending, choice };
}

type DayKind = 'off' | 'full' | 'am' | 'pm';
const KIND_SAYS: Record<DayKind, string> = {
  off: 'off',
  full: 'full day',
  am: 'morning',
  pm: 'afternoon',
};
/** Each tap moves a day on: off, the full day, the morning, the afternoon, and off again. */
const NEXT_KIND: Record<DayKind, DayKind> = { off: 'full', full: 'am', am: 'pm', pm: 'off' };
const MIDDAY = '12:00';
/** How long after his last tap the days he changed are saved, so a run of taps is one save. */
const SAVE_AFTER_MS = 600;

/** What a pair of hours makes of a day: the system splits a working day at midday. */
const kindOf = (hours: { startTime: string; endTime: string } | null): DayKind =>
  !hours ? 'off' : hours.startTime >= MIDDAY ? 'pm' : hours.endTime <= MIDDAY ? 'am' : 'full';

/** How a diary reads a day, and the hours a kind writes: one rule for the calendar and the date row. */
function diaryReader(diary: HandymanAvailabilityView) {
  const weekRow = (day: string) =>
    diary.week.find((item) => item.dayOfWeek === new Date(`${day}T12:00:00Z`).getUTCDay());
  const typedOn = (day: string) => diary.typedDays.find((item) => item.day === day);
  const usual = (day: string) => {
    const row = weekRow(day);
    return row?.isActive && row.vouchedBy && row.startTime < row.endTime
      ? { startTime: row.startTime, endTime: row.endTime, lapsed: row.lapsed }
      : null;
  };
  /** Whether a day's evening is on, as saved. A bank holiday shuts a usual one. */
  const storedEvening = (day: string): boolean => {
    const typed = typedOn(day);
    if (typed) return typed.evening;
    const row = weekRow(day);
    const holiday = diary.diary.find((item) => item.day === day)?.basis === 'bank_holiday';
    return Boolean(row?.evening && row.vouchedBy && !row.lapsed) && !holiday;
  };
  const storedKind = (day: string): DayKind => {
    const typed = typedOn(day);
    // A weekday customers are not offered, never confirmed or confirmed too long ago, shows as off.
    const hours = !typed
      ? usual(day)?.lapsed
        ? null
        : usual(day)
      : typed.isAvailable && typed.startTime && typed.endTime
        ? { startTime: typed.startTime, endTime: typed.endTime }
        : null;
    return kindOf(hours && daytimeHours(hours, storedEvening(day)));
  };
  /** The hours a kind writes: his usual hours for that weekday, cut at midday for a half. */
  const hoursFor = (day: string, kind: Exclude<DayKind, 'off'>) => {
    const { startTime, endTime } = usual(day) ?? DEFAULT_HOURS;
    const base = { startTime, endTime };
    if (kind === 'full') return base.startTime < MIDDAY && base.endTime > MIDDAY ? base : DEFAULT_HOURS;
    return kind === 'am'
      ? { startTime: base.startTime < MIDDAY ? base.startTime : DEFAULT_HOURS.startTime, endTime: MIDDAY }
      : { startTime: MIDDAY, endTime: base.endTime > MIDDAY ? base.endTime : DEFAULT_HOURS.endTime };
  };
  return { storedKind, storedEvening, hoursFor };
}

/** The weekdays of the four weeks from this week's Monday, as ISO days. */
function calendarDays(today: string): string[] {
  const noon = new Date(`${today}T12:00:00Z`);
  const monday = new Date(noon);
  monday.setUTCDate(noon.getUTCDate() - ((noon.getUTCDay() + 6) % 7));
  return Array.from({ length: 28 }, (_, index) => {
    const day = new Date(monday);
    day.setUTCDate(monday.getUTCDate() + index);
    return day;
  })
    .filter((day) => day.getUTCDay() !== 0 && day.getUTCDay() !== 6)
    .map((day) => day.toISOString().slice(0, 10));
}

/**
 * His own diary as one calendar of weekdays. Each day is a card in two halves, the morning on top
 * and the afternoon below: green is open for customers to book, amber is booked, dark is off. A tap
 * moves an open day on (off, full day, morning, afternoon); nothing opens. The days he changed are
 * saved together a moment after his last tap, as typed days in his name. A day with work on it opens
 * the job instead, and the jobs booked in these weeks are listed underneath. A day with its evening on
 * says so on its card; a tap moves only its daytime, though a tap to off takes the evening too.
 */
function DiaryCalendar({
  diary,
  today,
  jobs,
  keeper,
  children,
}: {
  diary: HandymanAvailabilityView;
  today: string;
  jobs: readonly AssignedJobCard[];
  keeper: Keeper;
  /** What sits between the calendar and the way out of it. */
  children: ReactNode;
}) {
  const [said, setSaid] = useState<string | null>(null);
  /** What he has tapped and the server has not yet shown back. */
  const [tapped, setTapped] = useState<Readonly<Record<string, DayKind>>>({});
  const waiting = useRef<Record<string, DayKind>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const forget = () => {
    waiting.current = {};
    setTapped({});
  };
  const save = useDiaryChange(
    diary.partyId,
    keeper,
    (words) => {
      forget();
      setSaid(words);
    },
    forget,
  );

  const { storedKind, storedEvening, hoursFor } = diaryReader(diary);
  const kindNow = (day: string): DayKind => tapped[day] ?? storedKind(day);
  const flush = () => {
    const changed = Object.entries(waiting.current);
    waiting.current = {};
    if (!changed.length) return;
    save.send(
      {
        days: changed.map(([day, kind]) =>
          kind === 'off' ? { day, isAvailable: false } : { day, isAvailable: true, ...hoursFor(day, kind) },
        ),
      },
      () => {
        setTapped({});
        setSaid('Saved.');
      },
    );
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
  const tap = (day: string) => {
    const next = NEXT_KIND[kindNow(day)];
    waiting.current = { ...waiting.current, [day]: next };
    setTapped((current) => ({ ...current, [day]: next }));
    setSaid(null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_AFTER_MS);
  };

  const days = calendarDays(today);
  const visits = (diary.homeVisits ?? []).filter((visit) => days.includes(visit.day));
  /** A visit's page: his own to do it from, or for Ben the landlord's, where its day is changed. */
  const visitPage = (visit: (typeof visits)[number]) =>
    keeper === 'self' ? `/visits/${visit.visitId}` : `/desk/landlords/${visit.landlordId}`;
  const booked = days.flatMap((day) =>
    jobs.flatMap((job) =>
      visitsOf(job)
        .filter((visit) => visit.days.includes(day))
        .map(({ slot }) => ({ day, job, slot })),
    ),
  );
  return (
    <div className="hs-cal-wrap">
      <ol className="hs-cal-head" aria-hidden="true">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ol>
      <ul className="hs-cal" aria-label="Calendar">
        {days.map((day) => {
          const kind = kindNow(day);
          const here = booked.filter((item) => item.day === day);
          const homes = visits.filter((visit) => visit.day === day);
          // Each half of the card: booked work shows over what he has open, and open over off.
          const half = (slot: 'am' | 'pm') =>
            here.some((item) => item.slot === slot || (item.slot !== 'am' && item.slot !== 'pm')) ||
            homes.some((visit) => visit.startTime < '12:00' === (slot === 'am'))
              ? 'booked'
              : kind === 'full' || kind === slot
                ? 'free'
                : 'shut';
          const evening = tapped[day] !== 'off' && storedEvening(day);
          const className = `t-${half('am')} b-${half('pm')}${day === today ? ' today' : ''}`;
          const words = [
            dayWords(day),
            KIND_SAYS[kind],
            evening ? 'evening on' : null,
            here.length ? `${here.length} ${here.length === 1 ? 'job' : 'jobs'} booked` : null,
            homes.length ? `${homes.length} home ${homes.length === 1 ? 'visit' : 'visits'} booked` : null,
          ]
            .filter(Boolean)
            .join(', ');
          const date = (
            <>
              <b>{new Date(`${day}T12:00:00Z`).getUTCDate()}</b>
              {evening && <small className="hs-cal-eve">6–9pm</small>}
            </>
          );
          return (
            <li key={day}>
              {here[0] || (keeper === 'self' && homes[0]) ? (
                // A day with work on it opens the job; its hours are not changed by a stray tap. Ben
                // can still set the other half of a day with only a home visit on it.
                <Link
                  href={here[0] ? `/jobs/${here[0].job.jobId}` : visitPage(homes[0]!)}
                  className={className}
                  aria-label={words}
                >
                  {date}
                </Link>
              ) : (
                <button
                  type="button"
                  className={className}
                  disabled={day < today}
                  aria-label={words}
                  onClick={() => tap(day)}
                >
                  {date}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p className="hs-cal-key" aria-hidden="true">
        <span className="free">
          <i /> Open
        </span>
        <span className="booked">
          <i /> Booked
        </span>
        <span>
          <i /> Off
        </span>
      </p>
      {save.choice}
      {/* On his own screen "Saved." is said to a screen reader only: shown, it pushed the calendar up and
          down with every tap (the founder, 24 Nov 2026). Anything else it has to say is shown. */}
      {said && (
        <p role="status" className={keeper === 'self' && said === 'Saved.' ? 'hs-sr' : undefined}>
          {said}
        </p>
      )}
      {children}
      {keeper === 'self' && (
        <Link href="/me" className="hs-cal-exit" aria-label="Back to Me">
          <OutlineIcon>
            <path d="M6 6l12 12M18 6L6 18" />
          </OutlineIcon>
        </Link>
      )}
      {booked.length > 0 && (
        <ul className="hs-daylist" aria-label="Jobs booked">
          {booked.map(({ day, job, slot }) => (
            <li key={`${day}:${job.jobId}`}>
              <Link href={`/jobs/${job.jobId}`}>
                <b>{job.title}</b>
                <small>{[dayWords(day), slot ? SLOT_WORDS[slot] : null].filter(Boolean).join(' · ')}</small>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {visits.length > 0 && (
        <ul className="hs-daylist" aria-label="Home visits booked">
          {visits.map((visit) => (
            <li key={visit.visitId}>
              <Link href={visitPage(visit)}>
                <b>Home visit{visit.area ? ` · ${visit.area}` : ''}</b>
                <small>
                  {dayWords(visit.day)} · {visit.startTime < '12:00' ? 'morning' : 'afternoon'}
                </small>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/**
 * The evening of each usual weekday, switched on and off apart from its daytime. Writing a weekday
 * vouches for all of it, so switching the evening on where the daytime is waiting to be confirmed
 * asks first.
 */
function UsualEvenings({ view, keeper }: { view: HandymanAvailabilityView; keeper: Keeper }) {
  const [said, setSaid] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const save = useDiaryChange(view.partyId, keeper, setSaid);
  const rowOn = (dayOfWeek: number) => view.week.find((row) => row.dayOfWeek === dayOfWeek);
  const isOn = (dayOfWeek: number) => {
    const row = rowOn(dayOfWeek);
    return Boolean(row?.evening && row.vouchedBy && !row.lapsed);
  };
  const nameOf = (dayOfWeek: number) => WEEKDAYS[(dayOfWeek + 6) % 7]!;
  const write = (dayOfWeek: number, evening: boolean) => {
    const row = rowOn(dayOfWeek);
    const { isActive, startTime, endTime } = row ?? { isActive: false, ...DEFAULT_HOURS };
    setConfirming(null);
    save.send({ week: [{ dayOfWeek, isActive, evening, startTime, endTime }] }, () =>
      setSaid(`Saved: ${nameOf(dayOfWeek)} evenings ${evening ? 'on' : 'off'}.`),
    );
  };
  const press = (dayOfWeek: number) => {
    setSaid(null);
    const row = rowOn(dayOfWeek);
    const on = isOn(dayOfWeek);
    if (!on && row?.isActive && (!row.vouchedBy || row.lapsed)) setConfirming(dayOfWeek);
    else write(dayOfWeek, !on);
  };
  const asking = confirming === null ? undefined : rowOn(confirming);
  return (
    <div className="hs-evenings" role="group" aria-label="Usual evenings, 6pm to 9pm">
      <p aria-hidden="true">
        <b>Usual evenings · 6pm to 9pm</b>
      </p>
      <div className="hs-evening-days">
        {WEEKDAYS.map((name, index) => {
          const dayOfWeek = (index + 1) % 7;
          return (
            <button
              key={name}
              type="button"
              aria-label={`${name} evenings`}
              aria-pressed={isOn(dayOfWeek)}
              disabled={save.busy}
              onClick={() => press(dayOfWeek)}
            >
              {name.slice(0, 3)}
            </button>
          );
        })}
      </div>
      {asking && (
        <div className="hs-card hs-stack" role="group" aria-label="Confirm the daytime too">
          <p>{`This also confirms ${nameOf(asking.dayOfWeek)} ${usualHours(asking)} as a usual day customers can book.`}</p>
          <div className="hs-row">
            <Button
              variant={PRIMARY[keeper]}
              disabled={save.busy}
              onClick={() => write(asking.dayOfWeek, true)}
            >
              Confirm and switch on
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              Change nothing
            </Button>
          </div>
        </div>
      )}
      {save.choice}
      {/* A switch shows its own state, so on his screen "Saved" is for a screen reader. */}
      {said && (
        <p role="status" className={keeper === 'self' && said.startsWith('Saved') ? 'hs-sr' : undefined}>
          {said}
        </p>
      )}
    </div>
  );
}

/**
 * The nights he is on call for out-of-hours emergencies, 6pm to 8am, bank holidays included; a
 * night marked on a weekend or bank holiday covers that whole day. A night
 * is paid by call-out only, so marking one is free for him to change; each press is saved at once.
 */
function OnCallNights({ view, keeper }: { view: HandymanAvailabilityView; keeper: Keeper }) {
  const [said, setSaid] = useState<string | null>(null);
  const save = useDiaryChange(view.partyId, keeper, setSaid);
  const first = view.diary[0]?.day;
  if (!first || view.state === 'retired') return null;
  const nights = view.diary.map((day) => day.day);
  const press = (night: string) => {
    setSaid(null);
    const onCall = !view.onCallNights.includes(night);
    save.send({ onCall: [{ night, onCall }] }, () =>
      setSaid(`Saved: ${dayWords(night)}, ${onCall ? 'on call' : 'not on call'}.`),
    );
  };
  return (
    <div className="hs-evenings" role="group" aria-label="Nights on call, 6pm to 8am">
      <p aria-hidden="true">
        <b>On call for emergencies · 6pm to 8am</b>
      </p>
      <p className="hs-diary-hint">
        Paid per call-out. Tap a night you will take an out-of-hours emergency. A weekend or bank holiday you
        mark is covered all day.
      </p>
      <div className="hs-evening-days">
        {nights.map((night) => (
          <button
            key={night}
            type="button"
            aria-label={`${dayWords(night)} on call`}
            aria-pressed={view.onCallNights.includes(night)}
            disabled={save.busy}
            onClick={() => press(night)}
          >
            {`${WEEKDAY.format(new Date(`${night}T12:00:00Z`))} ${Number(night.slice(8))}`}
          </button>
        ))}
      </div>
      {save.choice}
      {said && (
        <p role="status" className={keeper === 'self' && said.startsWith('Saved') ? 'hs-sr' : undefined}>
          {said}
        </p>
      )}
    </div>
  );
}

/** A usual day's daytime hours in words, as they are sold with its evening on. */
function usualHours(row: HandymanAvailabilityView['week'][number]): string {
  const { startTime, endTime } = daytimeHours(row, true) ?? row;
  return `${startTime} to ${endTime}`;
}

/**
 * Reopens a lapsed usual week without waiting for the weekly question: it writes the days that are on
 * back as they stand, which vouches for them in the name of whoever pressed. The days are named
 * because the calendar draws a lapsed one as off.
 */
function ConfirmWeek({ view, keeper }: { view: HandymanAvailabilityView; keeper: Keeper }) {
  const [said, setSaid] = useState<string | null>(null);
  const save = useDiaryChange(view.partyId, keeper, setSaid);
  const on = view.week.filter((row) => row.isActive || row.evening);
  const lapsed = on.some((row) => row.lapsed);
  const confirm = () => {
    setSaid(null);
    save.send(
      {
        week: on.map(({ dayOfWeek, isActive, evening, startTime, endTime }) => ({
          dayOfWeek,
          isActive,
          evening,
          startTime,
          endTime,
        })),
      },
      () => setSaid('Confirmed.'),
    );
  };
  return (
    <>
      {lapsed && (
        <div className="hs-stack">
          {keeper === 'self' && <p className="hs-diary-warn">{WEEK_LAPSED}</p>}
          <p>{`Usual days: ${usualDaysWords(on)}.`}</p>
          <div className="hs-row">
            <Button variant={PRIMARY[keeper]} disabled={save.busy} onClick={confirm}>
              Confirm these days
            </Button>
          </div>
        </div>
      )}
      {said && <p role="status">{said}</p>}
    </>
  );
}

/** The panel itself, for whichever keeper. */
function AvailabilityPanel({
  partyId,
  keeper,
  embedded = false,
}: {
  partyId: string;
  keeper: Keeper;
  /** Shown inside the desk's overview, under the handyman's name: no page title of its own. */
  embedded?: boolean;
}) {
  const now = useNow();
  const diary = useRoute('handymanAvailability', { partyId });
  // His own calendar shows the jobs booked on each day; a diary Ben keeps does not need them here.
  const work = useRoute('handymanWork', undefined, { enabled: keeper === 'self' });
  const whose = keeper === 'self' ? 'your' : 'his';

  // His own screen waits as the rest of his app does; the desk keeps its own loading line.
  if (diary.isPending)
    return keeper === 'self' ? (
      <CardsSkeleton label="Loading your working days" cards={1} />
    ) : (
      <Loading label="Loading his working days" />
    );
  if (diary.isError)
    return refusalOf(diary.error) === 'not_found' ? (
      <Failed what={keeper === 'self' ? 'your working days' : 'this handyman’s working days'} />
    ) : (
      <Failed what={`${whose} working days`} onRetry={() => void diary.refetch()} />
    );
  const view = diary.data;
  const state = STATE_WORDS[view.state];

  return (
    <div className={`hs-stack hs-span ${keeper === 'self' ? 'hs-days-self' : 'hs-days-desk'}`}>
      {embedded ? null : keeper === 'desk' ? (
        <>
          <DeskTabs />
          <PageTitle
            title={`${view.name}: working days`}
            about="Tap a day to change it: off, full day, morning, afternoon. It saves by itself, in your name."
          />
        </>
      ) : (
        // No title on his screen: the calendar is the page. It keeps its name for screen readers.
        <h1 className="hs-sr">My working days</h1>
      )}
      {keeper === 'desk' && (
        <div className="hs-row">
          {/* What customers can book now, whichever way the days were set. */}
          {view.state === 'retired' ? (
            <Chip tone={state.tone}>{state.words}</Chip>
          ) : view.diary.some((day) => day.offered) ? (
            <Chip tone="g">Offered to customers</Chip>
          ) : (
            <Chip tone="a">No day offered to customers yet</Chip>
          )}
          {view.state !== 'retired' && view.week.some((row) => row.lapsed) && (
            <Chip tone="a">{STATE_WORDS.lapsed.words}</Chip>
          )}
        </div>
      )}
      <ConfirmWeek view={view} keeper={keeper} />
      <DiaryCalendar
        diary={view}
        today={ukToday(now)}
        jobs={[...(work.data?.booked ?? []), ...(work.data?.verifying ?? [])]}
        keeper={keeper}
      >
        <UsualEvenings view={view} keeper={keeper} />
        <OnCallNights view={view} keeper={keeper} />
      </DiaryCalendar>
    </div>
  );
}

/** Ben keeping one handyman's working days, from the desk. */
export function DeskAvailability({ partyId }: { partyId: string }) {
  return <AvailabilityPanel partyId={partyId} keeper="desk" />;
}

/** The same calendar inside the desk's overview, opened under a handyman's name. */
export function DeskDiary({ partyId }: { partyId: string }) {
  return <AvailabilityPanel partyId={partyId} keeper="desk" embedded />;
}

/** The handyman keeping his own working days. */
export function HandymanDays({ partyId }: { partyId: string }) {
  return <AvailabilityPanel partyId={partyId} keeper="self" />;
}

const ROW_KINDS: readonly { kind: DayKind; label: string }[] = [
  { kind: 'off', label: 'Off' },
  { kind: 'am', label: 'AM' },
  { kind: 'pm', label: 'PM' },
  { kind: 'full', label: 'Full day' },
];
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' });
const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'short' });

/**
 * A handyman's diary as one row of dates that slides, for Ben to set a day by hand: pick a date, then
 * Off, AM, PM or Full day, or switch its evening. Each press is saved at once as a typed day in Ben's
 * name, through the same route and the same clash question as the calendar. `booked` marks the halves
 * with work on them.
 */
export function DiaryRow({
  partyId,
  booked = {},
}: {
  partyId: string;
  booked?: Readonly<Record<string, { am: boolean; pm: boolean }>>;
}) {
  const diary = useRoute('handymanAvailability', { partyId });
  const now = useNow();
  const today = ukToday(now);
  const [picked, setPicked] = useState<string | null>(null);
  const [tapped, setTapped] = useState<Readonly<Record<string, DayKind>>>({});
  const [tappedEvening, setTappedEvening] = useState<Readonly<Record<string, boolean>>>({});
  const [said, setSaid] = useState<string | null>(null);
  const forget = () => {
    setTapped({});
    setTappedEvening({});
  };
  const rail = useRef<HTMLOListElement>(null);
  const save = useDiaryChange(
    partyId,
    'desk',
    (words) => {
      forget();
      setSaid(words);
    },
    forget,
  );
  if (diary.isPending) return <Loading label="Loading his diary" />;
  if (diary.isError) return <Failed what="his diary" onRetry={() => void diary.refetch()} />;
  const { storedKind, storedEvening, hoursFor } = diaryReader(diary.data);
  const days = calendarDays(today).filter((day) => day >= today);
  const day = picked ?? days[0] ?? today;
  const kindNow = (one: string): DayKind => tapped[one] ?? storedKind(one);
  const eveningNow = (one: string): boolean =>
    tappedEvening[one] ?? (tapped[one] !== 'off' && storedEvening(one));
  const anyEvening = days.some(eveningNow);
  const setEvening = (evening: boolean) => {
    setSaid(null);
    setTappedEvening((current) => ({ ...current, [day]: evening }));
    save.send({ days: [{ day, evening }] }, () => {
      forget();
      setSaid(`Saved: ${dayWords(day)}, evening ${evening ? 'on' : 'off'}.`);
    });
  };
  const set = (kind: DayKind) => {
    setSaid(null);
    setTapped((current) => ({ ...current, [day]: kind }));
    if (kind === 'off') setTappedEvening(({ [day]: _, ...others }) => others);
    save.send(
      {
        days: [
          kind === 'off' ? { day, isAvailable: false } : { day, isAvailable: true, ...hoursFor(day, kind) },
        ],
      },
      () => {
        forget();
        setSaid(`Saved: ${dayWords(day)}, ${KIND_SAYS[kind]}.`);
      },
    );
  };
  const slide = (by: number) => rail.current?.scrollBy({ left: by * 5 * 64, behavior: 'smooth' });
  return (
    <div className="dk-diary">
      <div className="dk-rail">
        <button type="button" className="dk-rail-arrow" aria-label="Earlier dates" onClick={() => slide(-1)}>
          ‹
        </button>
        <ol ref={rail} aria-label="Dates">
          {days.map((one, index) => {
            const kind = kindNow(one);
            const date = new Date(`${one}T12:00:00Z`);
            const home = (diary.data.homeVisits ?? []).filter((visit) => visit.day === one);
            const half = (slot: 'am' | 'pm') =>
              booked[one]?.[slot] || home.some((visit) => visit.startTime < '12:00' === (slot === 'am'))
                ? 'booked'
                : kind === 'full' || kind === slot
                  ? 'free'
                  : 'shut';
            return (
              <li key={one}>
                <button
                  type="button"
                  className={one === day ? 'picked' : undefined}
                  aria-pressed={one === day}
                  aria-label={[
                    `${dayWords(one)}, ${KIND_SAYS[kind]}`,
                    eveningNow(one) ? ', evening on' : '',
                    home.length ? ', home visit booked' : '',
                  ].join('')}
                  onClick={() => {
                    setPicked(one);
                    setSaid(null);
                  }}
                >
                  <small>{WEEKDAY.format(date)}</small>
                  <b>{date.getUTCDate()}</b>
                  <small>{index === 0 || date.getUTCDate() <= 3 ? MONTH.format(date) : '\u00a0'}</small>
                  <span className="dk-halves" aria-hidden="true">
                    <i className={half('am')} />
                    <i className={half('pm')} />
                    {anyEvening && <i className={eveningNow(one) ? 'free' : 'shut'} />}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
        <button type="button" className="dk-rail-arrow" aria-label="Later dates" onClick={() => slide(1)}>
          ›
        </button>
      </div>
      <div className="dk-set" role="group" aria-label={`Set ${dayWords(day)}`}>
        <b>{dayWords(day)}</b>
        <span className="dk-seg">
          {ROW_KINDS.map(({ kind, label }) => (
            <button
              key={kind}
              type="button"
              aria-pressed={kindNow(day) === kind}
              disabled={save.busy}
              onClick={() => set(kind)}
            >
              {label}
            </button>
          ))}
        </span>
        <span className="dk-seg">
          <button
            type="button"
            aria-pressed={eveningNow(day)}
            disabled={save.busy}
            onClick={() => setEvening(!eveningNow(day))}
          >
            Evening 6–9pm
          </button>
        </span>
      </div>
      {save.choice}
      {said && (
        <p role="status" className="dk-quiet">
          {said}
        </p>
      )}
    </div>
  );
}
