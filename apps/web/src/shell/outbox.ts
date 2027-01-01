/**
 * The drafts HandyCam holds on the phone and what sends them. One instance serves the bar: it reads the
 * drafts when the app opens (a reload finds them again), and tries them when the phone says it is back
 * online and every half minute besides, since the phone's own word for "online" is not always true.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '../api/hooks';
import { sendDraft, type SendOutcome } from '../lib/draft-send';
import { draftsOf, putDraft, removeDraft, type Draft } from '../lib/drafts';

const RETRY_MS = 30_000;

export interface Outbox {
  drafts: readonly Draft[];
  /** How each draft last fared, for the words under it. */
  outcomes: Readonly<Record<string, SendOutcome>>;
  /** Keep a draft and try it now. */
  send(draft: Draft): Promise<SendOutcome | 'busy'>;
  /** Try every draft that waits for signal. */
  flush(): Promise<void>;
  discard(effectKey: string): Promise<void>;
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
      if (sending.current.has(draft.effectKey)) return 'busy' as const;
      sending.current.add(draft.effectKey);
      try {
        // Kept before it is tried: a phone that loses signal, power or its page mid-send still holds it.
        await putDraft(draft).catch(() => undefined);
        refused.current.delete(draft.effectKey);
        const outcome = await sendDraft(client, draft);
        if (outcome === 'failed') refused.current.add(draft.effectKey);
        if (outcome === 'sent') {
          await removeDraft(draft.effectKey).catch(() => undefined);
          await Promise.all([
            queries.invalidateQueries({ queryKey: ['jobSheet'] }),
            queries.invalidateQueries({ queryKey: ['handymanHandycam'] }),
          ]);
        } else if (outcome === 'review') {
          await putDraft({ ...draft, state: 'review' }).catch(() => undefined);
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
      await removeDraft(effectKey).catch(() => undefined);
      await refresh();
    },
    [refresh],
  );

  return { drafts, outcomes, send, flush, discard };
}
