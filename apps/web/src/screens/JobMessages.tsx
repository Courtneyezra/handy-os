/**
 * Messages on one job, through the Handy number. His own number is not on this screen, and neither
 * is the address. Outside the WhatsApp window he can send only the quick messages.
 */
import type { HandymanPresetId, HandymanThreadView } from '@handy-os/contracts';
import { callLines } from '@handy-os/domain';
import { Button, Message, OutlineIcon, RoundButton } from '@handy-os/ui';
import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { CallLines } from '../ui/CallLines';
import { ThreadSkeleton } from '../ui/skeleton';
import { Failed } from '../ui/states';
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

/**
 * The words of the complaint the box answers: its first message, which names it, and the customer's messages
 * that follow it unanswered, which is where a burst such as "Hi" then "The bath seal is peeling" says what it is.
 */
function complaintWordsOf(view: HandymanThreadView): string | null {
  const at = view.messages.findIndex((message) => message.id === view.openComplaintTurnId);
  if (at < 0) return null;
  const burst: string[] = [];
  for (const message of view.messages.slice(at)) {
    if (message.direction !== 'in') break;
    if (message.body) burst.push(message.body);
  }
  const words = burst.join(' ').replace(/\s+/g, ' ').trim();
  return words ? (words.length > 120 ? `${words.slice(0, 117)}...` : words) : null;
}

