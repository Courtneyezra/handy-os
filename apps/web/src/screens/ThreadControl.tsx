/**
 * Ben's one tap on a customer's thread (PRD.md requirement 11, non-negotiable 7): take it, and the
 * agent is muted until he releases it. Found by the job the card is about, or by the conversation
 * when there is no job yet. With no thread to hold, nothing is shown. When the customer has stopped
 * all contact, the thread says so and Ben can lift the stop: he names why, and confirms (ruling 131).
 * `compact` shows who holds it and the one tap, without the messages: a row in a list.
 */
import { STOP_LIFT_REASONS, type StopLiftReason, type ThreadView } from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { usePost, useRoute } from '../api/hooks';
import { ChatWriter, type Asked } from './ChatWriter';
import { ConversationThread } from './ConversationThread';

export function ThreadControl({
  jobId,
  conversationId,
  compact = false,
  takeLabel = 'Take over',
  writeTo,
}: {
  jobId?: string;
  conversationId?: string;
  compact?: boolean;
  takeLabel?: string;
  /** Ben's box under the messages, to the customer of this name. */
  writeTo?: { name: string; asked?: Asked | undefined } | undefined;
}) {
  const byJob = useRoute('deskJobThread', { jobId: jobId ?? '' }, { enabled: !!jobId && !conversationId });
  const byConversation = useRoute(
    'deskThread',
    { conversationId: conversationId ?? '' },
    { enabled: !!conversationId },
  );
  const thread = conversationId ? byConversation.data : byJob.data;
  const params = { conversationId: thread?.conversationId ?? '' };
  const take = usePost('deskTakeThread', params, ['deskThread', 'deskJobThread']);
  const release = usePost('deskReleaseThread', params, ['deskThread', 'deskJobThread']);
  const [failed, setFailed] = useState(false);
  if (!thread) return null;
  const change = thread.held ? release : take;
  const busy = take.isPending || release.isPending;
  return (
    <>
      {!compact && <ConversationThread conversationId={thread.conversationId} />}
      {writeTo && (
        <ChatWriter
          key={thread.conversationId}
          conversationId={thread.conversationId}
          jobId={jobId}
          {...writeTo}
        />
      )}
      <div className="hs-row" aria-label="The thread">
        {thread.held ? (
          <>
            <Chip tone="a">
              {thread.by ? `${thread.by} holds this thread` : 'A person holds this thread'}
            </Chip>
            {thread.returnsAfterMinutes ? (
              <span>The AI returns if the customer waits {thread.returnsAfterMinutes} working minutes</span>
            ) : thread.returnsAfterMinutes === 0 ? (
              <span>Staff keep this chat until they release it</span>
            ) : null}
          </>
        ) : (
          <Chip tone="s">
            {thread.control === 'handyman' ? 'The handyman has the thread' : 'The desk is replying'}
          </Chip>
        )}
        <Button
          variant={thread.held ? 'ghost' : 'dark'}
          block={false}
          size="sm"
          busy={busy}
          onClick={() => {
            setFailed(false);
            change.mutate({}, { onError: () => setFailed(true) });
          }}
        >
          {thread.held ? 'Release' : takeLabel}
        </Button>
        {failed && <span role="alert">That did not go through. Try again.</span>}
      </div>
      {thread.stop && <StopControl partyId={thread.partyId} stop={thread.stop} />}
    </>
  );
}

const REASON_LABEL: Record<StopLiftReason, string> = {
  sent_in_error: 'They sent the stop by mistake',
  misread: 'The desk read a stop that was not one',
  customer_asked_to_resume: 'They asked to hear from us again',
};

/** The customer's all-contact stop, and Ben's lift of it: a reason, then a second tap to confirm. */
function StopControl({ partyId, stop }: { partyId: string; stop: NonNullable<ThreadView['stop']> }) {
  const lift = usePost('deskLiftStop', { partyId }, ['deskThread', 'deskJobThread']);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState<StopLiftReason | ''>('');
  const [problem, setProblem] = useState<string | null>(null);
  const where = stop.addresses.map((address) => address.value).join(', ');
  return (
    <div className="hs-stack" aria-label="The stop">
      <div className="hs-row">
        <Chip tone="a">They asked us to stop: nothing is sent to {where}</Chip>
        {!asking && (
          <Button variant="ghost" block={false} size="sm" onClick={() => setAsking(true)}>
            Lift the stop
          </Button>
        )}
      </div>
      {asking && (
        <>
          <label className="hs-stack">
            Why
            <select
              value={reason}
              onChange={(event) => setReason(event.target.value as StopLiftReason)}
              className="hs-field"
            >
              <option value="">Choose why</option>
              {STOP_LIFT_REASONS.map((value) => (
                <option key={value} value={value}>
                  {REASON_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
          <p>Messages will reach them again on {where}.</p>
          <div className="hs-row">
            <Button
              variant="dark"
              block={false}
              size="sm"
              disabled={!reason}
              busy={lift.isPending}
              onClick={() => {
                setProblem(null);
                lift.mutate(
                  {
                    identifierIds: stop.addresses.map((address) => address.identifierId),
                    reason,
                    confirmed: true,
                  },
                  {
                    onSuccess: (answer) => {
                      if (answer.outcome === 'not_fully_named')
                        setProblem('They have stopped on another address too. Nothing was lifted.');
                      else setAsking(false);
                    },
                    onError: () => setProblem('That did not go through. Try again.'),
                  },
                );
              }}
            >
              Confirm lift
            </Button>
            <Button variant="ghost" block={false} size="sm" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </>
      )}
      {problem && <span role="alert">{problem}</span>}
    </div>
  );
}
