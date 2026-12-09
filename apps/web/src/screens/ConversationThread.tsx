import type { ThreadWhy } from '@handy-os/contracts';
import { useRoute } from '../api/hooks';
import { dayTimeLabel } from '../lib/format';
import { Empty, Failed, Loading } from '../ui/states';
import { PictureNotices } from './CustomerContextBadge';
import { ThreadEntry } from './ThreadEntry';

export function ConversationThread({ conversationId }: { conversationId: string }) {
  const thread = useRoute('deskThread', { conversationId });
  if (thread.isPending) return <Loading label="Loading the conversation" />;
  if (thread.isError) return <Failed what="the conversation" onRetry={() => void thread.refetch()} />;
  return (
    <section className="hs-stack" aria-label="Conversation">
      {thread.data.offer && (
        <p role="note" aria-label="Offer">
          <strong>Offer:</strong> {thread.data.offer.name}
        </p>
      )}
      {thread.data.why && <ConversationWhy why={thread.data.why} />}
      {thread.data.messages.length ? (
        thread.data.messages.map((message) => (
          <ThreadEntry
            key={message.id}
            conversationId={conversationId}
            message={message}
            meta={dayTimeLabel(message.at)}
          />
        ))
      ) : (
        <Empty title="No messages on this conversation" />
      )}
    </section>
  );
}

/** Stored reasons and pricing only: prompts stay in the synthetic inspector. */
export function ConversationWhy({ why }: { why: ThreadWhy }) {
  return (
    <details className="hs-card" aria-label="Why the desk chose this">
      <summary>Why the desk chose this</summary>
      {!why.cases.length && !why.quotes.length && <p>No decisions recorded yet.</p>}
      {why.cases.map((item) => (
        <div key={item.caseFileId}>
          {item.context.reading ? (
            <p>
              Context reading {item.context.reading.n}: {item.context.reading.property} ·{' '}
              {item.context.reading.need}
            </p>
          ) : (
            <p>Context: unknown</p>
          )}
          {item.context.evidence.map((e, i) => (
            <p key={i}>
              {e.kind}: {String(e.value)} ({Math.round(e.confidence * 100)}%){e.quote ? ` — ${e.quote}` : ''}
            </p>
          ))}
          <PictureNotices notices={item.context.picture?.notices} />
          {item.decisions.map((d) => (
            <p key={d.id}>
              <strong>
                {d.agent}: {d.action}
              </strong>
              <br />
              {d.reason ?? 'Reason no longer retained'}
            </p>
          ))}
        </div>
      ))}
      {why.quotes.map((quote) => (
        <div key={quote.versionId}>
          <p>
            <strong>
              Quote {quote.version} · {quote.status}
            </strong>{' '}
            · £{(quote.totalPence / 100).toFixed(2)} · upfront £{(quote.depositPence / 100).toFixed(2)}
          </p>
          {quote.factors.map((factor) => (
            <p key={factor.name}>
              {factor.name}: {factor.value}
            </p>
          ))}
        </div>
      ))}
    </details>
  );
}