export function JobMessages({ jobId, embedded = false }: { jobId: string; embedded?: boolean }) {
  const fromInbox = new URLSearchParams(useSearch()).get('from') === 'messages';
  const thread = useRoute('handymanThread', { jobId });
  const send = usePost('handymanMessage', { jobId }, ['handymanThread', 'handymanInbox']);
  const [draft, setDraft] = useState('');
  const [lastSend, setLastSend] = useState<Send | null>(null);
  const [held, setHeld] = useState<{ body: string; explanations: string[] } | null>(null);
  const [stripError, setStripError] = useState<string | null>(null);
  // His choice, for one message at a time: a routine message such as "On my way" answers no complaint.
  // It holds the complaint he ticked, so a refresh that shows a newer one never relinks the draft to it.
  const [answersComplaint, setAnswersComplaint] = useState<string | null>(null);
  // A different complaint offered clears the tick for good: it is not restored if the first is offered again.
  const offered = thread.data?.openComplaintTurnId ?? null;
  useEffect(() => setAnswersComplaint(null), [offered]);

  const back = (
    <Link
      href={fromInbox ? '/messages' : `/jobs/${jobId}`}
      className="hs-round hs-chat-back"
      aria-label={fromInbox ? 'Back to Messages' : 'Back'}
    >
      <OutlineIcon>
        <path d="M9 6l-6 6 6 6M3 12h18" />
      </OutlineIcon>
    </Link>
  );

  if (thread.isPending) return <ThreadSkeleton />;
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
  const complaintWords = complaintWordsOf(view);

  const wordsOf = (body: Send): string =>
    'text' in body ? body.text : (view.presets.find((preset) => preset.id === body.preset)?.body ?? '');

  const deliver = (body: Send) => {
    setStripError(null);
    setLastSend(body);
    send.mutate(
      {
        ...body,
        ...(view.openComplaintTurnId && answersComplaint === view.openComplaintTurnId
          ? { answersComplaint }
          : {}),
        idempotencyKey: freshKey(),
      },
      {
        onSuccess: (result) => {
          if (result.outcome === 'sent') {
            setDraft('');
            setHeld(null);
            setAnswersComplaint(null);
          } else if (result.outcome === 'blocked') {
            setHeld({ body: wordsOf(body), explanations: [...result.explanations] });
          }
        },
      },
    );
  };

  return (
    <div className="hs-chat">
      {!embedded && (
        <header className="hs-chat-head">
          {back}
          <h1>{view.customerName}</h1>
          <CallButton jobId={jobId} hint={false} round />
        </header>
      )}
      <div className="hs-chat-list">
        <p className="hs-chat-note">{view.banner}</p>
        {view.window.notice && <p className="hs-chat-note">{view.window.notice}</p>}
        {view.messages.length === 0 && view.events.length === 0 ? (
          <p className="hs-chat-note">No messages yet.</p>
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
              ) : item.row.call ? (
                <CallNote
                  key={`message-${item.row.id}`}
                  at={item.row.at}
                  transcript={item.row.body}
                  office={!!item.row.office}
                />
              ) : (
                <Message key={`message-${item.row.id}`} from={fromOf[item.row.from]} meta={item.row.status}>
                  {item.row.media?.map((file) =>
                    file.kind === 'video' ? (
                      <video
                        key={file.url}
                        className="hs-msg-media"
                        src={file.url}
                        controls
                        playsInline
                        preload="metadata"
                        aria-label="Customer's video"
                      />
                    ) : (
                      <a key={file.url} href={file.url} target="_blank" rel="noreferrer">
                        <img className="hs-msg-media" src={file.url} alt="Customer's photo" />
                      </a>
                    ),
                  )}
                  {item.row.body}
                  {item.row.unopened?.map((kind, index) => (
                    <p key={`${kind}:${index}`}>
                      {kind === 'voice note' ? 'Voice note' : 'Attachment'} unavailable here. Text or a call
                      may help.
                    </p>
                  ))}
                </Message>
              ),
            )
        )}
        {send.isError && <p role="alert">That message did not go. She has not been told. Try again.</p>}
        {send.data?.outcome === 'sent' && (
          <p role="status" className="hs-chat-note">
            Sent. She sees it from the Handy number.
          </p>
        )}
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
      </div>
      <div className="hs-chat-foot">
        {view.presets.length > 0 && (
          <div className="hs-chat-quick" role="group" aria-label="Quick messages">
            {view.presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={send.isPending}
                onClick={() => deliver({ preset: preset.id })}
              >
                {preset.label}
              </button>
            ))}
          </div>
        )}
        {view.openComplaintTurnId && (
          <label className="hs-chat-answers">
            <input
              type="checkbox"
              checked={answersComplaint === view.openComplaintTurnId}
              onChange={(event) =>
                setAnswersComplaint(event.target.checked ? view.openComplaintTurnId! : null)
              }
            />{' '}
            This answers the customer's complaint
            {complaintWords && <q className="hs-chat-answers-words">{complaintWords}</q>}
          </label>
        )}
        <div className="hs-chat-compose">
          <textarea
            rows={1}
            value={draft}
            disabled={shut}
            aria-label={`Message ${view.customerName}`}
            placeholder="Message"
            onChange={(event) => setDraft(event.target.value)}
          />
          <RoundButton
            className="hs-chat-send"
            aria-label="Send"
            disabled={shut || draft.trim().length === 0 || send.isPending}
            onClick={() => deliver({ text: draft.trim() })}
          >
            <OutlineIcon>
              <path d="M22 2l-7 20-4-9-9-4zM22 2L11 13" />
            </OutlineIcon>
          </RoundButton>
        </div>
      </div>
    </div>
  );
}

/** What was said on a call: his own lines read "You", under a phone icon. */
function CallNote({ at, transcript, office }: { at: string; transcript: string; office: boolean }) {
  const lines = callLines(transcript)?.map(({ speaker, said }) => ({
    speaker: speaker === 'Handyman' ? 'You' : speaker,
    said,
  }));
  const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return (
    <section
      className={`hs-call-note${office ? ' hs-call-note-office' : ''}`}
      aria-label={`${office ? 'Office took a call' : 'Call'} at ${time}`}
    >
      <header>
        <OutlineIcon>
          <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
        </OutlineIcon>
        <span>
          {office ? 'Office took a call' : 'Call'} · {time}
        </span>
      </header>
      {lines ? <CallLines lines={lines} /> : <p>{transcript}</p>}
    </section>
  );
}
