/**
 * Ben's after-the-fact review (PRD.md confirmed tension 1): the first 50 threads the agents worked,
 * read without approving anything. For each decision he records a verdict (fine, would have edited,
 * wrong), whether it was a high-severity failure, and tags from a fixed list. Each verdict goes to
 * the decision log; a wrong or high-severity one demotes that action on the ladder.
 */
import {
  REVIEW_TAGS,
  type ReviewDecisionView,
  type ReviewSampleView,
  type ReviewTag,
} from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { usePost, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { ConversationThread } from './ConversationThread';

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
    'opsReviewAction',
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

function ThreadList({ threads }: { threads: ReviewSampleView['threads'] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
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
  );
}

/** Threads of one action nobody has reviewed yet, so a rare action can build its 100 cases. */
function MoreOfAction({ action }: { action: string }) {
  const more = useRoute('opsReviewAction', { action });
  if (more.isPending) return <Loading label="Loading threads of this action" />;
  if (more.isError) return <Failed what="threads of this action" onRetry={() => void more.refetch()} />;
  return more.data.threads.length ? (
    <Section title="Not yet reviewed" count={more.data.threads.length}>
      <ThreadList threads={more.data.threads} />
    </Section>
  ) : (
    <Empty title="Nothing left to review for this action" />
  );
}

function ReviewMore() {
  const ladder = useRoute('opsLadder');
  const [action, setAction] = useState('');
  const actions = [
    ...new Set(
      (ladder.data?.rungs ?? [])
        .filter((r) => r.segment === null && r.toward?.scope === 'pooled' && r.decisions > 0)
        .map((r) => r.action),
    ),
  ];
  if (!actions.length) return null;
  return (
    <Section
      title="Review more of one action"
      about="Pull up threads nobody has reviewed yet, to reach the 100 reviewed cases a promotion needs."
    >
      <label className="hs-tiny">
        Action{' '}
        <select value={action} onChange={(event) => setAction(event.target.value)}>
          <option value="">Choose an action</option>
          {actions.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
      </label>
      {action ? <MoreOfAction action={action} /> : null}
    </Section>
  );
}

export function OpsReview() {
  const sample = useRoute('opsReview');
  if (sample.isPending) return <Loading label="Loading threads to review" />;
  if (sample.isError) return <Failed what="threads to review" onRetry={() => void sample.refetch()} />;
  const { threads } = sample.data;
  const done = threads.filter((t) => t.reviewed === t.decisions).length;
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        title="Review"
        about={`The first ${sample.data.sample} threads the agents worked, plus the ongoing sample of SKU auto-sent quotes. Read them after the fact; nothing waits on you. To build the 100 reviewed cases a rare action needs, pull up more of that action below.`}
      />
      {threads.length ? (
        <Section title="Threads" count={threads.length} about={`${done} fully reviewed`}>
          <ThreadList threads={threads} />
        </Section>
      ) : (
        <Empty title="No threads to review yet" />
      )}
      <ReviewMore />
    </div>
  );
}
