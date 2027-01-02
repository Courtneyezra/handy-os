/**
 * The drafts HandyCam holds on the phone and the one way they leave it: he taps Send, and the screen
 * waits for the server's answer. Nothing is sent in the background: no timer, no "back online" hook,
 * so a draft he discards or signs out can never be on its way without him watching.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '../api/hooks';
import { sendDraft, type SendOutcome } from '../lib/draft-send';
import {
  DraftsClosedError,
  draftsOf,
  putDraft,
  reopenDrafts,
  removeDraft,
  whileClosing,
  whileWorking,
  type Draft,
} from '../lib/drafts';

/**
 * `unsaved`: the phone would not keep it, so nothing was sent and he still holds the recording.
 * `stuck`: the server has it, but the phone could not delete its copy, which he is told to discard.
 * `busy`: another send is being waited on. `closed`: a discard or sign-out has begun, so none starts.
 */
export type OutboxOutcome = SendOutcome | 'unsaved' | 'stuck' | 'busy' | 'closed';

export interface Outbox {
  drafts: readonly Draft[];
  /** How each draft last fared, for the words under it. */
  outcomes: Readonly<Record<string, OutboxOutcome>>;
  /** True while a send waits for its answer: nothing else is done to a draft meanwhile. */
  sending: boolean;
  /** Keep a draft, then send it now. */
  send(draft: Draft): Promise<OutboxOutcome>;
  /** False when the phone would not delete it. */
  discard(effectKey: string): Promise<boolean>;
}

export function useOutbox(partyId: string | undefined): Outbox {
  const client = useApiClient();
  const queries = useQueryClient();
  const [drafts, setDrafts] = useState<readonly Draft[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, OutboxOutcome>>({});
  const [sending, setSending] = useState(false);
  const running = useRef(false);

  const refresh = useCallback(async () => {
    if (!partyId) return;
    setDrafts(await draftsOf(partyId).catch(() => [] as Draft[]));
  }, [partyId]);
  // A reload finds what the phone kept.
  useEffect(() => {
    reopenDrafts();
    void refresh();
  }, [refresh]);

  const settle = useCallback(
    async (draft: Draft, outcome: OutboxOutcome) => {
      setOutcomes((held) => ({ ...held, [draft.effectKey]: outcome }));
      await refresh();
      return outcome;
    },
    [refresh],
  );

  const send = useCallback(
    async (draft: Draft): Promise<OutboxOutcome> => {
      if (running.current) return 'busy';
      running.current = true;
      setSending(true);
      try {
        return await whileWorking(async () => {
          // No save, no send: the draft and its key are on the phone before anything is tried, so a
          // phone that loses signal or its page mid-send still holds it.
          try {
            await putDraft(draft);
          } catch {
            return 'unsaved' as const;
          }
          // With no version to check it against, it is read again before it goes.
          const outcome = draft.scopeVersion === null ? ('review' as const) : await sendDraft(client, draft);
          if (outcome === 'sent') {
            await Promise.all([
              queries.invalidateQueries({ queryKey: ['jobSheet'] }),
              queries.invalidateQueries({ queryKey: ['handymanHandycam'] }),
            ]);
            try {
              await removeDraft(draft.effectKey);
            } catch {
              return settle(draft, 'stuck');
            }
            await refresh();
            return 'sent' as const;
          }
          if (outcome === 'review') {
            await putDraft({ ...draft, state: 'review' }).catch(() => undefined);
            await queries.invalidateQueries({ queryKey: ['handymanHandycam'] });
          }
          return settle(draft, outcome);
        });
      } catch (error) {
        if (error instanceof DraftsClosedError) return 'closed';
        throw error;
      } finally {
        running.current = false;
        setSending(false);
      }
    },
    [client, queries, refresh, settle],
  );

  const discard = useCallback(
    async (effectKey: string) => {
      const removed = await whileClosing(() => removeDraft(effectKey)).then(
        () => true,
        () => false,
      );
      await refresh();
      return removed;
    },
    [refresh],
  );

  return { drafts, outcomes, sending, send, discard };
}
