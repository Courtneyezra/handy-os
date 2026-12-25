/**
 * The Team view of Ben's screen: the handymen, those not working and the paid jobs nobody has picked
 * up on the left, and the chosen handyman's record on the right, its history in six tabs. A phone
 * shows the list, then the record.
 *
 * Each history tab reads its own route (`DESK_TEAM_ROUTES`) when it is opened, a page at a time.
 * Details is the handyman's record and diary; Change on a fact opens the form that changes it under
 * the fact, one at a time. His working days and adding a handyman open in the record's place. A
 * handyman who is not working has Details alone: the history reads answer only for the working.
 */
import {
  routeOpenTo,
  type ApiRouteKey,
  type Capability,
  type DeskHandyman,
  type DeskHomeView,
  type DeskTeamRecordView,
  type DeskTeamView,
  type ExceptionResolution,
  type HandymanAvailabilityView,
  type TeamDoing,
  type TeamFeedbackRow,
  type TeamHandyman,
  type TeamJobHow,
  type TeamJobRow,
  type TeamNowJob,
  type TeamPayout,
  type TeamPickupRow,
  type TeamStanding,
} from '@handy-os/contracts';
import { formatPence, usualDaysWords } from '@handy-os/domain';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useApiClient, useRoute } from '../api/hooks';
import { teamPath, type DeskPlace } from '../lib/deskPlace';
import { minutesLabel, plural, spanLabel } from '../lib/format';
import { useMediaQuery } from '../lib/useMediaQuery';
import { Failed, Loading } from '../ui/states';
import { DeskAvailability, DiaryRow } from './DeskAvailability';
import { exceptionLabel } from './DeskExceptions';
import { DeskGasCard } from './DeskGasCard';
import {
  AbilitiesForm,
  ActiveForm,
  AddedNote,
  CanTakeJobs,
  DeskHandymanNew,
  HisDetailsForm,
  InvitationForm,
} from './DeskHandyman';
import {
  CIS_STATUS_WORDS,
  CisVerificationForm,
  MaskedNumberForm,
  PayoutRecipientForm,
  PROVIDER_WORDS,
  phoneWords,
} from './DeskHandymen';
import { usePhoneWidth } from './deskPanels';
import { Dot } from './DeskRails';
import { gapWords, jobsStanding, loginWords, tradesWords, ukDay, type JobsStanding } from './handymanWords';
import { BLOCKER_WORDS } from './JobMoney';
import './desk-team.css';

type Tone = 'warn' | 'danger' | 'ok' | 'ring' | undefined;

const SHORT_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long' });
const noon = (day: string) => new Date(`${day}T12:00:00Z`);

/** "2 Dec", with the year once it is not this one. */
function shortDay(day: string, today: string): string {
  const words = SHORT_DAY.format(noon(day));
  return day.slice(0, 4) === today.slice(0, 4) ? words : `${words} ${day.slice(0, 4)}`;
}

function monthWords(day: string, today: string): string {
  const words = MONTH.format(noon(day));
  return day.slice(0, 4) === today.slice(0, 4) ? words : `${words} ${day.slice(0, 4)}`;
}

/** Whole pounds without their pence, as a row has room for. */
const pounds = (pence: number) => (pence % 100 ? formatPence(pence) : `£${pence / 100}`);

const firstName = (name: string) => name.split(' ')[0] ?? name;

const initials = (name: string) =>
  name
    .split(' ')
    .map((part) => part[0])
    .slice(0, 2)
    .join('');

const joined = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

// ---------------------------------------------------------------- rows

interface LineProps {
  tone?: Tone;
  title: string;
  about?: string;
  end?: ReactNode;
}

const LineBody = ({ tone, title, about, end }: LineProps) => (
  <>
    <Dot tone={tone} />
    <span className="dtm-title">{title}</span>
    <span className="dtm-about">{about}</span>
    <span className="hb-mono dtm-end">{end}</span>
  </>
);

/** One row of a record: a button when pressing it opens something. */
function Line({ onClick, ...line }: LineProps & { onClick?: () => void }) {
  return (
    <li>
      {onClick ? (
        <button type="button" className="dtm-line" onClick={onClick}>
          <LineBody {...line} />
        </button>
      ) : (
        <div className="dtm-line">
          <LineBody {...line} />
        </div>
      )}
    </li>
  );
}

function Group({ title, empty, children }: { title: string; empty?: string; children?: ReactNode[] }) {
  return (
    <section aria-label={title} className="dtm-group">
      <h3 className="hb-label">{title}</h3>
      {children?.length ? <ul className="hb-list">{children}</ul> : <p className="hb-empty">{empty}</p>}
    </section>
  );
}

// ---------------------------------------------------------------- the list

