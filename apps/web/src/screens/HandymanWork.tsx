/**
 * The handyman's work: everything that is his, one list at a time. Three tabs that never move: To do
 * (what needs him), Waiting (what is with someone else) and Booked. Every job is the same card, and
 * each opens the one job page. An offer is a card like any other, with its pay and its clock in
 * words; he answers it on the job.
 */
import type { AssignedJobCard, OfferCard } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { HandymanChip, OfferClock, OutlineIcon, WorkCard, WorkGroup } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { onSiteWords, plural } from '../lib/format';
import { Muted } from '../ui/chrome';
import { WorkSkeleton } from '../ui/skeleton';
import { Empty, Failed } from '../ui/states';
import { CategoryIcon } from '../quote/CategoryIcon';
import { ukDayOf } from '../quote/format';
import { secondsLeft } from './JobOffer';
import { QuoteWorkNotice } from './QuoteSent';
import { WeekStrip } from './WeekStrip';

export const jobHref = (jobId: string): string => `/jobs/${jobId}`;

/**
 * A quote drafted for him to check, as his home shows it and as the customer's card in Messages
 * opens it: who it is for, how many jobs, where, and what he would earn. Never the customer's price.
 */
export function DraftedQuoteCard({ job }: { job: AssignedJobCard }) {
  const draft = job.quoteDraft;
  const about = [
    job.customerName,
    draft && draft.lineCount > 1 ? plural(draft.lineCount, 'job') : null,
    job.area,
  ].filter(Boolean);
  return (
    <Link href={jobHref(job.jobId)} className="hs-work-link">
      <WorkCard>
        <Thumb url={job.thumbnailUrl} />
        <div className="hs-work-main">
          <h3 className="hs-work-title" title={job.title}>
            {job.title}
          </h3>
          <p className="hs-tiny hs-mut">{about.join(' · ')}</p>
          <p className="hs-work-status good">
            {draft ? `You'd earn ${formatPence(draft.payPence)}` : 'Ready for your check'}
          </p>
        </div>
        <OutlineIcon>
          <path d="M9 6l6 6-6 6" />
        </OutlineIcon>
      </WorkCard>
    </Link>
  );
}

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

/** The clock as words: "24 min left", or that it waits for the morning. No ring, no movement. */
export function clockWords(offer: OfferCard, now: Date): string {
  if (offer.paused) return 'Paused until 8am';
  return `${Math.max(1, Math.ceil(secondsLeft(offer, now) / 60))} min left`;
}

function OfferRow({ offer, now }: { offer: OfferCard; now: Date }) {
  const { job } = offer;
  return (
    <li className="hs-stack">
      <Link href={jobHref(job.jobId)} className="hs-work-link">
        <WorkCard offer>
          <Thumb url={job.thumbnailUrl} />
          <div className="hs-work-main">
            <h3 className="hs-work-title" title={job.title}>
              {job.title}
            </h3>
            <div className="hs-work-pay">
              <small>About</small>
              <b>{formatPence(offer.payPence)}</b>
              {(offer.payMinutes ?? job.estimatedMinutes) !== null && (
                <span>· {onSiteWords(offer.payMinutes ?? job.estimatedMinutes ?? 0)}</span>
              )}
            </div>
            {job.customerTimeframe && <p className="hs-tiny hs-mut">{job.customerTimeframe.label}</p>}
            <p className="hs-tiny hs-mut">
              {[job.area, offer.distanceMiles !== null ? `${plural(offer.distanceMiles, 'mile')} away` : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          {offer.paused ? (
            <HandymanChip>{clockWords(offer, now)}</HandymanChip>
          ) : (
            <OfferClock
              className="hs-clock-compact hs-clock-small"
              seconds={secondsLeft(offer, now)}
              total={offer.workingSecondsTotal}
            />
          )}
        </WorkCard>
      </Link>
    </li>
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
  state?: 'check' | 'customer' | 'booked' | 'verifying' | 'completed' | 'desk';
}) {
  const today = todayUK();
  const isToday = job.bookingDays?.includes(today) ?? false;
  const displayDay = isToday ? today : job.bookingDay;
  return (
    <li className="hs-stack">
      <Link href={state === 'desk' ? `/jobs/${job.jobId}/quote` : href} className="hs-work-link">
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
                  : 'Approved · customer link not sent. Handy needs to send the link.'}
              </p>
            )}
            {state === 'check' && <p className="hs-tiny hs-mut">Ready for your check</p>}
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
                {job.bookingSlot === 'am'
                  ? 'Morning'
                  : job.bookingSlot === 'pm'
                    ? 'Afternoon'
                    : job.bookingSlot === 'full_day'
                      ? 'All day'
                      : 'Booking time to be confirmed'}
                {job.area ? ` · ${job.area}` : ''}
              </p>
            )}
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
  state?: 'check' | 'customer' | 'booked' | 'verifying' | 'completed' | 'desk';
}) {
  return (
    <WorkGroup title={title} count={jobs.length} hot={title === 'Quotes to check'}>
      {jobs.length ? (
        <ul className="hs-stack">
          {jobs.map((job) =>
            state === 'check' ? (
              <li key={job.jobId}>
                <DraftedQuoteCard job={job} />
              </li>
            ) : (
              <AssignedRow key={job.jobId} job={job} state={state} />
            ),
          )}
        </ul>
      ) : (
        <Muted>{none}</Muted>
      )}
    </WorkGroup>
  );
}

