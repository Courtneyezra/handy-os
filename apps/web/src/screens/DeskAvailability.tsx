/**
 * One handyman's working days, as Ben keeps them or as he keeps his own: the standing week, the days
 * off and one-off days, and the fortnight ahead as customers are offered it. Saving vouches for what
 * is saved in the name of whoever saves it; a day nobody has vouched for is never offered. Ben's
 * screen and the handyman's (`HandymanDays`) are the one panel on the one route.
 */
import type {
  AvailabilityChangeRequest,
  AvailabilityClash,
  HandymanAvailabilityView,
  StandingWeekState,
} from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';

/** Monday first, as a working week is read. 0 is Sunday. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_WORDS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** The hours a weekday nobody has written yet starts from: a normal trade day. */
const DEFAULT_HOURS = { startTime: '08:00', endTime: '17:00' };

const STATE_WORDS: Record<StandingWeekState, { tone: 'g' | 'a' | 's'; words: string }> = {
  published: { tone: 'g', words: 'Offered to customers' },
  unconfirmed: { tone: 'a', words: 'Not confirmed: no day is offered' },
  switched_off: { tone: 'a', words: 'Every weekday switched off' },
  never_published: { tone: 'a', words: 'No working week yet' },
  retired: { tone: 's', words: 'No longer works with us' },
};

const BASIS_WORDS: Record<HandymanAvailabilityView['diary'][number]['basis'], string> = {
  typed_day: 'one-off working day',
  standing_pattern: 'working week',
  holiday: 'day off',
  nothing: 'not a working day',
  past: 'gone',
  not_engaged: 'not working with us',
  blocked: 'business closed',
  bank_holiday: 'bank holiday',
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
  if (code === 'invalid') return 'That was not saved: check each day’s hours end after they start.';
  if (code === 'not_found') return 'This diary is not one you can change.';
  return 'That was not saved. Try again.';
}

const SLOT_WORDS: Record<AvailabilityClash['slot'], string> = {
  am: 'morning',
  pm: 'afternoon',
  full_day: 'full day',
};

/** A change waiting on what to do with the Handy work on the days it shuts. */
interface Pending {
  body: AvailabilityChangeRequest;
  clashes: AvailabilityClash[];
  done: () => void;
}

/**
 * Save a change to his diary. A change that would shut a day under Handy work is not written: the
 * work is named, and Ben keeps it on the day or asks for it to be moved (captain, 25 Oct 2026: never
 * silent). `choice` is that question, while it is open.
 */
function useDiaryChange(partyId: string, keeper: Keeper, refused: (words: string) => void) {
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
  const choice: ReactNode = pending ? (
    <div className="hs-card hs-stack" role="group" aria-label="Handy work on those days">
      <p>
        <b>That shuts a day with Handy work on it.</b>
      </p>
      <ul className="hs-stack">
        {pending.clashes.map((clash) => (
          <li key={clash.jobId}>
            {`${dayWords(clash.day)}, ${SLOT_WORDS[clash.slot]}: ${clash.title} (${
              clash.status === 'held' ? 'a customer is paying for it now' : 'booked'
            })`}
          </li>
        ))}
      </ul>
      <div className="hs-row">
        <Button
          variant={PRIMARY[keeper]}
          disabled={save.isPending}
          onClick={() => send({ ...pending.body, clashes: 'keep' }, pending.done)}
        >
          Keep the Handy job
        </Button>
        <Button
          disabled={save.isPending}
          onClick={() => send({ ...pending.body, clashes: 'move' }, pending.done)}
        >
          Ask Ben to move it
        </Button>
        <Button variant="ghost" disabled={save.isPending} onClick={() => setPending(null)}>
          Change nothing
        </Button>
      </div>
    </div>
  ) : null;
  return { send, busy: save.isPending, choice };
}

type WeekRow = { dayOfWeek: number; isActive: boolean; startTime: string; endTime: string };

