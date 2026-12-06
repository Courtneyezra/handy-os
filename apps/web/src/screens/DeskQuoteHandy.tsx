/**
 * Handy on the desk's quote card: asked to draft the whole quote or to fill in a job Ben types, and
 * what it answers laid into his draft. An ask is kept with the draft until it is answered, so closing
 * the card loses neither the ask nor what Ben typed.
 */
import type { ManualQuoteDraft } from '@handy-os/contracts';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { ApiFailure } from '../api/client';
import { useApiClient } from '../api/hooks';
import { withHandyAnswer, type HandyAsk, type QuoteDraft } from '../lib/deskQuote';

export function useHandyAsks(
  jobId: string,
  draft: QuoteDraft,
  setDraft: Dispatch<SetStateAction<QuoteDraft>>,
) {
  const client = useApiClient();
  const queries = useQueryClient();
  const asks = draft.asks ?? [];
  const keyOf = (ask: HandyAsk) => ['deskQuoteAsk', jobId, ask.id];
  const answers = useQueries({
    queries: asks.map((ask) => ({
      queryKey: keyOf(ask),
      queryFn: (): Promise<ManualQuoteDraft> =>
        ask.kind === 'whole'
          ? client.post('deskManualQuoteDraft', { jobId }, {})
          : client.post('deskManualQuoteFill', { jobId }, { words: ask.words, listed: ask.listed }),
      enabled: !ask.failed,
      // Each ask is one paid request: it is made once and never again by itself.
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
      retry: false,
      retryOnMount: false,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    })),
  });
  useEffect(() => {
    answers.forEach((answer, index) => {
      const ask = asks[index];
      if (!ask || ask.failed) return;
      if (answer.data) {
        const data = answer.data;
        setDraft((was) => withHandyAnswer(was, ask.id, data));
      } else if (answer.isError) {
        const { error } = answer;
        const reason =
          error instanceof ApiFailure && error.code === 'no_draft' ? (error.reason ?? null) : null;
        setDraft((was) => ({
          ...was,
          asks: was.asks?.map((one) => (one.id === ask.id ? { ...one, failed: { reason } } : one)),
        }));
        if (error instanceof ApiFailure && error.code === 'stale')
          void queries.invalidateQueries({ queryKey: ['deskManualQuote'] });
      } else return;
      queries.removeQueries({ queryKey: keyOf(ask), exact: true });
    });
  });
}

export const withoutAsk = (draft: QuoteDraft, id: string): QuoteDraft => ({
  ...draft,
  asks: draft.asks?.filter((ask) => ask.id !== id),
});

/** The same ask made again, as a new request. */
export const askedAgain = (draft: QuoteDraft, id: string): QuoteDraft => ({
  ...draft,
  asks: draft.asks?.map((ask) => {
    if (ask.id !== id) return ask;
    const again = { ...ask, id: crypto.randomUUID() };
    delete again.failed;
    return again;
  }),
});

const FOUND_NOTHING = /^Handy found no work/;

/** The two ways to start an empty quote, and Handy's drafting of it. */
export function QuoteStart({
  ask,
  empty,
  name,
  onDraft,
  onType,
  onAgain,
}: {
  /** The ask for the whole quote, once made and until it is answered. */
  ask: HandyAsk | undefined;
  /** No job is on the quote yet. */
  empty: boolean;
  /** Whose messages Handy reads. */
  name: string;
  onDraft: () => void;
  onType: () => void;
  onAgain: () => void;
}) {
  if (ask?.failed) {
    const { reason } = ask.failed;
    return (
      <p className="hq-notice hq-failed" role="alert">
        {reason && FOUND_NOTHING.test(reason) ? (
          `${reason} Add each job below.`
        ) : (
          <>
            Handy could not draft this. Add each job below, or try again.{' '}
            <button type="button" className="dk-link" onClick={onAgain}>
              Try again
            </button>
          </>
        )}
      </p>
    );
  }
  return (
    <div className="hq-choices">
      {ask ? (
        <div className="hq-choice" role="status">
          <b>Handy is drafting it</b>
          <small>Reading the messages and photos</small>
        </div>
      ) : (
        <button type="button" className="hq-choice hq-handy" onClick={onDraft}>
          <b>Handy drafts it</b>
          <small>From {name}’s messages and photos</small>
        </button>
      )}
      {empty && (
        <button type="button" className="hq-choice" onClick={onType}>
          <b>Type it yourself</b>
          <small>Add each job below</small>
        </button>
      )}
    </div>
  );
}

/** Where Handy stands with one job Ben typed. */
export function JobAsk({
  ask,
  title,
  onAgain,
  onKeep,
}: {
  ask: HandyAsk & { kind: 'job' };
  title: string;
  onAgain: () => void;
  onKeep: () => void;
}) {
  return (
    <div className="hq-under hq-ask" role={ask.failed ? 'alert' : 'status'}>
      <span>
        {ask.failed
          ? 'Handy could not fill this in. It is kept as you typed it.'
          : 'Handy is filling this in.'}
      </span>
      {ask.failed && (
        <button type="button" className="dk-link" onClick={onAgain}>
          Try again
        </button>
      )}
      <button type="button" className="dk-link" onClick={onKeep}>
        Keep as typed
      </button>
      {ask.words !== title && <p className="hq-words">{ask.words}</p>}
    </div>
  );
}

/** What Handy would have Ben look at before the quote goes. */
export function HandyNotes({ draft }: { draft: QuoteDraft }) {
  const notes = (draft.notes ?? []).flatMap((note) => {
    const job = draft.jobs.find((one) => one.lineKey === note.lineKey);
    return note.lineKey && !job ? [] : [job ? `${job.title}: ${note.text}` : note.text];
  });
  if (!notes.length) return null;
  return (
    <section className="hq-notes" aria-label="Handy’s notes for you">
      <h3>Handy’s notes for you</h3>
      <ul>
        {notes.map((text, index) => (
          <li key={index}>{text}</li>
        ))}
      </ul>
    </section>
  );
}
