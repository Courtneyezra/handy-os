/**
 * "Cancel this job": Ben cancels a job we cannot do, before its work starts. One press frees the
 * handyman's day, closes the job as cancelled, texts the customer, tells the handyman, and refunds
 * what the customer paid and has not had back to the card they paid with, at once, as the Handy
 * Guarantee promises.
 *
 * Nothing is decided here: the rule and the amount are the API's, and the words below only repeat
 * them. A refund the payment provider does not confirm stays on Ben's list as a refund card.
 */
import type { ApiRouteKey, CancelJobRefund, JobCancelView } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, Card } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost } from '../api/hooks';
import { Muted, Section } from '../ui/chrome';

/** What the cancel did with the money, as Ben is told. */
const DONE: Record<CancelJobRefund, (pence: number) => string> = {
  refunded: (pence) => `Cancelled. ${formatPence(pence)} is refunded to the customer's card.`,
  on_your_list: (pence) =>
    `Cancelled, but the payment provider has not confirmed the refund of ${formatPence(pence)}. It is on your list, with the reason.`,
  already_refunded: () =>
    'Cancelled. What the customer paid had already been refunded, so there is nothing more to refund.',
  nothing_paid: () => 'Cancelled. Nothing had been paid, so there is nothing to refund.',
};

/** What cancelling gives back, said in full: everything paid, the rest of it, or nothing and why. */
function refundWords(cancel: JobCancelView, when: 'confirm' | 'offer'): string {
  const amount = formatPence(cancel.refundPence);
  if (when === 'confirm') {
    if (cancel.refundPence)
      return cancel.refundedPence
        ? `The rest of what the customer paid, ${amount}, is refunded at once to the card they paid with. ${formatPence(cancel.refundedPence)} was refunded before.`
        : `Everything the customer paid, ${amount}, is refunded at once to the card they paid with.`;
    return cancel.refundedPence
      ? 'What the customer paid has already been refunded, so nothing more is refunded.'
      : 'Nothing has been paid, so nothing is refunded.';
  }
  if (cancel.refundPence)
    return cancel.refundedPence
      ? `The customer gets back the rest of what they paid, ${amount}, as the Handy Guarantee promises.`
      : `The customer gets back everything they paid, ${amount}, as the Handy Guarantee promises.`;
  return cancel.refundedPence
    ? 'What the customer paid has already been refunded.'
    : 'The customer has paid nothing yet.';
}

/** Why the cancel was refused, by the API's word. Nothing changed. */
const REFUSED: Record<string, string> = {
  not_cancellable: 'It can no longer be cancelled here: the work has started, or the job is over.',
  notices_not_configured: 'Messages are not set up here, so the customer could not be told. Nothing changed.',
  payments_not_configured: 'Card refunds are not set up here, so nothing could be refunded. Nothing changed.',
};

export function CancelJob({
  jobId,
  cancel,
  handymanName,
  changes = ['jobSheet', 'deskExceptions', 'deskJobs'],
}: {
  jobId: string;
  /** What cancelling would give back; null once the job can no longer be cancelled. */
  cancel: JobCancelView | null;
  /** Who holds the job now; null when nobody does. */
  handymanName: string | null;
  /** The reads to refresh once it is cancelled. */
  changes?: readonly ApiRouteKey[];
}) {
  const post = usePost('deskCancelJob', { jobId }, changes);
  const [asking, setAsking] = useState(false);
  // Once cancelled, the job page no longer offers it: the answer stays until Ben leaves the page.
  if (!cancel && post.isIdle) return null;
  const refused = post.isError
    ? (REFUSED[refusalOf(post.error) ?? ''] ?? 'That did not go through. Try again.')
    : null;
  const confirm = () => {
    if (post.isPending) return;
    post.mutate({}, { onSettled: () => setAsking(false) });
  };

  return (
    <Section title="Cancel this job">
      <Card className="hs-stack">
        {post.isSuccess ? (
          <>
            <p role="status">{DONE[post.data.refund](post.data.refundPence)}</p>
            <Muted>
              The customer is texted and the handyman told. A message that cannot go comes to your list.
            </Muted>
          </>
        ) : asking && cancel ? (
          <div className="hs-stack" role="group" aria-label="Confirm the cancel">
            <ul className="hs-stack">
              <li>The job is closed as cancelled. This cannot be undone.</li>
              <li>
                {handymanName
                  ? `${handymanName} is told he does not need to go, and his day is free again.`
                  : 'Any day held for it is free again.'}
              </li>
              <li>{refundWords(cancel, 'confirm')}</li>
              <li>The customer is texted that we have had to cancel.</li>
            </ul>
            <div className="hs-row">
              <Button variant="red" block={false} busy={post.isPending} onClick={confirm}>
                Cancel this job
              </Button>
              <Button
                variant="ghost"
                block={false}
                disabled={post.isPending}
                onClick={() => setAsking(false)}
              >
                Leave it
              </Button>
            </div>
          </div>
        ) : cancel ? (
          <>
            <p>
              If we cannot do this job, cancel it here before the work starts. {refundWords(cancel, 'offer')}
            </p>
            <div>
              <Button
                variant="ghost"
                block={false}
                onClick={() => {
                  post.reset();
                  setAsking(true);
                }}
              >
                Cancel this job
              </Button>
            </div>
          </>
        ) : null}
        {refused && <p role="alert">{refused}</p>}
      </Card>
    </Section>
  );
}