const TABS = [
  { id: 'todo', label: 'To do' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'booked', label: 'Booked' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export function HandymanWork() {
  const [location, navigate] = useLocation();
  const asked = new URLSearchParams(useSearch()).get('tab');
  const tab: TabId = TABS.find((item) => item.id === asked)?.id ?? 'todo';
  const work = useRoute('handymanWork', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow(1_000);

  if (work.isPending) return <WorkSkeleton />;
  if (work.isError) return <Failed what="your work" onRetry={() => void work.refetch()} />;
  const { offers, toApprove, quoted, booked, verifying = [], completed = [], withDesk = [] } = work.data;
  const open = offers.filter((offer) => new Date(offer.expiresAt).getTime() > now.getTime());
  const expired = offers.length > open.length;
  const sortedBooked = [...booked].sort((a, b) =>
    (a.bookingDay ?? '9999-12-31').localeCompare(b.bookingDay ?? '9999-12-31'),
  );
  const todayBooking = sortedBooked.find((job) => job.bookingDays?.includes(todayUK()));
  const needYou = open.length + toApprove.length;
  const counts: Record<TabId, number> = {
    todo: needYou,
    waiting: quoted.length + withDesk.length + verifying.length,
    booked: booked.length,
  };
  const nothing =
    !open.length &&
    !toApprove.length &&
    !quoted.length &&
    !booked.length &&
    !verifying.length &&
    !completed.length &&
    !withDesk.length;

  return (
    <div className="hs-stack">
      {/* No visible title: the week strip and the tabs are the page. Screen readers keep both lines. */}
      <header className="hs-sr">
        <h1>My work</h1>
        <p>
          {`${
            needYou ? `${needYou} need you` : expired ? 'That offer has moved on.' : 'No offers waiting.'
          }${todayBooking ? ` · today, ${todayBooking.title.toLowerCase()}` : ''}`}
        </p>
      </header>
      <QuoteWorkNotice quotedJobIds={quoted.map((job) => job.jobId)} />
      {expired && <p role="status">This has gone to the next handyman.</p>}
      <WeekStrip today={todayUK()} booked={booked} done={[...verifying, ...completed]} />
      <div className="hs-work-tabs" role="tablist" aria-label="My work">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() =>
              navigate(item.id === 'todo' ? location : `${location}?tab=${item.id}`, { replace: true })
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
          {tab === 'todo' && (
            <>
              {open.length > 0 && (
                <WorkGroup title="New offers" count={open.length} hot>
                  <ul className="hs-stack">
                    {open.map((offer) => (
                      <OfferRow key={offer.offerId} offer={offer} now={now} />
                    ))}
                  </ul>
                </WorkGroup>
              )}
              <AssignedList
                title="Quotes to check"
                about="The quote is yours to check"
                none="Nothing to approve."
                jobs={toApprove}
                state="check"
              />
            </>
          )}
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
              <AssignedList
                title="Booked"
                about="Accepted by the customer"
                none="Nothing booked yet."
                jobs={sortedBooked}
                state="booked"
              />
              {completed.length > 0 && (
                <AssignedList
                  title="Finished work"
                  about="Your pay on each job"
                  none=""
                  jobs={completed}
                  state="completed"
                />
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
