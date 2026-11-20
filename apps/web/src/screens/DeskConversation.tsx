/**
 * One customer's conversation, opened from the desk's live list while it has no job yet: the
 * messages, and taking or handing back the thread. With a job, the list opens the job instead.
 */
import { useRoute } from '../api/hooks';
import { PageTitle } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { ConversationThread } from './ConversationThread';
import { DeskTabs } from './DeskTabs';

export function DeskConversation({ conversationId }: { conversationId: string }) {
  const live = useRoute('deskLive');
  const row = live.data?.rows.find((one) => one.conversationId === conversationId);
  if (live.isPending) return <Loading label="Loading the conversation" />;
  if (live.isError) return <Failed what="the conversation" onRetry={() => void live.refetch()} />;
  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle title={row?.customerName ?? 'Conversation'} about="A new enquiry: no job yet." />
      <ConversationThread conversationId={conversationId} />
    </div>
  );
}