function StandingWeekForm({
  diary,
  keeper,
  said,
  setSaid,
}: {
  diary: HandymanAvailabilityView;
  keeper: Keeper;
  /** Held by the panel: a save re-keys this form on the stored week, and what was said must outlive it. */
  said: string | null;
  setSaid: (words: string | null) => void;
}) {
  const save = useDiaryChange(diary.partyId, keeper, setSaid);
  const [rows, setRows] = useState<WeekRow[]>(() =>
    WEEK_ORDER.map((dayOfWeek) => {
      const held = diary.week.find((row) => row.dayOfWeek === dayOfWeek);
      return held
        ? { dayOfWeek, isActive: held.isActive, startTime: held.startTime, endTime: held.endTime }
        : { dayOfWeek, isActive: false, ...DEFAULT_HOURS };
    }),
  );
  const change = (dayOfWeek: number, over: Partial<WeekRow>) =>
    setRows((current) => current.map((row) => (row.dayOfWeek === dayOfWeek ? { ...row, ...over } : row)));
  const submit = () => {
    const wrong = rows.find((row) => row.isActive && !(row.startTime < row.endTime));
    if (wrong) return setSaid(`${WEEKDAY_WORDS[wrong.dayOfWeek]}: the hours must end after they start.`);
    setSaid(null);
    save.send({ week: rows }, () =>
      setSaid('Working week confirmed in your name. Customers are offered it from now.'),
    );
  };
  return (
    <form
      className="hs-stack"
      noValidate
      aria-label={keeper === 'self' ? 'My working week' : `Working week for ${diary.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!save.busy) submit();
      }}
    >
      <Muted>
        {keeper === 'self'
          ? 'Tick the days you work and give your hours. Your hours are split into a morning and an afternoon, so an 08:00 to 17:00 day takes a morning, an afternoon or a full day’s job.'
          : 'Tick the days he works and give his hours. His hours are split into a morning and an afternoon, so an 08:00 to 17:00 day takes a morning, an afternoon or a full day’s job.'}
      </Muted>
      <ul className="hs-stack" aria-label="Weekdays">
        {rows.map((row) => {
          const name = WEEKDAY_WORDS[row.dayOfWeek]!;
          const held = diary.week.find((item) => item.dayOfWeek === row.dayOfWeek);
          return (
            <li key={row.dayOfWeek} className="hs-stack">
              <label className="hs-row">
                <input
                  type="checkbox"
                  checked={row.isActive}
                  onChange={(event) =>
                    change(row.dayOfWeek, {
                      isActive: event.target.checked,
                      ...(!event.target.checked && !(row.startTime < row.endTime)
                        ? held && held.startTime < held.endTime
                          ? { startTime: held.startTime, endTime: held.endTime }
                          : DEFAULT_HOURS
                        : {}),
                    })
                  }
                />
                <b>{name}</b>
              </label>
              {row.isActive && (
                <div className="hs-row">
                  <label className="hs-stack">
                    {`${name} starts`}
                    <input
                      className="hs-field"
                      type="time"
                      value={row.startTime}
                      onChange={(event) => change(row.dayOfWeek, { startTime: event.target.value })}
                    />
                  </label>
                  <label className="hs-stack">
                    {`${name} ends`}
                    <input
                      className="hs-field"
                      type="time"
                      value={row.endTime}
                      onChange={(event) => change(row.dayOfWeek, { endTime: event.target.value })}
                    />
                  </label>
                </div>
              )}
              {held && (
                <span className="hs-tiny hs-mut">
                  {held.vouchedBy
                    ? `Confirmed by ${held.vouchedBy} on ${dayWords(held.vouchedAt!.slice(0, 10))}`
                    : 'Not confirmed by anyone yet'}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <Button variant={PRIMARY[keeper]} type="submit" disabled={save.busy}>
        Confirm working week
      </Button>
      {save.choice}
      {said && <p role="status">{said}</p>}
    </form>
  );
}

function TypedDayForm({
  diary,
  today,
  keeper,
}: {
  diary: HandymanAvailabilityView;
  today: string;
  keeper: Keeper;
}) {
  const [said, setSaid] = useState<string | null>(null);
  const save = useDiaryChange(diary.partyId, keeper, setSaid);
  const [day, setDay] = useState('');
  const [kind, setKind] = useState<'off' | 'working'>('off');
  const [hours, setHours] = useState(DEFAULT_HOURS);
  const submit = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < today) return setSaid('Pick a day from today on.');
    if (kind === 'working' && !(hours.startTime < hours.endTime))
      return setSaid('The hours must end after they start.');
    setSaid(null);
    const typed = kind === 'off' ? { day, isAvailable: false } : { day, isAvailable: true, ...hours };
    save.send({ days: [typed] }, () => {
      setSaid(`${dayWords(day)} saved in your name.`);
      setDay('');
    });
  };
  return (
    <form
      className="hs-stack"
      noValidate
      aria-label={keeper === 'self' ? 'Add a day' : `Add a day for ${diary.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!save.busy) submit();
      }}
    >
      <label className="hs-stack">
        Day
        <input
          className="hs-field"
          type="date"
          min={today}
          value={day}
          onChange={(event) => setDay(event.target.value)}
        />
      </label>
      <label className="hs-stack">
        What it is
        <select
          className="hs-field"
          value={kind}
          onChange={(event) => setKind(event.target.value as 'off' | 'working')}
        >
          <option value="off">Day off</option>
          <option value="working">Working day, with these hours</option>
        </select>
      </label>
      {kind === 'working' && (
        <div className="hs-row">
          <label className="hs-stack">
            Starts
            <input
              className="hs-field"
              type="time"
              value={hours.startTime}
              onChange={(event) => setHours({ ...hours, startTime: event.target.value })}
            />
          </label>
          <label className="hs-stack">
            Ends
            <input
              className="hs-field"
              type="time"
              value={hours.endTime}
              onChange={(event) => setHours({ ...hours, endTime: event.target.value })}
            />
          </label>
        </div>
      )}
      <Button variant={PRIMARY[keeper]} type="submit" disabled={save.busy}>
        Save day
      </Button>
      {save.choice}
      {said && <p role="status">{said}</p>}
    </form>
  );
}

