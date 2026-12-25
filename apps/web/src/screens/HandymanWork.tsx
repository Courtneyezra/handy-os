/**
 * The handyman's work: everything that is his, one list at a time. Two tabs that never move: Booked
 * and Waiting (what is with someone else). Every job is the same card, and each opens the one job
 * page; a home visit opens its checklist. Nothing here asks him to price or approve a quote.
 */
import type { AssignedJobCard, HandymanVisitCard } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { OutlineIcon, WorkCard, WorkGroup } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { Muted } from '../ui/chrome';
import { WorkSkeleton } from '../ui/skeleton';
import { Empty, Failed } from '../ui/states';
import { CategoryIcon } from '../quote/CategoryIcon';
import { dayWords } from '../lib/format';
import { ukDayOf } from '../quote/format';
import { visitsOf, WeekStrip, type Visit } from './WeekStrip';

export const jobHref = (jobId: string): string => `/jobs/${jobId}`;

/** A job's photo, or the job icon in the same square when the customer sent none. */
function Thumb({ url }: { url?: string | null | undefined }) {
  return url ? (
    <img className="hs-work-thumb" src={url} alt="" />
  ) : (
    <span className="hs-work-thumb hs-work-icon" aria-hidden="true">
      <CategoryIcon className="hs-work-icon-svg" />
    </span>
  );
}

const todayUK = (): string => ukDayOf(new Date());

/** The visit a booked card speaks of: today's, else the next one ahead, else the booking. */
function visitToShow(job: AssignedJobCard, today: string): Visit | undefined {
  const visits = visitsOf(job);
  return (
    visits.find((visit) => visit.days.includes(today)) ??
    visits.find((visit) => visit.days.at(-1)! >= today) ??
    visits[0]
  );
}

export function AssignedRow({
  job,
  actions,
  href = jobHref(job.jobId),
  state,
}: {
  job: AssignedJobCard;
  actions?: ReactNode;
  href?: string;
  state?: 'customer' | 'booked' | 'verifying' | 'completed' | 'desk';
}) {
  const today = todayUK();
  const visit = visitToShow(job, today);
  const isToday = visit?.days.includes(today) ?? false;
  const displayDay = isToday ? today : visit?.days[0];
  return (
    <li className="hs-stack">
      <Link href={href} className="hs-work-link">
        <WorkCard>
          {state === 'booked' && displayDay ? (
            <span className={`hs-work-date${isToday ? ' today' : ''}`} aria-label={displayDay}>
              <b>
                {isToday
                  ? 'Today'
                  : new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(
                      new Date(`${displayDay}T12:00:00Z`),
                    )}
              </b>
              <span>{new Date(`${displayDay}T12:00:00Z`).getUTCDate()}</span>
            </span>
          ) : (
            <Thumb url={job.thumbnailUrl} />
          )}
          <div className="hs-work-main">
            <h3 className="hs-work-title">{job.title}</h3>
            {state === 'desk' && (
              <p className="hs-tiny hs-mut">
                {job.quoteAttention === 'held'
                  ? 'Ben is checking a change. The customer does not have it yet.'
                  : job.quoteAttention === 'pricing'
                    ? 'Handy is pricing this. The customer does not have it yet.'
                    : 'Approved · customer link not sent. Handy needs to send the link.'}
              </p>
            )}
            {state === 'customer' &&
              (job.pay?.approvedPayPence !== null && job.pay?.approvedPayPence !== undefined ? (
                <p className="hs-tiny hs-mut">
                  Quote sent · about {formatPence(job.pay.approvedPayPence)} for you
                </p>
              ) : (
                <p className="hs-tiny hs-mut">Quote sent</p>
              ))}
            {state === 'booked' && (
              <p className="hs-tiny hs-mut">
                {visit?.slot === 'am'
                  ? 'Morning'
                  : visit?.slot === 'pm'
                    ? 'Afternoon'
                    : visit?.slot === 'full_day'
                      ? 'All day'
                      : visit?.slot === 'evening'
                        ? 'Evening'
                        : 'Booking time to be confirmed'}
                {job.area ? ` · ${job.area}` : ''}
              </p>
            )}
            {job.agreedOn && <p className="hs-tiny hs-mut">Agreed {dayWords(new Date(job.agreedOn))}</p>}
            {(state === 'booked' || state === 'verifying' || state === 'completed') &&
              job.pay &&
              (job.pay.owedPence > 0 || job.pay.paidPence > 0) && (
                <p>
                  Owed {formatPence(job.pay.owedPence)} · Paid {formatPence(job.pay.paidPence)}
                </p>
              )}
            {state === 'booked' &&
              job.pay?.approvedPayPence !== null &&
              job.pay?.approvedPayPence !== undefined && (
                <p className="hs-work-status good">About {formatPence(job.pay.approvedPayPence)}</p>
              )}
            {state === 'verifying' && <p className="hs-work-status good">Done · payment being checked</p>}
            {job.pay && job.pay.materialsPence > 0 && (
              <p className="hs-tiny hs-mut">Materials {formatPence(job.pay.materialsPence)}</p>
            )}
            {job.pay?.paidOn && <Muted>Paid on {job.pay.paidOn}</Muted>}
            {job.pay?.status === 'awaiting_sign_off' && (
              <Muted>Awaiting payout approval; tax is worked out then.</Muted>
            )}
          </div>
          <OutlineIcon>
            <path d="M9 6l6 6-6 6" />
          </OutlineIcon>
        </WorkCard>
      </Link>
      {actions}
    </li>
  );
}

