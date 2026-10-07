/**
 * The handyman's home. One open offer fills the screen: the working-hours clock, his pay, and
 * accept or decline. Decline is always there and is never the primary button. With no offer, he
 * sees what is already his, and the way into his day.
 */
import type { AssignedJobCard, OfferCard } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, OfferClock } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, offerClosed, useOfferAnswer, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { plural } from '../lib/format';
import { CardLink, Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { JobFacts } from './JobFacts';

export const jobHref = (jobId: string): string => `/jobs/${jobId}`;

function secondsLeft(offer: OfferCard, now: Date): number {
  const elapsed = offer.paused ? 0 : (now.getTime() - new Date(offer.clockAt).getTime()) / 1000;
  return Math.max(0, offer.workingSecondsLeft - elapsed);
}

const CLOSED = 'This offer has closed and gone to another handyman.';

export function OfferScreen({
  offer,
  now,
  count,
  setClosed,
}: {
  offer: OfferCard;
  now: Date;
  count: number;
  setClosed: (closed: boolean) => void;
}) {
  const answer = useOfferAnswer(() => setClosed(true));
  const [, navigate] = useLocation();
  const expired = new Date(offer.expiresAt).getTime() <= now.getTime();
  const respond = (response: 'accepted' | 'declined') => {
    if (answer.isPending || expired) return;
    setClosed(false);
    answer.mutate(
      { offerId: offer.offerId, response },
      {
        onSuccess: (result) => {
          if (result.response !== 'accepted') return;
          navigate(offer.payPence === null ? jobHref(result.jobId) : `/jobs/${result.jobId}/quote`);
        },
      },
    );
  };

  return (
    <section aria-label="New job offer" className="hs-int hs-dark hs-body">
      <div className="hs-row hs-sp">
        <p className="hs-ey">New job offer</p>
        {count > 1 && <p className="hs-tiny hs-mut">1 of {count}</p>}
      </div>
      <OfferClock seconds={secondsLeft(offer, now)} total={offer.workingSecondsTotal} paused={offer.paused} />
      <h1 className="hs-big">{offer.job.title}</h1>
      <JobFacts job={offer.job} />
      {offer.distanceMiles !== null && <p>About {plural(offer.distanceMiles, 'mile')} from you</p>}
      {offer.payPence !== null && (
        <p className="hs-big">
          You earn <b>{formatPence(offer.payPence)}</b>
        </p>
      )}
      <p>Materials you buy are paid back against a receipt.</p>
      {offer.payPence === null && <p>You check what you earn next.</p>}
      <p className="hs-tiny">You check the time and the materials after you accept. Paid after sign-off.</p>
      <p>
        <Link href="/day">See how it fits your day</Link>
      </p>
      {expired ? (
        <p role="status">This has gone to the next handyman.</p>
      ) : (
        <div className="hs-row">
          <Button variant="ghost" onClick={() => respond('declined')} busy={answer.isPending}>
            Decline
          </Button>
          <Button variant="amber" onClick={() => respond('accepted')} busy={answer.isPending}>
            Accept job
          </Button>
        </div>
      )}
      {answer.isError && !offerClosed(answer.error) && (
        <p role="alert">Accept or decline did not go through. The offer is still yours. Try again.</p>
      )}
    </section>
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
  // Held here, not on the offer screen: the refused offer drops out of his work and takes its screen with it.
  const [closed, setClosed] = useState(false);
  const closedAlert = closed && <p role="alert">{CLOSED}</p>;

  if (work.isPending) return <Loading label="Loading your work" />;
  if (work.isError) return <Failed what="your work" onRetry={() => void work.refetch()} />;
  const { offers, toApprove, quoted, booked } = work.data;
  const open = offers.filter((offer) => new Date(offer.expiresAt).getTime() > now.getTime());
  const [current] = open;
  if (current) {
    return (
      <div className="hs-stack">
        {closedAlert}
        <OfferScreen
          key={current.offerId}
          offer={current}
          now={now}
          count={open.length}
          setClosed={setClosed}
        />
      </div>
    );
  }

  const expired = offers.length > 0;
  const nothing = !toApprove.length && !quoted.length && !booked.length;

  return (
    <div className="hs-stack">
      <PageTitle title="My work" about={expired ? 'That offer has moved on.' : 'No offers waiting.'} />
      {closedAlert}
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
          <AssignedList
            title="Booked"
            about="Accepted by the customer"
            none="Nothing booked yet."
            jobs={booked}
          />
          <AssignedList
            title="To approve"
            about="The quote is yours to check"
            none="Nothing to approve."
            jobs={toApprove}
            hrefFor={(job) => `/jobs/${job.jobId}/quote`}
          />
          <AssignedList title="Quoted" about="With the customer" none="No quotes out." jobs={quoted} />
        </>
      )}
    </div>
  );
}
