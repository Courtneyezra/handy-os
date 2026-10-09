/**
 * The handyman's work: everything that is his, in groups, each card opening the one job page. An
 * offer is a card like any other, with its pay and its clock in words; he answers it on the job.
 */
import type { AssignedJobCard, OfferCard } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { HandymanChip, OfferClock, OutlineIcon, WorkCard, WorkGroup } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { plural, workWords } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { JobFacts } from './JobFacts';
import { secondsLeft } from './JobOffer';

export const jobHref = (jobId: string): string => `/jobs/${jobId}`;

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
          <div className="hs-work-main">
            <h3 className="hs-work-title" title={job.title}>
              {job.title}
            </h3>
            <div className="hs-work-pay">
              <small>About</small>
              <b>{formatPence(offer.payPence)}</b>
              {job.estimatedMinutes !== null && (
                <span>· {workWords(job.estimatedMinutes).replace("'s work", '').replace("' work", '')}</span>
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
}: {
  job: AssignedJobCard;
  actions?: ReactNode;
  href?: string;
}) {
  return (
    <li className="hs-stack">
      <Link href={href} className="hs-work-link">
        <WorkCard>
          <div className="hs-work-main">
            <h3 className="hs-work-title">{job.title}</h3>
            <p className="hs-tiny hs-mut">For {job.customerName}</p>
            <JobFacts job={job} />
            {job.pay && (
              <p>
                Owed {formatPence(job.pay.owedPence)} · Paid {formatPence(job.pay.paidPence)}
              </p>
            )}
            {job.pay?.status === 'awaiting_sign_off' && (
              <Muted>Awaiting sign-off; tax is worked out then.</Muted>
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
}: {
  title: string;
  about: string;
  none: string;
  jobs: AssignedJobCard[];
}) {
  return (
    <WorkGroup title={title} count={jobs.length} hot={title === 'Quotes to check'}>
      {jobs.length ? (
        <ul className="hs-stack">
          {jobs.map((job) => (
            <AssignedRow key={job.jobId} job={job} />
          ))}
        </ul>
      ) : (
        <Muted>{none}</Muted>
      )}
    </WorkGroup>
  );
}

export function HandymanWork() {
  const work = useRoute('handymanWork', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow(1_000);

  if (work.isPending) return <Loading label="Loading your work" />;
  if (work.isError) return <Failed what="your work" onRetry={() => void work.refetch()} />;
  const { offers, toApprove, quoted, booked, completed = [] } = work.data;
  const open = offers.filter((offer) => new Date(offer.expiresAt).getTime() > now.getTime());
  const expired = offers.length > open.length;
  const nothing = !open.length && !toApprove.length && !quoted.length && !booked.length && !completed.length;

  return (
    <div className="hs-stack">
      <PageTitle
        title="My work"
        about={
          open.length + toApprove.length
            ? `${open.length + toApprove.length} need you`
            : expired
              ? 'That offer has moved on.'
              : 'No offers waiting.'
        }
      />
      {expired && <p role="status">This has gone to the next handyman.</p>}
      {nothing ? (
        <Empty title="Nothing waiting">
          Nothing is waiting.{' '}
          <Link href="/day">
            <b>My day</b>
          </Link>
        </Empty>
      ) : (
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
          />
          {quoted.length > 0 && (
            <AssignedList title="With the customer" about="Quoted, waiting for a yes" none="" jobs={quoted} />
          )}
          <AssignedList
            title="Booked"
            about="Accepted by the customer"
            none="Nothing booked yet."
            jobs={booked}
          />
          {completed.length > 0 && (
            <AssignedList title="Finished work" about="Your pay on each job" none="" jobs={completed} />
          )}
        </>
      )}
    </div>
  );
}
