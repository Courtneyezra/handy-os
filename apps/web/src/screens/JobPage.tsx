/**
 * The handyman's one page for a job, at /jobs/:jobId, which is where the WhatsApp and push links
 * land. The state comes from the data: an open offer shows the offer; accepting it, or a draft
 * quote of his, shows the quote to check; anything else (booked, finished, or a viewer who is not
 * the handyman) is the job sheet, unchanged.
 */
import type { OfferCard, OfferRefusalReason } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { DropClaim } from './FeedPicks';
import { JobOffer, NoPhotoIcon, OfferSkeleton, type AcceptedJob } from './JobOffer';
import { JobSheet } from './JobSheet';
import { QuoteApproval } from './QuoteApproval';

/** What he is told when his answer to an offer is refused, by the reason the API gives (PRD 16). */
const CLOSED: Record<OfferRefusalReason, string> = {
  taken: 'Another handyman has taken this job.',
  expired: 'Your time to answer ran out, so it has gone to the next handyman.',
  closed: 'This offer has closed and gone to another handyman.',
};

/** The accepted job, pinned above the quote to check: photo (or the no-photo icon), title, his pay. */
function AcceptedHeader({ job }: { job: AcceptedJob }) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => card.current?.focus(), []);
  return (
    <div ref={card} tabIndex={-1} role="group" aria-label="Job accepted" className="hs-offer-pinned">
      <span className="hs-offer-pinned-thumb">
        {job.photoUrl ? <img src={job.photoUrl} alt="" /> : <NoPhotoIcon />}
      </span>
      <b title={job.title}>{job.title}</b>
      <span className="hs-offer-pinned-pay">{formatPence(job.payPence).replace(/\.00$/, '')}</span>
    </div>
  );
}

export function JobPage({
  jobId,
  backHref,
  handyman,
  canDecide = false,
}: {
  jobId: string;
  backHref: string;
  /** He may be offered work: the offer states are his. Anyone else gets the sheet. */
  handyman: boolean;
  /** Ben, who may take the customer's thread and mark the case scoped from the sheet. */
  canDecide?: boolean;
}) {
  const sheet = <JobSheet jobId={jobId} backHref={backHref} canDecide={canDecide} />;
  const [, navigate] = useLocation();
  const work = useRoute('handymanWork', undefined, {
    refetchInterval: LIVE_REFRESH_MS,
    enabled: handyman,
  });
  // A job he claimed from the Feed: he can give it back from here, with the same warning.
  const mine = useRoute('feedMine', undefined, { enabled: handyman });
  const claim = mine.data?.items.find(
    (item) => item.picks.jobId === jobId && item.picks.state === 'claimed' && item.picks.yourClaim,
  );
  const now = useNow(1_000);
  // Held here, not read off the work: the offer drops out of his work the moment it is answered.
  const [accepted, setAccepted] = useState<AcceptedJob | null>(null);
  // The offer he has just tapped Accept on: kept on screen while the confirmation plays over it,
  // though the refreshed work no longer lists it.
  const [held, setHeld] = useState<OfferCard | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [closed, setClosed] = useState<OfferRefusalReason | null>(null);

  const body = ((): ReactNode => {
    if (!handyman) return sheet;
    if (accepted)
      return (
        <>
          <AcceptedHeader job={accepted} />
          <QuoteApproval jobId={jobId} fallback={sheet} />
        </>
      );
    if (closed)
      return (
        <div className="hs-stack">
          <p role="alert">{CLOSED[closed]}</p>
          <Link href="/work" className="hs-tap">
            Back to my work
          </Link>
        </div>
      );
    const offerView = (offer: OfferCard) => (
      <JobOffer
        key={offer.offerId}
        offer={offer}
        now={now}
        onAccepted={(job) => {
          setHeld(null);
          setAccepted(job);
        }}
        onDeclined={() => navigate('/work')}
        onClosed={(reason) => setClosed(reason)}
        onHolding={(holding) => setHeld(holding ? offer : null)}
        onConfirmed={(title) => setAnnouncement(`Job accepted: ${title}`)}
      />
    );
    if (held) return offerView(held);
    // A cold open is nearly always the link in an offer notice: hold the offer's own layout.
    if (work.isPending) return <OfferSkeleton />;
    if (work.isError) return <QuoteApproval jobId={jobId} fallback={sheet} />;

    const offer = work.data.offers.find((candidate) => candidate.job.jobId === jobId);
    if (offer) {
      if (new Date(offer.expiresAt).getTime() <= now.getTime())
        return (
          <div className="hs-stack">
            <p role="status">This has gone to the next handyman.</p>
            <Link href="/work" className="hs-tap">
              Back to my work
            </Link>
          </div>
        );
      return offerView(offer);
    }
    return <QuoteApproval jobId={jobId} fallback={sheet} />;
  })();

  return (
    <>
      {/* One polite announcement, kept mounted across the offer and the next step. */}
      <p className="hs-sr" role="status" aria-live="polite">
        {announcement}
      </p>
      {body}
      {claim?.picks.yourClaim && (
        <div className="hs-stack hp-jobdrop">
          <DropClaim postId={claim.postId} dropBars={claim.picks.yourClaim.dropBars} />
        </div>
      )}
    </>
  );
}
