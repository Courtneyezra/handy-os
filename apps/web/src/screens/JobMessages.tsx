/**
 * Messages on one job, through the Handy number. His own number is not on this screen, and neither
 * is the address. Outside the WhatsApp window he can send only the quick messages.
 */
import type { HandymanPresetId, HandymanThreadView } from '@handy-os/contracts';
import { Button, Card, Message } from '@handy-os/ui';
import { useState } from 'react';
import { Link, useSearch } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { Failed, Loading } from '../ui/states';
import { CallButton } from './CallButton';

let messageKeys = 0;
const freshKey = (): string => {
  messageKeys += 1;
  return `thread-${messageKeys}-${Date.now()}`;
};

type Send = { text: string } | { preset: HandymanPresetId };

const fromOf = { customer: 'them', handyman: 'me', desk: 'ai' } as const;

/** Drop the spans a block explanation quotes, so he can send the rest. */
function withoutBlocked(body: string, explanations: readonly string[]): string {
  let next = body;
  for (const explanation of explanations) {
    for (const match of explanation.matchAll(/"([^"]+)"/g)) {
      const quoted = match[1];
      if (quoted) next = next.split(quoted).join('');
    }
  }
  return next.replace(/\s+/g, ' ').trim();
}

export function JobMessages({ jobId, embedded = false }: { jobId: string; embedded?: boolean }) {
  const fromInbox = new URLSearchParams(useSearch()).get('from') === 'messages';
  const thread = useRoute('handymanThread', { jobId });
  const send = usePost('handymanMessage', { jobId }, ['handymanThread', 'handymanInbox']);
  const [draft, setDraft] = useState('');
  const [lastSend, setLastSend] = useState<Send | null>(null);
  const [held, setHeld] = useState<{ body: string; explanations: string[] } | null>(null);
  const [stripError, setStripError] = useState<string | null>(null);

  const back = (
    <Link href={fromInbox ? '/messages' : `/jobs/${jobId}`} className="hs-tiny">
      {fromInbox ? 'Back to Messages' : 'Back'}
    </Link>
  );

  if (thread.isPending) return <Loading label="Loading the messages" />;
  if (thread.isError)
    return (
      <div className="hs-stack">
        {!embedded && back}
        {refusalOf(thread.error) === 'not_found' ? (
          <p>This job has no message thread, or it is not yours.</p>
        ) : (
          <Failed what="the messages" onRetry={() => void thread.refetch()} />
        )}
      </div>
    );

  const view: HandymanThreadView = thread.data;
  const shut = view.window.state === 'shut';

  const wordsOf = (body: Send): string =>
    'text' in body ? body.text : (view.presets.find((preset) => preset.id === body.preset)?.body ?? '');

  const deliver = (body: Send) => {
    setStripError(null);
    setLastSend(body);
    send.mutate(
      { ...body, idempotencyKey: freshKey() },
      {
        onSuccess: (result) => {
          if (result.outcome === 'sent') {
            setDraft('');
            setHeld(null);
          } else if (result.outcome === 'blocked') {
            setHeld({ body: wordsOf(body), explanations: [...result.explanations] });
          }
        },
      },
    );
  };

  return (
    <div className="hs-stack">
      {!embedded && back}
      {!embedded && (
        <header className="hs-stack">
          <h1 className="hs-big">Messages</h1>
          <p>{view.customerName}</p>
        </header>
      )}
      <Card>
        <p>{view.banner}</p>
      </Card>
      {view.window.notice && <p>{view.window.notice}</p>}
      {view.messages.length === 0 && view.events.length === 0 ? (
        <p>No messages yet.</p>
      ) : (
        [
          ...view.messages.map((message) => ({ kind: 'message' as const, at: message.at, row: message })),
          ...view.events.map((event) => ({ kind: 'event' as const, at: event.at, row: event })),
        ]
          .sort((a, b) => a.at.localeCompare(b.at))
          .map((item) =>
            item.kind === 'event' ? (
              <div
                key={`event-${item.row.id}`}
                className={`hs-thread-event hs-thread-event-${item.row.tone}`}
              >
                <time dateTime={item.row.at}>{item.row.label}</time>
              </div>
            ) : (
              <Message key={`message-${item.row.id}`} from={fromOf[item.row.from]} meta={item.row.status}>
                {item.row.body}
                {item.row.unopened?.map((kind, index) => (
                  <p key={`${kind}:${index}`}>
                    {kind === 'voice note' ? 'Voice note' : 'Attachment'} unavailable here. Text or a call may
                    help.
                  </p>
                ))}
              </Message>
            ),
          )
      )}
      <div className="hs-thread-presets">
        {view.presets.map((preset) => (
          <Button
            key={preset.id}
            variant="ghost"
            disabled={send.isPending}
            onClick={() => deliver({ preset: preset.id })}
          >
            {preset.label}
          </Button>
        ))}
      </div>
      <label className="hs-stack">
        Message {view.customerName}
        <textarea
          value={draft}
          disabled={shut}
          onChange={(event) => setDraft(event.target.value)}
          className="hs-field"
        />
      </label>
      <Button
        disabled={shut || draft.trim().length === 0}
        busy={send.isPending}
        onClick={() => deliver({ text: draft.trim() })}
      >
        Send
      </Button>
      {send.isError && <p role="alert">That message did not go. She has not been told. Try again.</p>}
      {send.data?.outcome === 'sent' && <p role="status">Sent. She sees it from the Handy number.</p>}
      {send.data?.outcome === 'failed' && lastSend && (
        <>
          <Message from="me" meta="Not sent">
            {wordsOf(lastSend)}
          </Message>
          <p role="alert">{send.data.explanation}</p>
          <Button variant="ghost" onClick={() => deliver(lastSend)}>
            Send again
          </Button>
        </>
      )}
      {held && (
        <>
          <Message from="held" meta="Not sent">
            {held.body}
            {held.explanations.map((explanation) => (
              <span key={explanation} style={{ display: 'block' }}>
                {explanation}
              </span>
            ))}
          </Message>
          <div className="hs-row">
            <Button variant="ghost" onClick={() => setDraft(held.body)}>
              Edit
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                const text = withoutBlocked(held.body, held.explanations);
                if (!text) {
                  setStripError('Nothing is left to send.');
                  return;
                }
                deliver({ text });
              }}
            >
              Send without the blocked part
            </Button>
          </div>
        </>
      )}
      {stripError && <p role="alert">{stripError}</p>}
      <CallButton jobId={jobId} />
    </div>
  );
}
