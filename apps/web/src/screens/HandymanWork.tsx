/**
 * The handyman's list, built for a phone: what is offered to him, what is his to check, what is with
 * the customer, and what is booked. An offer, a quote that is out, and a booked job open the job's
 * sheet. A quote waiting for him opens the screen where he approves or edits it.
 */
import type { AssignedJobCard, OfferCard } from '@handy-os/contracts';
import { OfferClock } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { plural } from '../lib/format';
import { CardLink, Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { JobFacts } from './JobFacts';

export const jobHref = (jobId: string): string => `/jobs/${jobId}`;

export function OfferRow({ offer, now, actions }: { offer: OfferCard; now: Date; actions?: ReactNode }) {
  const elapsed = offer.paused ? 0 : (now.getTime() - new Date(offer.clockAt).getTime()) / 1000;
  return (
    <li className="hs-stack">
      {/* The offer clock is drawn for a dark surface, as the design system shows it. */}
      <div className="hs-dark">
        <CardLink href={jobHref(offer.job.jobId)}>
          <OfferClock
            seconds={Math.max(0, offer.workingSecondsLeft - elapsed)}
            total={offer.workingSecondsTotal}
            paused={offer.paused}
          />
          <h3 className="hs-big">{offer.job.title}</h3>
          <JobFacts job={offer.job} />
          {offer.distanceMiles !== null && <p>About {plural(offer.distanceMiles, 'mile')} from you</p>}
        </CardLink>
      </div>
      {actions}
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
  hrefFor = (job) => jobHref(job.jobId),
}: {
  title: string;
  about: string;
  none: string;
  jobs: AssignedJobCard[];
  hrefFor?: (job: AssignedJobCard) => string;
}) {
  return (
    <Section title={title} count={jobs.length} about={about}>
      {jobs.length ? (
        <ul className="hs-stack">
          {jobs.map((job) => (
            <AssignedRow key={job.jobId} job={job} href={hrefFor(job)} />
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
  // An offer that ran out since the list was read is no longer his to answer.
  const open = offers.filter((offer) => new Date(offer.expiresAt).getTime() > now.getTime());
  const nothing = !open.length && !toApprove.length && !quoted.length && !booked.length;

  return (
    <div className="hs-stack">
      <PageTitle
        title="My work"
        about={
          open.length ? `${plural(open.length, 'offer')} waiting for your answer.` : 'No offers waiting.'
        }
      />
      {nothing ? (
        <Empty title="Nothing here yet">Offers and your jobs show here as soon as there are any.</Empty>
      ) : (
        <>
          <Section title="Offers" count={open.length} about="Yours to take or leave">
            {open.length ? (
              <ul className="hs-stack">
                {open.map((offer) => (
                  <OfferRow key={offer.offerId} offer={offer} now={now} />
                ))}
              </ul>
            ) : (
              <Muted>No offers right now.</Muted>
            )}
          </Section>
          <AssignedList
            title="To approve"
            about="The quote is yours to check"
            none="Nothing to approve."
            jobs={toApprove}
            hrefFor={(job) => `/jobs/${job.jobId}/quote`}
          />
          <AssignedList title="Quoted" about="With the customer" none="No quotes out." jobs={quoted} />
          <AssignedList
            title="Booked"
            about="Accepted by the customer"
            none="Nothing booked yet."
            jobs={booked}
          />
        </>
      )}
    </div>
  );
}
