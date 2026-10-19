/**
 * Ben's one tap on a customer's thread (PRD.md requirement 11, non-negotiable 7): take it, and the
 * agent is muted until he releases it. Found by the job the card is about, or by the conversation
 * when there is no job yet. With no thread to hold, nothing is shown.
 */
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { usePost, useRoute } from '../api/hooks';
import { ConversationThread } from './ConversationThread';

export function ThreadControl({ jobId, conversationId }: { jobId?: string; conversationId?: string }) {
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
      <ConversationThread conversationId={thread.conversationId} />
      <div className="hs-row" aria-label="The thread">
        {thread.held ? (
          <Chip tone="a">{thread.by ? `${thread.by} holds this thread` : 'A person holds this thread'}</Chip>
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
          {thread.held ? 'Release' : 'Take over'}
        </Button>
        {failed && <span role="alert">That did not go through. Try again.</span>}
      </div>
    </>
  );
}
