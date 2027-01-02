/**
 * The drafts HandyCam holds on the phone and what sends them. One instance serves the bar: it reads the
 * drafts when the app opens (a reload finds them again), and tries them when the phone says it is back
 * online and every half minute besides, since the phone's own word for "online" is not always true.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '../api/hooks';
import { sendDraft, type SendOutcome } from '../lib/draft-send';
import {
  DraftGoneError,
  draftsOf,
  isGone,
  putDraft,
  removeDraft,
  stillHeld,
  type Draft,
} from '../lib/drafts';

const RETRY_MS = 30_000;

export interface Outbox {
  drafts: readonly Draft[];
  /** How each draft last fared, for the words under it. */
  outcomes: Readonly<Record<string, SendOutcome>>;
  /**
   * Keep a draft and try it now. `unsaved`: the phone would not keep it and the server did not take it, so
   * he still holds the recording. `gone`: it was discarded or signed out meanwhile and nothing is written.
   */
  send(draft: Draft): Promise<SendOutcome | 'busy' | 'unsaved' | 'gone'>;
  /** Try every draft that waits for signal. */
  flush(): Promise<void>;
  /** False when the phone would not delete it. */
  discard(effectKey: string): Promise<boolean>;
}

export function useOutbox(partyId: string | undefined): Outbox {
  const client = useApiClient();
  const queries = useQueryClient();
  const [drafts, setDrafts] = useState<readonly Draft[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, SendOutcome>>({});
  const sending = useRef(new Set<string>());
  // A draft the server refused outright is not asked again by itself, only when he taps Send.
  const refused = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    if (!partyId) return [];
    const held = await draftsOf(partyId).catch(() => [] as Draft[]);
    setDrafts(held);
    return held;
  }, [partyId]);

  const send = useCallback(
    async (draft: Draft) => {
      if (isGone(draft.effectKey)) return 'gone' as const;
      if (sending.current.has(draft.effectKey)) return 'busy' as const;
      sending.current.add(draft.effectKey);
      try {
        // Kept before it is tried: a phone that loses signal, power or its page mid-send still holds it.
        let kept = true;
        try {
          await putDraft(draft);
        } catch (error) {
          if (error instanceof DraftGoneError) return 'gone' as const;
          kept = false;
        }
        refused.current.delete(draft.effectKey);
        // With no version to check it against, it is read again before it goes.
        const outcome =
          draft.scopeVersion === null
            ? ('review' as const)
            : await sendDraft(client, draft, () => stillHeld(draft.effectKey, kept));
        if (outcome === 'gone' || isGone(draft.effectKey)) return 'gone' as const;
        if (outcome === 'failed') refused.current.add(draft.effectKey);
        if (outcome === 'sent') {
          await removeDraft(draft.effectKey).catch(() => undefined);
          await Promise.all([
            queries.invalidateQueries({ queryKey: ['jobSheet'] }),
            queries.invalidateQueries({ queryKey: ['handymanHandycam'] }),
          ]);
        } else if (!kept) {
          return 'unsaved' as const;
        } else if (outcome === 'review') {
          try {
            await putDraft({ ...draft, state: 'review' });
          } catch (error) {
            if (error instanceof DraftGoneError) return 'gone' as const;
          }
          await queries.invalidateQueries({ queryKey: ['handymanHandycam'] });
        }
        setOutcomes((held) => ({ ...held, [draft.effectKey]: outcome }));
        await refresh();
        return outcome;
      } finally {
        sending.current.delete(draft.effectKey);
      }
    },
    [client, queries, refresh],
  );

  const flush = useCallback(async () => {
    for (const draft of await refresh()) {
      // A draft he is to read again goes only when he says so.
      if (draft.state === 'pending' && !refused.current.has(draft.effectKey)) await send(draft);
    }
  }, [refresh, send]);

  useEffect(() => {
    if (!partyId) return;
    void flush();
    const again = () => void flush();
    window.addEventListener('online', again);
    const timer = window.setInterval(again, RETRY_MS);
    return () => {
      window.removeEventListener('online', again);
      window.clearInterval(timer);
    };
  }, [partyId, flush]);

  const discard = useCallback(
    async (effectKey: string) => {
      const removed = await removeDraft(effectKey).then(
        () => true,
        () => false,
      );
      await refresh();
      return removed;
    },
    [refresh],
  );

  return { drafts, outcomes, send, flush, discard };
}
