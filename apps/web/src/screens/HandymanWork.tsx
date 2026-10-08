/**
 * The handyman's work: everything that is his, in groups, each card opening the one job page. An
 * offer is a card like any other, with its pay and its clock in words; he answers it on the job.
 */
import type { AssignedJobCard, OfferCard } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { plural } from '../lib/format';
import { CardLink, Muted, PageTitle, Section } from '../ui/chrome';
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
      <CardLink href={jobHref(job.jobId)}>
        <div className="hs-row hs-sp">
          <h3 className="hs-big hs-trunc" title={job.title}>
            {job.title}
          </h3>
          <b className="hs-card-pay">{formatPence(offer.payPence)}</b>
        </div>
        {job.customerTimeframe && <p className="hs-tiny hs-mut">{job.customerTimeframe.label}</p>}
        <div className="hs-row hs-sp hs-tiny hs-mut">
          <span>
            {job.area}
            {offer.distanceMiles !== null &&
              `${job.area ? ', ' : ''}${plural(offer.distanceMiles, 'mile')} away`}
          </span>
          <span>{clockWords(offer, now)}</span>
        </div>
      </CardLink>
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
      <CardLink href={href}>
        <div>
          <h3 className="hs-big">{job.title}</h3>
          <p className="hs-tiny hs-mut">For {job.customerName}</p>
        </div>
        <JobFacts job={job} />
      </CardLink>
      {actions}
    </li>
  );
}

function AssignedList({
  title,
  about,
  none,
  jobs,
}: {
  title: string;
  about: string;
  none: string;
  jobs: AssignedJobCard[];
}) {
  return (
    <Section title={title} count={jobs.length} about={about}>
      {jobs.length ? (
        <ul className="hs-stack">
          {jobs.map((job) => (
            <AssignedRow key={job.jobId} job={job} />
          ))}
        </ul>
      ) : (
        <Muted>{none}</Muted>
      )}
    </Section>
  );
}

export function HandymanWork() {
  const work = useRoute('handymanWork', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const now = useNow(1_000);

  if (work.isPending) return <Loading label="Loading your work" />;
  if (work.isError) return <Failed what="your work" onRetry={() => void work.refetch()} />;
  const { offers, toApprove, quoted, booked } = work.data;
  const open = offers.filter((offer) => new Date(offer.expiresAt).getTime() > now.getTime());
  const expired = offers.length > open.length;
  const nothing = !open.length && !toApprove.length && !quoted.length && !booked.length;

  return (
    <div className="hs-stack">
      <PageTitle
        title="My work"
        about={
          open.length
            ? plural(open.length, 'new offer')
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
            <Section title="New offers" count={open.length} about="Open the job to accept or decline">
              <ul className="hs-stack">
                {open.map((offer) => (
                  <OfferRow key={offer.offerId} offer={offer} now={now} />
                ))}
              </ul>
            </Section>
          )}
          <AssignedList
            title="Quotes to check"
            about="The quote is yours to check"
            none="Nothing to approve."
            jobs={toApprove}
          />
          <AssignedList
            title="Booked"
            about="Accepted by the customer"
            none="Nothing booked yet."
            jobs={booked}
          />
          {quoted.length > 0 && (
            <AssignedList title="With the customer" about="Quoted, waiting for a yes" none="" jobs={quoted} />
          )}
        </>
      )}
    </div>
  );
}
