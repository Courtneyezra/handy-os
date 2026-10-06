/**
 * The handyman's list, built for a phone: what is offered to him, what is his to check, what is with
 * the customer, and what is booked. An offer, a quote that is out, and a booked job open the job's
 * sheet. A quote waiting for him opens the screen where he approves or edits it.
 */
import type { AssignedJobCard, OfferCard } from '@handy-os/contracts';
import { Navigation, Timer } from 'lucide-react';
import type { ReactNode } from 'react';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { plural, spanLabel, timeLabel } from '../lib/format';
import { Badge } from '../ui/badge';
import { CardLink, Section } from '../ui/card';
import { Fact } from '../ui/fact';
import { Empty, Failed, Loading } from '../ui/states';
import { Muted, PageTitle } from '../ui/text';
import { JobFacts } from './JobFacts';

export const jobHref = (jobId: string): string => `/jobs/${jobId}`;

export function OfferRow({ offer, now, actions }: { offer: OfferCard; now: Date; actions?: ReactNode }) {
  return (
    <li className="flex flex-col gap-2">
      <CardLink href={jobHref(offer.job.jobId)}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="amber">
            <Timer aria-hidden className="h-3.5 w-3.5" />
            Answer by {timeLabel(offer.expiresAt, now)}
          </Badge>
          <span className="text-xs text-slate-400">{spanLabel(now, new Date(offer.expiresAt))} left</span>
        </div>
        <h3 className="text-lg leading-snug font-bold text-white">{offer.job.title}</h3>
        <JobFacts job={offer.job} />
        {offer.distanceMiles !== null && (
          <Fact icon={Navigation}>About {plural(offer.distanceMiles, 'mile')} from you</Fact>
        )}
      </CardLink>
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
    <li className="flex flex-col gap-2">
      <CardLink href={href}>
        <div>
          <h3 className="text-lg leading-snug font-bold text-white">{job.title}</h3>
          <p className="text-sm text-slate-400">For {job.customerName}</p>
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
        <ul className="flex flex-col gap-3">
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
  const now = useNow();

  if (work.isPending) return <Loading label="Loading your work" />;
  if (work.isError) return <Failed what="your work" onRetry={() => void work.refetch()} />;
  const { offers, toApprove, quoted, booked } = work.data;
  // An offer that ran out since the list was read is no longer his to answer.
  const open = offers.filter((offer) => new Date(offer.expiresAt).getTime() > now.getTime());
  const nothing = !open.length && !toApprove.length && !quoted.length && !booked.length;

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-8">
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
              <ul className="flex flex-col gap-3">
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
