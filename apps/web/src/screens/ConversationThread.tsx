import { Message } from '@handy-os/ui';
import { useRoute } from '../api/hooks';
import { Empty, Failed, Loading } from '../ui/states';

export function ConversationThread({ conversationId }: { conversationId: string }) {
  const thread = useRoute('deskThread', { conversationId });
  if (thread.isPending) return <Loading label="Loading the conversation" />;
  if (thread.isError) return <Failed what="the conversation" onRetry={() => void thread.refetch()} />;
  return (
    <section className="hs-stack" aria-label="Conversation">
      {thread.data.messages.length ? (
        thread.data.messages.map((message) => (
          <Message key={message.id} from={message.direction === 'inbound' ? 'them' : 'ai'} meta={message.at}>
            {message.body}
          </Message>
        ))
      ) : (
        <Empty title="No messages on this conversation" />
      )}
    </section>
  );
}
