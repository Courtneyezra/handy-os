/**
 * Ben's after-the-fact review (PRD.md confirmed tension 1): the first 50 threads the agents worked,
 * read without approving anything. For each decision he records a verdict (fine, would have edited,
 * wrong), whether it was a high-severity failure, and tags from a fixed list. Each verdict goes to
 * the decision log; a wrong or high-severity one demotes that action on the ladder.
 */
import { REVIEW_TAGS, type ReviewDecisionView, type ReviewTag } from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { usePost, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { ConversationThread } from './ConversationThread';
import { DeskTabs } from './DeskTabs';

const VERDICTS = [
  { verdict: 'approved', label: 'Fine as sent', variant: 'amber' },
  { verdict: 'edited', label: 'Would have edited', variant: 'ghost' },
  { verdict: 'rejected', label: 'Wrong', variant: 'red' },
] as const;

const VERDICT_WORDS: Record<ReviewDecisionView['verdict'], string> = {
  approved: 'Fine as sent',
  edited: 'Would have edited',
  rejected: 'Wrong',
  unreviewed: 'Not reviewed',
};

const tagWords = (tag: ReviewTag) => tag.split('_').join(' ');

function DecisionReview({ decision }: { decision: ReviewDecisionView }) {
  const review = usePost('opsReviewDecision', { eventId: decision.eventId }, [
    'opsReview',
    'opsReviewCase',
    'opsLadder',
  ]);
  const [tags, setTags] = useState<ReviewTag[]>(decision.tags);
  const [severe, setSevere] = useState(decision.highSeverity);
  const toggle = (tag: ReviewTag) =>
    setTags((now) => (now.includes(tag) ? now.filter((t) => t !== tag) : [...now, tag]));
  return (
    <li className="hs-stack" aria-label={`${decision.action} at ${decision.decidedAt}`}>
      <p>
        <strong>{decision.action}</strong>{' '}
        <span className="hs-tiny hs-mut">
          by the {decision.agent} agent, at {decision.autonomyLevel}
        </span>{' '}
        <Chip tone={decision.verdict === 'unreviewed' ? 'a' : undefined}>
          {VERDICT_WORDS[decision.verdict]}
        </Chip>
      </p>
      {decision.rationale ? <p>{decision.rationale}</p> : <Muted>The reason was erased.</Muted>}
      <fieldset className="hs-row">
        <legend className="hs-tiny hs-mut">What went wrong</legend>
        {REVIEW_TAGS.map((tag) => (
          <label key={tag} className="hs-tiny">
            <input type="checkbox" checked={tags.includes(tag)} onChange={() => toggle(tag)} />{' '}
            {tagWords(tag)}
          </label>
        ))}
        <label className="hs-tiny">
          <input type="checkbox" checked={severe} onChange={() => setSevere(!severe)} /> High severity
        </label>
      </fieldset>
      <div className="hs-row">
        {VERDICTS.map(({ verdict, label, variant }) => (
          <Button
            key={verdict}
            size="sm"
            block={false}
            variant={variant}
            disabled={review.isPending}
            onClick={() =>
              review.mutate({ operationId: crypto.randomUUID(), verdict, highSeverity: severe, tags })
            }
          >
            {label}
          </Button>
        ))}
      </div>
      {review.data?.demoted ? <p role="status">The action was moved down the ladder.</p> : null}
      {review.isError ? <p role="alert">That verdict did not save.</p> : null}
    </li>
  );
}

function ReviewCase({ caseFileId }: { caseFileId: string }) {
  const thread = useRoute('opsReviewCase', { caseFileId });
  if (thread.isPending) return <Loading label="Loading the thread" />;
  if (thread.isError) return <Failed what="the thread" onRetry={() => void thread.refetch()} />;
  return (
    <>
      <ConversationThread conversationId={thread.data.conversationId} />
      {thread.data.decisions.length ? (
        <ol className="hs-stack" aria-label="Decisions">
          {thread.data.decisions.map((decision) => (
            <DecisionReview key={decision.eventId} decision={decision} />
          ))}
        </ol>
      ) : (
        <Empty title="No agent decisions on this thread" />
      )}
    </>
  );
}

export function OpsReview() {
  const sample = useRoute('opsReview');
  const [open, setOpen] = useState<string | null>(null);
  if (sample.isPending) return <Loading label="Loading threads to review" />;
  if (sample.isError) return <Failed what="threads to review" onRetry={() => void sample.refetch()} />;
  const { threads } = sample.data;
  const done = threads.filter((t) => t.reviewed === t.decisions).length;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Review"
        about={`The first ${sample.data.sample} threads the agents worked, plus the ongoing sample of SKU auto-sent quotes. Read them after the fact; nothing waits on you.`}
      />
      {threads.length ? (
        <Section title="Threads" count={threads.length} about={`${done} fully reviewed`}>
          <ol className="hs-stack">
            {threads.map((thread) => (
              <li key={thread.caseFileId} className="hs-stack">
                <Button
                  variant="ghost"
                  block={false}
                  aria-expanded={open === thread.caseFileId}
                  onClick={() => setOpen(open === thread.caseFileId ? null : thread.caseFileId)}
                >
                  {thread.segment ?? 'No category yet'} · {thread.reviewed} of {thread.decisions} reviewed
                  {thread.failures ? ` · ${thread.failures} wrong` : ''}
                </Button>
                {open === thread.caseFileId ? <ReviewCase caseFileId={thread.caseFileId} /> : null}
              </li>
            ))}
          </ol>
        </Section>
      ) : (
        <Empty title="No threads to review yet" />
      )}
    </div>
  );
}