function TypedDays({ diary, keeper }: { diary: HandymanAvailabilityView; keeper: Keeper }) {
  const [said, setSaid] = useState<string | null>(null);
  const save = useDiaryChange(diary.partyId, keeper, setSaid);
  if (!diary.typedDays.length) return <Muted>No days typed in from today.</Muted>;
  return (
    <>
      <ul className="hs-stack" aria-label="Typed days">
        {diary.typedDays.map((typed) => (
          <li key={typed.day} className="hs-row">
            <span>
              <b>{dayWords(typed.day)}</b>{' '}
              {typed.isAvailable ? `working ${typed.startTime} to ${typed.endTime}` : 'day off'}
              <span className="hs-tiny hs-mut"> · by {typed.setBy}</span>
            </span>
            <Button
              variant="ghost"
              disabled={save.busy}
              onClick={() =>
                save.send({ clearDays: [typed.day] }, () =>
                  setSaid(
                    `${dayWords(typed.day)} follows ${keeper === 'self' ? 'your' : 'his'} working week again.`,
                  ),
                )
              }
            >
              {`Take back ${dayWords(typed.day)}`}
            </Button>
          </li>
        ))}
      </ul>
      {save.choice}
      {said && <p role="status">{said}</p>}
    </>
  );
}

function halvesWords(day: HandymanAvailabilityView['diary'][number]): string {
  if (!day.offered) return BASIS_WORDS[day.basis];
  const parts = [
    day.morningMinutes > 0 ? `morning ${day.morningMinutes / 60}h free` : null,
    day.afternoonMinutes > 0 ? `afternoon ${day.afternoonMinutes / 60}h free` : null,
  ].filter(Boolean);
  return `${day.startTime} to ${day.endTime}: ${parts.join(', ')}`;
}

/** The panel itself, for whichever keeper. */
function AvailabilityPanel({ partyId, keeper }: { partyId: string; keeper: Keeper }) {
  const now = useNow();
  const diary = useRoute('handymanAvailability', { partyId });
  const whose = keeper === 'self' ? 'your' : 'his';
  const [weekSaid, setWeekSaid] = useState<string | null>(null);

  if (diary.isPending) return <Loading label={`Loading ${whose} working days`} />;
  if (diary.isError)
    return refusalOf(diary.error) === 'not_found' ? (
      <Failed what={keeper === 'self' ? 'your working days' : 'this handyman’s working days'} />
    ) : (
      <Failed what={`${whose} working days`} onRetry={() => void diary.refetch()} />
    );
  const view = diary.data;
  const state = STATE_WORDS[view.state];

  return (
    <div className="hs-stack hs-span">
      {keeper === 'desk' ? (
        <>
          <DeskTabs />
          <Link href="/desk/handymen" className="hs-tiny">
            ← Handymen
          </Link>
          <PageTitle
            title={`${view.name}: working days`}
            about="What customers are offered from his diary. Saving confirms it in your name."
          />
        </>
      ) : (
        <PageTitle
          title="My working days"
          about="What customers are offered from your diary. Saving confirms it in your name."
        />
      )}
      <div className="hs-row">
        <Chip tone={state.tone}>{state.words}</Chip>
        {view.isStale && <Chip tone="a">Not confirmed for over three months</Chip>}
      </div>
      <Section title="Working week">
        {/* Keyed on the week as read, so a save shows what was stored. */}
        <StandingWeekForm
          key={JSON.stringify(view.week)}
          diary={view}
          keeper={keeper}
          said={weekSaid}
          setSaid={setWeekSaid}
        />
      </Section>
      <Section title="Days off and one-off days">
        <TypedDays diary={view} keeper={keeper} />
        <details>
          <summary>Add a day</summary>
          <TypedDayForm diary={view} today={ukToday(now)} keeper={keeper} />
        </details>
      </Section>
      <Section title="Next two weeks" about="As customers are offered them, after bookings and holds.">
        <ul className="hs-stack" aria-label="Next two weeks">
          {view.diary.map((day) => (
            <li key={day.day} className="hs-row">
              <b>{dayWords(day.day)}</b>
              <span className={day.offered ? '' : 'hs-mut'}>{halvesWords(day)}</span>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

/** Ben keeping one handyman's working days, from the desk. */
export function DeskAvailability({ partyId }: { partyId: string }) {
  return <AvailabilityPanel partyId={partyId} keeper="desk" />;
}

/** The handyman keeping his own working days. */
export function HandymanDays({ partyId }: { partyId: string }) {
  return <AvailabilityPanel partyId={partyId} keeper="self" />;
}