const DOING_WORDS: Record<TeamDoing, string> = {
  on_site: 'On site now',
  on_the_way: 'On the way',
  booked_today: 'Booked today',
  free_today: 'Free today',
  off_today: 'Not working today',
};

function insuranceWarning(standing: JobsStanding): string | null {
  if (!standing.approved) return 'Not approved, shown no jobs';
  if (standing.insurance === 'none') return 'No insurance date, shown no jobs';
  if (standing.insurance === 'expired') return 'Insurance has run out';
  if (standing.insurance === 'expiring')
    return standing.daysLeft
      ? `Insurance ends in ${plural(standing.daysLeft, 'day')}`
      : 'Insurance ends today';
  return null;
}

/** What he is doing, unless something stops him being shown jobs: out on one is still said first. */
function handymanLine(handyman: TeamHandyman, now: Date): { tone: Tone; about: string } {
  const out = handyman.doing === 'on_site' || handyman.doing === 'on_the_way';
  const warning = insuranceWarning(jobsStanding(handyman, now));
  if (warning && !out) return { tone: 'warn', about: warning };
  return { tone: out ? 'ok' : 'ring', about: DOING_WORDS[handyman.doing] };
}

/** Why someone the desk keeps is not on the working list: the list holds everyone whose work is on. */
const RESTING = 'Work stopped';

