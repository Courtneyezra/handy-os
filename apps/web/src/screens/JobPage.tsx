/**
 * The handyman's one page for a job, at /jobs/:jobId, which is where the WhatsApp and push links
 * land. The state comes from the data: an open offer shows the offer; accepting it, or a draft
 * quote of his, shows the quote to check; anything else (booked, finished, or a viewer who is not
 * the handyman) is the job sheet, unchanged.
 */
import { OfferAccepted } from '@handy-os/ui';
import { useCallback, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { Loading } from '../ui/states';
import { JobOffer } from './JobOffer';
import { JobSheet } from './JobSheet';
import { QuoteApproval } from './QuoteApproval';

const CLOSED = 'This offer has closed and gone to another handyman.';

export function JobPage({
  jobId,
  backHref,
  handyman,
}: {
  jobId: string;
  backHref: string;
  /** He may be offered work: the offer states are his. Anyone else gets the sheet. */
  handyman: boolean;
}) {
  const sheet = <JobSheet jobId={jobId} backHref={backHref} />;
  const [, navigate] = useLocation();
  const work = useRoute('handymanWork', undefined, {
    refetchInterval: LIVE_REFRESH_MS,
    enabled: handyman,
  });
  const now = useNow(1_000);
  // Held here, not read off the work: the offer drops out of his work the moment it is answered.
  const [accepted, setAccepted] = useState(false);
  const [celebrating, setCelebrating] = useState<string | null>(null);
  const finishAcceptance = useCallback(() => {
    setCelebrating(null);
    setAccepted(true);
  }, []);
  const [closed, setClosed] = useState(false);

  if (!handyman) return sheet;
  if (celebrating !== null) return <OfferAccepted jobTitle={celebrating} onContinue={finishAcceptance} />;
  if (accepted) return <QuoteApproval jobId={jobId} fallback={sheet} />;
  if (closed)
    return (
      <div className="hs-stack">
        <p role="alert">{CLOSED}</p>
        <Link href="/work" className="hs-tap">
          Back to my work
        </Link>
      </div>
    );
  if (work.isPending) return <Loading label="Loading the job" />;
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
    return (
      <JobOffer
        key={offer.offerId}
        offer={offer}
        now={now}
        onAccepted={() => setCelebrating(offer.job.title)}
        onDeclined={() => navigate('/work')}
        onClosed={() => setClosed(true)}
      />
    );
  }
  return <QuoteApproval jobId={jobId} fallback={sheet} />;
}