function AssignedList({
  title,
  none,
  jobs,
  state,
}: {
  title: string;
  about: string;
  none: string;
  jobs: AssignedJobCard[];
  state?: 'customer' | 'booked' | 'verifying' | 'completed' | 'desk';
}) {
  return (
    <WorkGroup title={title} count={jobs.length}>
      {jobs.length ? (
        <ul className="hs-stack">
          {jobs.map((job) => (
            <AssignedRow key={job.jobId} job={job} state={state} />
          ))}
        </ul>
      ) : (
        <Muted>{none}</Muted>
      )}
    </WorkGroup>
  );
}

function VisitList({ title, visits }: { title: string; visits: readonly HandymanVisitCard[] }) {
  const today = todayUK();
  return (
    <WorkGroup title={title} count={visits.length}>
      <ul className="hs-stack">
        {visits.map((visit) => (
          <li key={visit.visitId}>
            <Link href={`/visits/${visit.visitId}`} className="hs-work-link">
              <WorkCard>
                <span className={`hs-work-date${visit.day === today ? ' today' : ''}`} aria-label={visit.day}>
                  <b>
                    {visit.day === today
                      ? 'Today'
                      : new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(
                          new Date(`${visit.day}T12:00:00Z`),
                        )}
                  </b>
                  <span>{new Date(`${visit.day}T12:00:00Z`).getUTCDate()}</span>
                </span>
                <div className="hs-work-main">
                  <h3 className="hs-work-title">Home visit</h3>
                  <p className="hs-tiny hs-mut hs-balance">
                    {visit.slot === 'am' ? 'Morning' : 'Afternoon'} · {visit.address}
                  </p>
                  <p className="hs-tiny">Pays {formatPence(visit.payPence)}</p>
                </div>
                <OutlineIcon>
                  <path d="M9 6l6 6-6 6" />
                </OutlineIcon>
              </WorkCard>
            </Link>
          </li>
        ))}
      </ul>
    </WorkGroup>
  );
}

