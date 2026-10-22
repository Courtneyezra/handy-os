/**
 * Ben marks a case scoped (PRD.md section 6, requirement 12): the second way past the scoping gate,
 * and the way on when the questions have run out. He confirms first, because the quote is then drafted
 * on what the brief holds and nothing more is asked of the customer. Shown only while the job is still
 * being scoped.
 */
import type { JobStage } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost } from '../api/hooks';
import { Muted } from '../ui/chrome';

/** The job stages the case can still be marked scoped at. */
const AT_THE_GATE: ReadonlySet<JobStage> = new Set(['enquiry', 'scoping']);

/** Why the mark did not go through, by the API's word. */
const REFUSED: Record<string, string> = {
  past_the_gate: 'This case is already past scoping.',
  needs_type_and_location: 'The case needs the job type and the location before it can be quoted.',
  not_found: 'There is no case on this job to mark.',
};

export function MarkScoped({ jobId, stage }: { jobId: string; stage: JobStage }) {
  const mark = usePost('deskMarkScoped', { jobId }, ['deskExceptions', 'deskJobs', 'jobSheet']);
  const [confirming, setConfirming] = useState(false);
  if (!AT_THE_GATE.has(stage) && !mark.isSuccess) return null;
  if (mark.isSuccess)
    return (
      <p role="status" className="hs-tiny">
        Marked scoped. The quote is being drafted.
      </p>
    );
  const refused = mark.isError
    ? (REFUSED[refusalOf(mark.error) ?? ''] ?? 'That did not go through. Try again.')
    : null;
  return (
    <div className="hs-stack" aria-label="The scoping gate">
      {confirming ? (
        <>
          <Muted>
            Mark this case scoped? The quote is drafted on what the brief holds, and nothing more is asked of
            the customer.
          </Muted>
          <div className="hs-row">
            <Button
              variant="dark"
              block={false}
              size="sm"
              busy={mark.isPending}
              onClick={() => mark.mutate({}, { onSettled: () => setConfirming(false) })}
            >
              Yes, mark scoped
            </Button>
            <Button variant="ghost" block={false} size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <div>
          <Button variant="ghost" block={false} size="sm" onClick={() => setConfirming(true)}>
            Mark scoped
          </Button>
        </div>
      )}
      {refused && <span role="alert">{refused}</span>}
    </div>
  );
}
