/**
 * The handyman's one page for a job, at /jobs/:jobId, which is where the WhatsApp and push links
 * land. A handyman sees the quote to check when he has a draft of his, else the job sheet; anyone
 * else (or a viewer who is not the handyman) is the job sheet, unchanged. A job he claimed from the
 * Feed, or that a payment booked him, carries a way to give it back at the bottom.
 */
import { useRoute } from '../api/hooks';
import { DropClaim } from './FeedPicks';
import { JobSheet } from './JobSheet';
import { QuoteApproval } from './QuoteApproval';

export function JobPage({
  jobId,
  backHref,
  handyman,
  canDecide = false,
}: {
  jobId: string;
  backHref: string;
  /** He is the job's handyman: the quote to check is his. Anyone else gets the sheet. */
  handyman: boolean;
  /** Ben, who may take the customer's thread and mark the case scoped from the sheet. */
  canDecide?: boolean;
}) {
  const sheet = <JobSheet jobId={jobId} backHref={backHref} canDecide={canDecide} />;
  // A job he holds from the Feed: he can give it back from here, with the same warning.
  const mine = useRoute('feedMine', undefined, { enabled: handyman });
  const claim = mine.data?.items.find(
    (item) => item.picks.jobId === jobId && item.picks.state === 'claimed' && item.picks.yourClaim,
  );
  const body = handyman ? <QuoteApproval jobId={jobId} fallback={sheet} /> : sheet;

  return (
    <>
      {body}
      {claim?.picks.yourClaim && (
        <div className="hs-stack hp-jobdrop">
          <DropClaim postId={claim.postId} claim={claim.picks.yourClaim} />
        </div>
      )}
    </>
  );
}