const TABS = [
  { id: 'booked', label: 'Booked' },
  { id: 'waiting', label: 'Waiting' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export function HandymanWork() {
  const [location, navigate] = useLocation();
  const asked = new URLSearchParams(useSearch()).get('tab');
  const tab: TabId = TABS.find((item) => item.id === asked)?.id ?? 'booked';
  const work = useRoute('handymanWork', undefined, { refetchInterval: LIVE_REFRESH_MS });
  if (work.isPending) return <WorkSkeleton />;
  if (work.isError) return <Failed what="your work" onRetry={() => void work.refetch()} />;
  const { quoted, booked, verifying = [], completed = [], withDesk = [], visits = [] } = work.data;
  const toDo = visits.filter((visit) => !visit.finished);
  const checked = visits.filter((visit) => visit.finished);
  const nextDay = (job: AssignedJobCard) => visitToShow(job, todayUK())?.days[0] ?? '9999-12-31';
  const sortedBooked = [...booked].sort((a, b) => nextDay(a).localeCompare(nextDay(b)));
  const todayBooking = sortedBooked.find((job) =>
    visitsOf(job).some((visit) => visit.days.includes(todayUK())),
  );
  const counts: Record<TabId, number> = {
    waiting: quoted.length + withDesk.length + verifying.length,
    booked: booked.length + toDo.length,
  };
  const nothing =
    !quoted.length &&
    !booked.length &&
    !verifying.length &&
    !completed.length &&
    !withDesk.length &&
    !visits.length;

  return (
    <div className="hs-stack">
      {/* No visible title: the week strip and the tabs are the page. Screen readers keep both lines. */}
      <header className="hs-sr">
        <h1>My work</h1>
        <p>{todayBooking ? `Today, ${todayBooking.title.toLowerCase()}` : 'Nothing booked today.'}</p>
      </header>
      <WeekStrip today={todayUK()} booked={booked} done={[...verifying, ...completed]} checks={visits} />
      <div className="hs-work-tabs" role="tablist" aria-label="My work">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() =>
              navigate(item.id === 'booked' ? location : `${location}?tab=${item.id}`, { replace: true })
            }
          >
            {item.label}
            <span>{counts[item.id]}</span>
          </button>
        ))}
      </div>
      {nothing ? (
        <Empty title="Nothing waiting">
          Nothing is waiting.{' '}
          <Link href="/day">
            <b>My day</b>
          </Link>
        </Empty>
      ) : (
        <div role="tabpanel" aria-label={TABS.find((item) => item.id === tab)?.label} className="hs-stack">
          {tab === 'waiting' && (
            <>
              {quoted.length > 0 && (
                <AssignedList
                  title="With the customer"
                  about="Quoted, waiting for a yes"
                  none=""
                  jobs={quoted}
                  state="customer"
                />
              )}
              {withDesk.length > 0 && (
                <AssignedList
                  title="With Handy"
                  about="The desk checks or sends these quotes"
                  none=""
                  jobs={withDesk}
                  state="desk"
                />
              )}
              {verifying.length > 0 && (
                <AssignedList
                  title="Done · being paid"
                  about="Finished work awaiting sign-off"
                  none=""
                  jobs={verifying}
                  state="verifying"
                />
              )}
              {counts.waiting === 0 && <Muted>Nothing waiting on anyone.</Muted>}
            </>
          )}
          {tab === 'booked' && (
            <>
              {toDo.length > 0 && <VisitList title="Home visits" visits={toDo} />}
              {/* A visit is booked work too: "nothing booked" under one would contradict the tab's count. */}
              {(sortedBooked.length > 0 || toDo.length === 0) && (
                <AssignedList
                  title="Booked"
                  about="Accepted by the customer"
                  none="Nothing booked yet."
                  jobs={sortedBooked}
                  state="booked"
                />
              )}
              {completed.length > 0 && (
                <AssignedList
                  title="Finished work"
                  about="Your pay on each job"
                  none=""
                  jobs={completed}
                  state="completed"
                />
              )}
              {checked.length > 0 && <VisitList title="Finished home visits" visits={checked} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}
