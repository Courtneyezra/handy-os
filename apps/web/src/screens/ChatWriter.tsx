/**
 * Ben's box under a chat: his own words to the customer, sent from Handy's number or by email. A
 * card's button may put words ready in it; nothing goes until he presses Send. Where nothing typed
 * can reach a paid customer with no day, the box gives way to the approved pick-a-day message.
 */
import type { DeskReadyPurpose, DeskReadyWords, DeskSendResult } from '@handy-os/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useApiClient, usePost, useRoute } from '../api/hooks';

/** A press that asked for the box: `n` tells one press from the next. */
export interface Asked {
  purpose?: DeskReadyPurpose | undefined;
  n: number;
}

/** Whose chat a card's button opens, and with what words ready. */
export interface WriteAsk {
  name: string;
  jobId: string | undefined;
  conversationId: string | undefined;
  purpose?: DeskReadyPurpose | undefined;
}

export function ChatWriter({
  conversationId,
  jobId,
  name,
  asked,
  onBack,
}: {
  conversationId: string;
  jobId?: string | undefined;
  name: string;
  asked?: Asked | undefined;
  /** Shuts the chat; left out where the chat is part of the page. */
  onBack?: (() => void) | undefined;
}) {
  const client = useApiClient();
  const writing = useQuery({
    queryKey: ['deskWriting', { conversationId, jobId }],
    queryFn: () => client.get('deskWriting', { conversationId }, jobId ? { jobId } : {}),
  });
  const send = usePost('deskSendMessage', { conversationId }, ['deskThread', 'deskJobThread', 'deskWriting']);
  const sendPickDay = usePost('deskSendPickDay', { conversationId }, [
    'deskThread',
    'deskJobThread',
    'deskWriting',
  ]);
  const [pickDaySent, setPickDaySent] = useState(false);
  const ready = usePost('deskReadyWords', { jobId: jobId ?? '' }, []);
  const [words, setWords] = useState('');
  const [line, setLine] = useState<{ text: string; failed: boolean } | null>(null);
  // Kept while the same words are retried, so a send whose answer was lost does not go twice.
  const requestId = useRef<string>(crypto.randomUUID());
  const box = useRef<HTMLTextAreaElement>(null);
  const lastReady = useRef('');
  // The box grows to show ready words and their link whole: three rows would cut the link off.
  // Measured here because not every phone browser sizes a box to its words from CSS. It shrinks only
  // once emptied: shrinking it to measure again moves what Ben is reading, and loses a size he dragged.
  useLayoutEffect(() => {
    const field = box.current;
    if (!field) return;
    if (!words) {
      field.style.height = '';
      return;
    }
    const hidden = field.scrollHeight - field.clientHeight;
    if (hidden > 0) field.style.height = `${field.offsetHeight + hidden}px`;
  }, [words]);
  const change = (next: string) => {
    requestId.current = crypto.randomUUID();
    setWords(next);
  };

  // His own words stay. Ready words he has not touched give way to the new ones, so a second press
  // does not say the same thing twice.
  const addReady = (made: string) => {
    const previous = lastReady.current;
    lastReady.current = made;
    requestId.current = crypto.randomUUID();
    setWords((current) => {
      const own = (previous ? current.replace(previous, '') : current).trim();
      return own ? `${own}\n\n${made}` : made;
    });
  };

  useEffect(() => {
    if (!asked) return;
    box.current?.focus();
    if (!asked.purpose || !jobId) return;
    setLine(null);
    void ready
      .mutateAsync({ purpose: asked.purpose })
      .then((answer) => {
        const made = answer as DeskReadyWords;
        if (made.words) addReady(made.words);
        else setLine({ text: made.why ?? 'No words could be made ready.', failed: true });
      })
      .catch(() => setLine({ text: 'The words could not be made ready. Type your own.', failed: true }));
    // Only a new press asks again: the mutation's own identity changes on every render.
  }, [asked?.n]);

  const blocked = writing.data?.blocked ?? null;
  const pickDay = jobId ? writing.data?.pickDay : undefined;
  const outcome = {
    onSuccess: (answer: unknown) => {
      const result = answer as DeskSendResult;
      requestId.current = crypto.randomUUID();
      if (result.outcome !== 'sent') return setLine({ text: result.explanation, failed: true });
      if (pickDay) setPickDaySent(true);
      else setWords('');
      setLine({ text: `Sent to ${name}.`, failed: false });
    },
    onError: () =>
      setLine({
        text: 'That did not go through. Press Send to try again; it will not go twice.',
        failed: true,
      }),
  };

  const submit = () => {
    setLine(null);
    if (pickDay) sendPickDay.mutate({ jobId: jobId!, requestId: requestId.current }, outcome);
    else
      send.mutate(
        { words: words.trim(), requestId: requestId.current, ...(jobId ? { jobId } : {}) },
        outcome,
      );
  };
  return (
    <form
      className="hb-writer"
      aria-label={`Write to ${name}`}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {!pickDay && (
        <label className="hs-stack">
          <span>{`Write to ${name}`}</span>
          <textarea
            ref={box}
            value={words}
            rows={3}
            maxLength={4096}
            placeholder={
              writing.data?.channel === 'email'
                ? 'Your own words, sent by email'
                : 'Your own words, sent from Handy’s number'
            }
            onChange={(event) => change(event.target.value)}
            className="hs-field"
          />
        </label>
      )}
      {blocked && <p className="dk-quiet">{blocked}</p>}
      {pickDay && !pickDaySent && (
        <div className="hs-stack">
          <p>You can send {name} this approved WhatsApp message instead:</p>
          <blockquote>
            <p>{pickDay.words}</p>
            <p className="dk-quiet">{`Button: ${pickDay.button}, which opens their job page`}</p>
          </blockquote>
        </div>
      )}
      {line && <p role={line.failed ? 'alert' : 'status'}>{line.text}</p>}
      <div className="hs-row dp-buttons">
        {!(pickDay && pickDaySent) && (
          <button
            type="submit"
            className="hs-btn hs-btn-dark"
            disabled={pickDay ? sendPickDay.isPending : !words.trim() || blocked !== null || send.isPending}
          >
            {pickDay ? 'Send this message' : 'Send'}
          </button>
        )}
        {onBack && (
          <button type="button" className="hs-btn hs-btn-ghost" onClick={onBack}>
            Back to the card
          </button>
        )}
      </div>
    </form>
  );
}

/** The box for a card's chat, found by its job's customer, or by the conversation where there is no job. */
export function CardWriter({
  jobId,
  conversationId,
  ...rest
}: {
  jobId: string | undefined;
  conversationId: string | undefined;
  name: string;
  asked?: Asked | undefined;
  onBack?: (() => void) | undefined;
}) {
  const byJob = useRoute('deskJobThread', { jobId: jobId ?? '' }, { enabled: !!jobId });
  const found = jobId ? byJob.data?.conversationId : conversationId;
  return found ? <ChatWriter key={found} conversationId={found} jobId={jobId} {...rest} /> : null;
}
