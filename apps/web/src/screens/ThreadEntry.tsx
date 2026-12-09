/** One entry of a conversation as the desk reads it: a message under its writer's name, or a call. */
import type { ThreadCall, ConversationMessage, ThreadUndelivered, ThreadWriter } from '@handy-os/contracts';
import { Message, OutlineIcon } from '@handy-os/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePost } from '../api/hooks';
import { callLength } from '../lib/format';
import { CallLines } from '../ui/CallLines';
import './conversation.css';

const KIND_WORDS: Record<ThreadWriter['kind'], string> = {
  customer: 'Customer',
  agent: 'Agent',
  human: 'Human',
};

const UNDELIVERED_WORDS: Record<ThreadUndelivered, string> = {
  sending: 'Sending',
  unconfirmed: 'Not confirmed: it may not have arrived',
  part: 'Only part of this was delivered',
  failed: 'Not delivered',
};

export function ThreadEntry({
  conversationId,
  message,
  meta,
}: {
  conversationId: string;
  message: ConversationMessage;
  meta?: ReactNode;
}) {
  if (message.call)
    return <CallEntry conversationId={conversationId} message={message} call={message.call} meta={meta} />;
  const { kind, name } = message.writer;
  const { undelivered } = message;
  return (
    <Message
      from={kind === 'customer' ? 'them' : 'ai'}
      className={`th-${kind}${undelivered && undelivered !== 'sending' ? ' th-lost' : ''}`}
      meta={meta}
    >
      <span className="th-who">
        <b>{name ?? KIND_WORDS[kind]}</b>
        {name && (
          <>
            {' '}
            <span>{KIND_WORDS[kind]}</span>
          </>
        )}
      </span>
      {message.media?.map((file) =>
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
      {message.body}
      {message.button && <small>{`Button: ${message.button}`}</small>}
      {undelivered && <span className="th-delivery">{UNDELIVERED_WORDS[undelivered]}</span>}
    </Message>
  );
}

const listed = (names: readonly string[]) => `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

function callTitle(call: ThreadCall): string {
  const them = call.customer ?? 'the customer';
  if (call.state === 'in_progress') return `Call in progress with ${them}`;
  if (call.state === 'missed') return `Missed call with ${them}`;
  const speakers = [...new Set(call.lines?.map((line) => line.speaker))];
  return speakers.length > 1 ? `Call: ${listed(speakers)}` : `Call with ${them}`;
}

/** How often, and how many times, an opened call is read again while its summary is being written. */
const SUMMARY_POLL_MS = 3_000;
const SUMMARY_POLLS = 10;

function CallEntry({
  conversationId,
  message,
  call,
  meta,
}: {
  conversationId: string;
  message: ConversationMessage;
  call: ThreadCall;
  meta?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const transcript = message.body.trim();
  const wanted = open && !call.summary && !!transcript && call.state !== 'in_progress';
  const ask = usePost('deskSummariseCall', { conversationId, turnId: message.id }, []);
  const queries = useQueryClient();
  const { mutate } = ask;
  useEffect(() => {
    if (!wanted) return;
    mutate({});
    let polls = 0;
    const timer = setInterval(() => {
      if (++polls >= SUMMARY_POLLS) clearInterval(timer);
      void queries.invalidateQueries({ queryKey: ['deskThread', { conversationId }] });
    }, SUMMARY_POLL_MS);
    return () => clearInterval(timer);
  }, [wanted, mutate, queries, conversationId]);
  const title = callTitle(call);
  return (
    <section className="th-call" aria-label={title}>
      <header>
        <OutlineIcon>
          <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
        </OutlineIcon>
        <b>{title}</b>
        {!!call.durationSeconds && <span>{callLength(call.durationSeconds)}</span>}
      </header>
      {call.summary && <p>{call.summary}</p>}
      {open && transcript && (
        <div className="th-transcript">
          {call.lines ? <CallLines lines={call.lines} /> : <p>{transcript}</p>}
        </div>
      )}
      {transcript && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide the full call' : 'Read the full call'}
        </button>
      )}
      {meta && <small>{meta}</small>}
    </section>
  );
}