function TeamList({
  view,
  resting,
  chosen,
  adding,
  canAdd,
  now,
  onHandyman,
  onJob,
}: {
  view: DeskTeamView;
  /** Whoever the desk keeps that the working list leaves out: those whose work is stopped. */
  resting: readonly DeskHandyman[];
  chosen: string | null;
  adding: boolean;
  canAdd: boolean;
  now: Date;
  onHandyman: (partyId: string) => void;
  onJob: (jobId: string) => void;
}) {
  return (
    <>
      <section aria-label="Handymen" className="hb-panel">
        <header className="hb-panel-head">
          <h2 className="hb-label">Team</h2>
          <span className="hb-panel-about">{`${view.handymen.length} working`}</span>
        </header>
        {view.handymen.length === 0 && <p className="hb-empty">No handyman is working with you yet.</p>}
        <ul className="hb-list">
          {view.handymen.map((handyman) => {
            const line = handymanLine(handyman, now);
            return (
              <li key={handyman.partyId}>
                <button
                  type="button"
                  className="dtm-man"
                  aria-current={chosen === handyman.partyId ? 'true' : undefined}
                  onClick={() => onHandyman(handyman.partyId)}
                >
                  <Dot tone={line.tone} />
                  <span className="dtm-title">{handyman.name}</span>
                  <span
                    className="hb-mono"
                    aria-label={
                      handyman.bookedPercent === null
                        ? 'No working days this week'
                        : `${handyman.bookedPercent}% booked this week`
                    }
                  >
                    {handyman.bookedPercent === null ? 'off' : `${handyman.bookedPercent}%`}
                  </span>
                  <span className="dtm-about">{line.about}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {canAdd && (
          <Link href="/desk/team/new" className="hb-btn dtm-add" aria-current={adding ? 'page' : undefined}>
            Add a handyman
          </Link>
        )}
      </section>
      {resting.length > 0 && (
        <section aria-label="Not working" className="hb-panel">
          <header className="hb-panel-head">
            <h2 className="hb-label">Not working</h2>
            <span className="hb-panel-about">{resting.length}</span>
          </header>
          <ul className="hb-list">
            {resting.map((person) => (
              <li key={person.partyId}>
                <button
                  type="button"
                  className="dtm-man"
                  aria-current={chosen === person.partyId ? 'true' : undefined}
                  onClick={() => onHandyman(person.partyId)}
                >
                  <Dot tone="ring" />
                  <span className="dtm-title">{person.name}</span>
                  <span className="hb-mono" />
                  <span className="dtm-about">{RESTING}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Nobody has picked up" className="hb-panel">
        <header className="hb-panel-head">
          <h2 className="hb-label">Nobody has picked up</h2>
          <span className="hb-panel-about">{view.unpicked.length}</span>
        </header>
        {view.unpicked.length === 0 && <p className="hb-empty">Every paid job has a handyman.</p>}
        <ul className="hb-list">
          {view.unpicked.map((job) => (
            <li key={job.jobId}>
              <button type="button" className="dtm-man" onClick={() => onJob(job.jobId)}>
                <Dot tone="ring" />
                <span className="dtm-title">{job.title}</span>
                <span className="hb-mono">{job.since && spanLabel(new Date(job.since), now)}</span>
                <span className="dtm-about">
                  {joined(job.district, job.since ? 'paid, up for grabs' : 'paid, not put up')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- now

const standingWords: Record<TeamStanding, (first: string) => string> = {
  customer_waiting: (first) => `${first} to reply`,
  on_site: () => 'on site',
  on_the_way: () => 'on the way',
  checking: () => 'being checked',
  booked: () => 'booked',
  quoted: () => 'quoted',
  not_booked: () => 'no day yet',
  done: () => 'done',
};

interface Opens {
  onJob: (jobId: string) => void;
  /** Ben's card about a job; the job itself when the card has gone. */
  onCard: (exceptionId: string, jobId: string) => void;
}

function NowTab({
  partyId,
  first,
  now,
  onJob,
  onCard,
}: Opens & { partyId: string; first: string; now: Date }) {
  const view = useRoute('deskTeamNow', { partyId }, { refetchInterval: LIVE_REFRESH_MS });
  if (!view.data)
    return view.isError ? (
      <Failed what="what is happening now" onRetry={() => void view.refetch()} />
    ) : (
      <Loading label="Loading what is happening now" />
    );
  const today = ukDay(now);
  const age = (job: TeamNowJob) =>
    job.since ? spanLabel(new Date(job.since), now) : job.bookedDay && shortDay(job.bookedDay, today);
  return (
    <>
      <Group title="Needs you" empty="Nothing of his needs you.">
        {view.data.needsYou.map((job) => (
          <Line
            key={job.jobId}
            tone={job.card && ['complaint', 'escalation'].includes(job.card.kind) ? 'danger' : 'warn'}
            title={job.title}
            about={joined(job.district, job.card && exceptionLabel(job.card).toLowerCase())}
            end={age(job)}
            onClick={() => (job.card ? onCard(job.card.exceptionId, job.jobId) : onJob(job.jobId))}
          />
        ))}
      </Group>
      <Group title={`With ${first}`} empty={`Nothing else is with ${first}.`}>
        {view.data.withHim.map((job) => (
          <Line
            key={job.jobId}
            tone={job.standing === 'customer_waiting' ? 'warn' : 'ring'}
            title={job.title}
            about={joined(job.district, standingWords[job.standing](first))}
            end={age(job)}
            onClick={() => onJob(job.jobId)}
          />
        ))}
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- the histories

type HistoryRoute = 'deskTeamJobs' | 'deskTeamPickups' | 'deskTeamFeedback' | 'deskTeamPay';

function useHistory<K extends HistoryRoute>(key: K, partyId: string) {
  const client = useApiClient();
  return useInfiniteQuery({
    queryKey: [key, { partyId }],
    queryFn: ({ pageParam }) => client.get(key, { partyId }, pageParam ? { after: pageParam } : undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => ('statements' in last ? last.statements.next : last.next),
  });
}

function OlderRow({
  more,
  one,
  many,
  busy,
  onClick,
}: {
  more: number;
  one: string;
  many?: string;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="dtm-older" disabled={busy} onClick={onClick}>
      <Dot />
      <span>{busy ? 'Loading' : plural(more, `older ${one}`, many && `older ${many}`)}</span>
    </button>
  );
}

/** A history's states, and its rows with the press that brings the next page. */
function History<P>({
  read,
  what,
  rowsOf,
  one,
  many,
  children,
}: {
  read: {
    data: { pages: P[] } | undefined;
    isError: boolean;
    refetch: () => unknown;
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    fetchNextPage: () => unknown;
  };
  what: string;
  rowsOf: (page: P) => { more: number };
  one: string;
  many?: string;
  children: (pages: P[]) => ReactNode;
}) {
  if (!read.data)
    return read.isError ? (
      <Failed what={what} onRetry={() => void read.refetch()} />
    ) : (
      <Loading label={`Loading ${what}`} />
    );
  const last = read.data.pages.at(-1)!;
  return (
    <>
      {children(read.data.pages)}
      {read.hasNextPage && (
        <OlderRow
          more={rowsOf(last).more}
          one={one}
          many={many}
          busy={read.isFetchingNextPage}
          onClick={() => void read.fetchNextPage()}
        />
      )}
      {read.isError && <Failed what={what} onRetry={() => void read.fetchNextPage()} />}
    </>
  );
}

const HOW_WORDS: Record<TeamJobHow, (first: string) => string> = {
  picked_up: () => 'Picked up',
  picked_day: () => 'Picked the day',
  booked_straight: (first) => `Booked straight to ${first}`,
  given: () => 'Given by you',
  own_quote: (first) => `${first}'s own quote`,
  offered: (first) => `Offered to ${first}`,
};

const THEN_WORDS: Record<TeamJobRow['outcome'], string | null> = {
  done: null,
  under_way: 'under way',
  booked: 'booked',
  not_booked: 'no day yet',
  given_back: 'then given back',
  moved: 'then moved',
  cancelled: 'then cancelled',
};

const ENDED: ReadonlySet<TeamJobRow['outcome']> = new Set(['given_back', 'moved', 'cancelled']);

function timeWords(row: TeamJobRow): string {
  return [
    row.allowedMinutes && `${minutesLabel(row.allowedMinutes)} allowed`,
    row.takenMinutes && `${minutesLabel(row.takenMinutes)} taken`,
  ]
    .filter(Boolean)
    .join(', ');
}

function JobsTab({ partyId, first, today }: { partyId: string; first: string; today: string }) {
  const read = useHistory('deskTeamJobs', partyId);
  const line = (row: TeamJobRow) => (
    <Line
      key={row.jobId}
      tone={
        ENDED.has(row.outcome) ? 'warn' : row.outcome === 'done' && !row.beforeHandyPricing ? 'ok' : 'ring'
      }
      title={row.title}
      about={joined(
        shortDay(row.day, today),
        [HOW_WORDS[row.how](first), THEN_WORDS[row.outcome]].filter(Boolean).join(', '),
        timeWords(row),
      )}
      end={row.payPence !== null ? pounds(row.payPence) : ENDED.has(row.outcome) ? 'No pay' : 'Not set'}
    />
  );
  return (
    <History read={read} what="the jobs" rowsOf={(page) => page} one="job">
      {(pages) => {
        const rows = pages.flatMap((page) => page.rows);
        const months = new Map<string, TeamJobRow[]>();
        for (const row of rows.filter((one) => !one.beforeHandyPricing)) {
          const month = monthWords(row.day, today);
          months.set(month, [...(months.get(month) ?? []), row]);
        }
        const before = rows.filter((row) => row.beforeHandyPricing);
        if (!rows.length) return <p className="hb-empty">{`${first} has had no job yet.`}</p>;
        return (
          <>
            {[...months].map(([month, inMonth]) => (
              <Group key={month} title={month}>
                {inMonth.map(line)}
              </Group>
            ))}
            {before.length > 0 && <Group title="Before Handy priced jobs">{before.map(line)}</Group>}
          </>
        );
      }}
    </History>
  );
}

function pickupWords(row: TeamPickupRow, first: string): string {
  switch (row.outcome) {
    case 'picked_up': {
      const took = row.pickedUpInMinutes;
      if (took === null) return 'Picked up';
      return `Picked up in ${took < 60 ? `${Math.max(1, took)} min` : spanLabel(new Date(0), new Date(took * 60_000))}`;
    }
    case 'given_back':
      return row.daysBefore ? `Given back ${plural(row.daysBefore, 'day')} before` : 'Given back on the day';
    case 'another_first':
      return 'Another handyman was first';
    case 'no_answer':
      return 'No answer';
    case 'up_for_grabs':
      return 'Still up for grabs';
    case 'given':
      return `Given to ${first} by you`;
    case 'booked':
      return `Booked straight to ${first}`;
    case 'went_to_another':
      return 'Went to another handyman';
  }
}

function PickupsTab({ partyId, first, today }: { partyId: string; first: string; today: string }) {
  const read = useHistory('deskTeamPickups', partyId);
  return (
    <History read={read} what="the pick-ups" rowsOf={(page) => page} one="pick-up">
      {(pages) => (
        <Group title="Paid jobs told about" empty={`${first} has not been told about a paid job yet.`}>
          {pages
            .flatMap((page) => page.rows)
            .map((row) => (
              <Line
                key={row.jobId}
                tone={row.outcome === 'picked_up' ? 'ok' : row.outcome === 'given_back' ? 'warn' : 'ring'}
                title={row.title}
                about={joined(row.district, pickupWords(row, first))}
                end={shortDay(row.day, today)}
              />
            ))}
        </Group>
      )}
    </History>
  );
}

const SETTLED_WORDS: Record<ExceptionResolution, string> = {
  assigned: 'by giving it to a handyman',
  approved: 'as approved',
  declined: 'as declined',
  refunded: 'with a refund',
  checked: 'after a check',
  sent: 'with an answer',
  reconciled: 'as reconciled',
  cleared: 'as cleared',
  reversed: 'as reversed',
};

function feedbackWords(row: TeamFeedbackRow): string {
  const said = row.words ? `: “${row.words}”` : '';
  switch (row.kind) {
    case 'happy':
      return 'Happy';
    case 'not_happy':
      return `Not happy${said}`;
    case 'complaint':
      return row.resolution
        ? `Complaint, settled ${SETTLED_WORDS[row.resolution]}${said}`
        : `Complaint, still open${said}`;
    case 'late_start': {
      const late = row.minutesLate ?? 0;
      return late < 60 ? `${plural(late, 'minute')} late` : `${minutesLabel(late)} late`;
    }
  }
}

function FeedbackTab({ partyId, first, today }: { partyId: string; first: string; today: string }) {
  const read = useHistory('deskTeamFeedback', partyId);
  const line = (row: TeamFeedbackRow) => (
    <Line
      key={row.key}
      tone={row.kind === 'happy' ? 'ok' : row.kind === 'late_start' || row.resolution ? 'warn' : 'danger'}
      title={row.title}
      about={joined(row.district, feedbackWords(row))}
      end={shortDay(row.day, today)}
    />
  );
  return (
    <History read={read} what="the feedback" rowsOf={(page) => page} one="entry" many="entries">
      {(pages) => {
        const rows = pages.flatMap((page) => page.rows);
        if (!rows.length) return <p className="hb-empty">{`Nothing has been said about ${first} yet.`}</p>;
        const customers = rows.filter((row) => row.kind !== 'late_start');
        const onTheDay = rows.filter((row) => row.kind === 'late_start');
        return (
          <>
            {customers.length > 0 && <Group title="Customers">{customers.map(line)}</Group>}
            {onTheDay.length > 0 && <Group title="On the day">{onTheDay.map(line)}</Group>}
          </>
        );
      }}
    </History>
  );
}

function payoutWords(payout: TeamPayout): string {
  switch (payout.status) {
    case 'due':
      return 'Approved, to pay by bank transfer';
    case 'sending':
      return 'Being sent';
    case 'failed':
      return 'Payment not made';
    case 'paid':
      return 'Paid';
    case 'reversed':
      return 'Reversed';
  }
}

function PayTab({ partyId, today }: { partyId: string; today: string }) {
  const read = useHistory('deskTeamPay', partyId);
  const statement = (payout: TeamPayout) => (
    <Line
      key={payout.payoutId}
      tone={payout.status === 'paid' ? 'ok' : payout.status === 'due' ? 'ring' : 'warn'}
      title={`Statement ${payout.statementNumber}`}
      about={joined(
        shortDay(payout.day, today),
        payout.title,
        payout.status !== 'paid' && payoutWords(payout),
      )}
      end={pounds(payout.netPence)}
    />
  );
  return (
    <History read={read} what="the pay" rowsOf={(page) => page.statements} one="statement">
      {(pages) => (
        <>
          <Group title="To come" empty="Nothing is waiting to be paid.">
            {[
              ...pages[0]!.toCome.map((job) => (
                <Line
                  key={job.jobId ?? job.homeVisitId}
                  tone={job.blockers.length ? 'ring' : 'warn'}
                  title={job.title}
                  about={
                    job.blockers.length
                      ? `Not ready: ${joined(...job.blockers.map((blocker) => BLOCKER_WORDS[blocker] ?? blocker))}`
                      : 'Ready for you to approve'
                  }
                  end={job.amountPence === null ? 'Not set' : pounds(job.amountPence)}
                />
              )),
              ...pages[0]!.goingOut.map(statement),
            ]}
          </Group>
          <Group title="Statements" empty="No statement has been paid yet.">
            {pages.flatMap((page) => page.statements.rows).map(statement)}
          </Group>
        </>
      )}
    </History>
  );
}

// ---------------------------------------------------------------- details

/** A fact on record. Change opens the form that changes it under the fact. */
function Fact({
  tone,
  title,
  about,
  value,
  open,
  onToggle,
  children,
}: LineProps & { value?: string; open: boolean; onToggle: () => void; children?: ReactNode }) {
  if (!children) return <Line tone={tone} title={title} about={about} end={value} />;
  return (
    <li>
      <button type="button" className="dtm-line" aria-expanded={open} onClick={onToggle}>
        <LineBody
          tone={tone}
          title={title}
          about={about}
          end={
            <>
              {value && <span>{value}</span>}
              <span className="dtm-change">{open ? 'Close' : 'Change'}</span>
            </>
          }
        />
      </button>
      {open && <div className="dtm-form">{children}</div>}
    </li>
  );
}

function insuranceWords(standing: JobsStanding): string {
  if (standing.insurance === 'none') return 'No date on record';
  if (standing.insurance === 'expired') return 'Run out';
  if (standing.insurance === 'expiring')
    return standing.daysLeft ? `Ends in ${plural(standing.daysLeft, 'day')}` : 'Ends today';
  return 'On record';
}

function workingDaysWords(diary: HandymanAvailabilityView): string {
  const on = diary.week.filter((day) => day.isActive);
  if (!on.length) return 'No working week yet';
  const words = usualDaysWords(on);
  return diary.state === 'published' ? words : `${words}, not offered to customers until confirmed`;
}

function DetailsTab({
  person,
  spare,
  first,
  now,
  home,
  capabilities,
}: {
  person: DeskHandyman;
  spare: readonly string[];
  first: string;
  now: Date;
  home: DeskHomeView | undefined;
  capabilities: readonly Capability[];
}) {
  const may = (route: ApiRouteKey) => routeOpenTo(route, capabilities);
  const canEdit = may('setHandymanAvailability');
  const { partyId } = person;
  const diary = useRoute('handymanAvailability', { partyId }, { enabled: canEdit });
  const phone = usePhoneWidth();
  const [open, setOpen] = useState<string | null>(null);
  const fact = (key: string) => ({
    open: open === key,
    onToggle: () => setOpen((held) => (held === key ? null : key)),
  });
  const today = ukDay(now);
  const standing = jobsStanding(person, now);
  const onboarded = person.stage === 'onboarded';
  const week = home?.team.find((one) => one.partyId === partyId)?.week ?? [];
  const vetting = <CanTakeJobs person={person} canChange={may('deskHandymanVetting')} />;
  return (
    <>
      <AddedNote person={person} />
      <Group title="Can pick up jobs">
        {[
          <Fact
            key="approval"
            tone={standing.approved ? 'ok' : 'warn'}
            title="Approved"
            about={
              !onboarded
                ? 'No profile yet, so shown no jobs'
                : standing.approved
                  ? 'Shown jobs while insured'
                  : 'Not approved yet'
            }
            value={person.approvedAt ? shortDay(ukDay(new Date(person.approvedAt)), today) : undefined}
            {...fact('approval')}
          >
            {vetting}
          </Fact>,
          <Fact
            key="insurance"
            tone={standing.insurance === 'current' ? 'ok' : 'warn'}
            title="Insurance"
            about={insuranceWords(standing)}
            value={person.insuredUntil ? shortDay(person.insuredUntil, today) : undefined}
            {...fact('insurance')}
          >
            {vetting}
          </Fact>,
          <Fact
            key="sign-in"
            tone={person.login.state === 'signed_in' ? 'ok' : 'warn'}
            title="Sign-in"
            about={loginWords(person.login)}
            {...fact('sign-in')}
          >
            {may('deskInviteHandyman') && <InvitationForm person={person} />}
          </Fact>,
          ...(onboarded && may('deskGasCard')
            ? [
                <Fact
                  key="gas"
                  tone="ring"
                  title="Gas Safe card"
                  about="The card he sent, and what the register says"
                  {...fact('gas')}
                >
                  <DeskGasCard partyId={partyId} />
                </Fact>,
              ]
            : []),
        ]}
      </Group>
      <Group title={`About ${first}`}>
        {[
          <Fact
            key="trades"
            tone="ring"
            title="Trades and area"
            about={joined(
              tradesWords(person.skills) || 'No trades given',
              person.basePostcode ?? 'no base given',
              person.radiusMiles !== null && `travels ${plural(person.radiusMiles, 'mile')}`,
              person.profileGaps.length > 0 && `profile still needs: ${gapWords(person.profileGaps)}`,
            )}
            {...fact('trades')}
          >
            {may('deskEditHandyman') && <HisDetailsForm person={person} />}
          </Fact>,
          <li key="days">
            <Link href={teamPath(partyId, 'days')} className="dtm-line">
              <LineBody
                tone="ring"
                title="Working days"
                about={diary.data ? workingDaysWords(diary.data) : undefined}
                end={<span className="dtm-change">Change</span>}
              />
            </Link>
          </li>,
          <Fact
            key="number"
            tone={person.maskedNumber ? 'ok' : onboarded && person.active ? 'warn' : 'ring'}
            title="Number customers see"
            about={
              person.maskedNumber
                ? phoneWords(person.maskedNumber)
                : onboarded && person.active
                  ? 'He needs a masked number: his jobs are not masked until he has one'
                  : 'None'
            }
            {...fact('number')}
          >
            {may('deskHandymanMaskedNumber') && onboarded && (person.active || person.maskedNumber) && (
              <MaskedNumberForm person={person} spare={spare} />
            )}
          </Fact>,
          <Fact
            key="hmrc"
            tone={person.cis ? 'ok' : 'warn'}
            title="HMRC verification"
            about={
              person.cis
                ? CIS_STATUS_WORDS[person.cis.cisStatus]
                : 'Not yet verified with HMRC: he cannot be paid until he is'
            }
            value={person.cis ? shortDay(person.cis.verifiedOn, today) : undefined}
            {...fact('hmrc')}
          >
            {may('deskCisVerification') &&
              (person.taxProfileOnFile ? (
                <CisVerificationForm person={person} />
              ) : (
                <p className="hb-empty">
                  His tax paperwork (legal name and address) must be on file before a verification.
                </p>
              ))}
          </Fact>,
          <Fact
            key="bank"
            tone={person.payoutRecipients.length ? 'ok' : 'ring'}
            title="Bank payee"
            about={
              person.payoutRecipients.length
                ? person.payoutRecipients
                    .map(
                      (recipient) =>
                        `${PROVIDER_WORDS[recipient.provider]} since ${shortDay(recipient.since.slice(0, 10), today)}`,
                    )
                    .join(', ')
                : 'None: not needed while payments are made by hand'
            }
            {...fact('bank')}
          >
            {may('deskPayoutRecipient') && <PayoutRecipientForm person={person} />}
          </Fact>,
          <Line
            key="paperwork"
            tone={person.identityOnFile && person.taxProfileOnFile ? 'ok' : 'ring'}
            title="Paperwork"
            about={joined(
              person.identityOnFile ? 'Identity on file' : 'No identity on file',
              person.taxProfileOnFile ? 'tax paperwork on file' : 'no tax paperwork',
            )}
          />,
          ...(phone && person.mobile
            ? [
                <li key="mobile">
                  <a href={`tel:${person.mobile}`} className="dtm-line">
                    <LineBody
                      tone="ring"
                      title="Mobile"
                      about="Never given to customers"
                      end={<span className="dtm-change">{`Call ${first}`}</span>}
                    />
                  </a>
                </li>,
              ]
            : []),
        ]}
      </Group>
      <Group title={`${first}'s work`}>
        {[
          <Fact
            key="work"
            tone={person.active ? 'ok' : 'warn'}
            title={person.active ? 'Working' : 'Stopped'}
            about={person.active ? 'Can be offered jobs and sign in' : 'Cannot be offered jobs or sign in'}
            {...fact('work')}
          >
            {may('deskHandymanActive') && <ActiveForm person={person} />}
          </Fact>,
          <Fact
            key="abilities"
            tone={person.abilityYes.length ? 'ok' : 'ring'}
            title="What he can do"
            about="His own yes to each kind of work; Ben can take one away"
            value={`${person.abilityYes.length} yes`}
            {...fact('abilities')}
          >
            {may('deskHandymanAbilityRemove') && <AbilitiesForm person={person} />}
          </Fact>,
        ]}
      </Group>
      <section aria-label="Diary" className="dtm-group dtm-diary">
        <h3 className="hb-label">Diary</h3>
        {canEdit ? (
          <DiaryRow
            partyId={partyId}
            booked={Object.fromEntries(week.map(({ day, am, pm }) => [day, { am, pm }]))}
          />
        ) : (
          <p className="hb-empty">{`You cannot change ${first}'s days.`}</p>
        )}
      </section>
    </>
  );
}

interface DetailsProps {
  partyId: string;
  now: Date;
  home: DeskHomeView | undefined;
  capabilities: readonly Capability[];
}

/** Details read the handymen as the forms do, so a saved form shows at once. */
function Details({ partyId, first, ...rest }: DetailsProps & { first: string }) {
  const people = useRoute('deskHandymen');
  if (!people.data)
    return people.isError ? (
      <Failed what="the details" onRetry={() => void people.refetch()} />
    ) : (
      <Loading label="Loading the details" />
    );
  const person = people.data.people.find((each) => each.partyId === partyId);
  if (!person) return <p className="hb-empty">There is no such handyman.</p>;
  return <DetailsTab person={person} spare={people.data.spareMaskedNumbers} first={first} {...rest} />;
}

// ---------------------------------------------------------------- the record

const TABS = [
  ['now', 'Now'],
  ['jobs', 'Jobs'],
  ['pickups', 'Pick-ups'],
  ['feedback', 'Feedback'],
  ['pay', 'Pay'],
  ['details', 'Details'],
] as const;
type Tab = (typeof TABS)[number][0];

function Numbers({ numbers }: { numbers: DeskTeamRecordView['numbers'] }) {
  const tiles = [
    ['Jobs done', String(numbers.jobsDone)],
    ['Picked up', `${numbers.pickedUp} of ${numbers.toldAbout}`],
    ['Given back', String(numbers.givenBack)],
    ['Happy', `${numbers.happy} of ${numbers.answered}`],
    ['Pay', pounds(numbers.payPence)],
  ] as const;
  return (
    <dl className="dtm-numbers" aria-label={`Last ${numbers.days} days`}>
      {tiles.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Record({
  partyId,
  start,
  now,
  home,
  capabilities,
  onJob,
  onCard,
}: Opens & DetailsProps & { start: Tab }) {
  const view = useRoute('deskTeamRecord', { partyId }, { refetchInterval: LIVE_REFRESH_MS });
  const [tab, setTab] = useState<Tab>(start);
  if (!view.data)
    return view.isError ? (
      <Failed what="this handyman" onRetry={() => void view.refetch()} />
    ) : (
      <Loading label="Loading this handyman" />
    );
  const { name, skills, district, numbers } = view.data;
  const first = firstName(name);
  const today = ukDay(now);
  return (
    <section aria-label={name} className="dtm-record">
      <header className="dtm-head">
        <span className="dtm-face" aria-hidden="true">
          {initials(name)}
        </span>
        <div>
          <h2>{name}</h2>
          <p>{joined(tradesWords(skills), district)}</p>
        </div>
        <span className="hb-mono">{`Last ${numbers.days} days`}</span>
      </header>
      <Numbers numbers={numbers} />
      <div className="dtm-tabs" role="tablist" aria-label="History">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={TABS.find(([key]) => key === tab)![1]}>
        {tab === 'now' && <NowTab partyId={partyId} first={first} now={now} onJob={onJob} onCard={onCard} />}
        {tab === 'jobs' && <JobsTab partyId={partyId} first={first} today={today} />}
        {tab === 'pickups' && <PickupsTab partyId={partyId} first={first} today={today} />}
        {tab === 'feedback' && <FeedbackTab partyId={partyId} first={first} today={today} />}
        {tab === 'pay' && <PayTab partyId={partyId} today={today} />}
        {tab === 'details' && (
          <Details partyId={partyId} first={first} now={now} home={home} capabilities={capabilities} />
        )}
      </div>
    </section>
  );
}

/** Someone who is not working: his details, and the way to start or restart him. */
function RestingRecord({ person, ...rest }: DetailsProps & { person: DeskHandyman }) {
  const first = firstName(person.name);
  return (
    <section aria-label={person.name} className="dtm-record">
      <header className="dtm-head">
        <span className="dtm-face" aria-hidden="true">
          {initials(person.name)}
        </span>
        <div>
          <h2>{person.name}</h2>
          <p>{joined(RESTING, tradesWords(person.skills))}</p>
        </div>
      </header>
      <Details first={first} {...rest} />
    </section>
  );
}

// ---------------------------------------------------------------- the view

type TeamPart = Extract<DeskPlace, { view: 'team' }>['part'];

export function DeskTeam({
  partyId,
  part = 'record',
  home,
  now,
  capabilities,
  onHandyman,
  onList,
  onJob,
  onCard,
}: Opens & {
  /** The handyman in the address; null on the list's own. */
  partyId: string | null;
  /** What the address asks for in the record's place. */
  part?: TeamPart;
  home: DeskHomeView | undefined;
  now: Date;
  capabilities: readonly Capability[];
  onHandyman: (partyId: string) => void;
  onList: () => void;
}) {
  const team = useRoute('deskTeamList', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const people = useRoute('deskHandymen');
  const narrow = useMediaQuery('(max-width: 899.98px)');
  const adding = part === 'new';
  const chosen = adding ? null : (partyId ?? (narrow ? null : (team.data?.handymen[0]?.partyId ?? null)));
  const working = new Set(team.data?.handymen.map((handyman) => handyman.partyId));
  const resting = (people.data?.people ?? []).filter((person) => !working.has(person.partyId));
  const list = team.data ? (
    <TeamList
      view={team.data}
      resting={resting}
      chosen={chosen}
      adding={adding}
      canAdd={routeOpenTo('deskAddHandyman', capabilities)}
      now={now}
      onHandyman={onHandyman}
      onJob={onJob}
    />
  ) : team.isError ? (
    <Failed what="the team" onRetry={() => void team.refetch()} />
  ) : (
    <Loading label="Loading the team" />
  );
  const details = { now, home, capabilities };
  const person = resting.find((each) => each.partyId === chosen);
  const main = adding ? (
    routeOpenTo('deskAddHandyman', capabilities) ? (
      <DeskHandymanNew />
    ) : (
      <p className="hb-empty">Only someone who manages the handymen can add one.</p>
    )
  ) : !chosen || !team.data ? null : part === 'days' ? (
    <section aria-label="Working days" className="dtm-days">
      <Link href={teamPath(chosen, 'details')} className="hb-btn dtm-back">
        Back to his details
      </Link>
      <DeskAvailability partyId={chosen} />
    </section>
  ) : working.has(chosen) ? (
    <Record
      key={`${chosen}:${part}`}
      partyId={chosen}
      start={part === 'details' ? 'details' : 'now'}
      onJob={onJob}
      onCard={onCard}
      {...details}
    />
  ) : person ? (
    <RestingRecord key={chosen} partyId={chosen} person={person} {...details} />
  ) : people.isPending ? (
    <Loading label="Loading this handyman" />
  ) : (
    <p className="hb-empty">There is no such handyman.</p>
  );
  if (!narrow)
    return (
      <div className="dtm">
        <div className="hb-rail dtm-list">{list}</div>
        <div className="dtm-main">{main}</div>
      </div>
    );
  return partyId || adding ? (
    <div className="dtm-phone">
      <button type="button" className="hb-btn dtm-back" onClick={onList}>
        All handymen
      </button>
      {main}
    </div>
  ) : (
    <div className="dtm-phone">{list}</div>
  );
}
