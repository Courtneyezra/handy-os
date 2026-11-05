/**
 * Reporting what the customer does on the page (the handoff's section 6), to the API's own record
 * and nowhere else: no vendor script, no cookie, nothing stored in the browser.
 *
 * A report is never the page's problem: it is not awaited, and one that fails is dropped. The API
 * keeps each kind once for a quote, so the page reports each kind once too and saves the request.
 */
import type { QuotePageInteraction } from '@handy-os/contracts';
import { quotePageInteractionDetail, quotePageInteractionKey } from '@handy-os/contracts';
import { useCallback, useRef } from 'react';
import type { QuoteClient } from '../api';

export type Track = (interaction: QuotePageInteraction) => void;

export function useTrack(client: QuoteClient, versionId: string | undefined): Track {
  const sent = useRef(new Set<string>());
  return useCallback(
    (interaction) => {
      if (!versionId) return;
      const key = `${versionId}:${quotePageInteractionKey(interaction.name, quotePageInteractionDetail(interaction))}`;
      if (sent.current.has(key)) return;
      sent.current.add(key);
      void client.interaction?.({ ...interaction, versionId }).catch(() => undefined);
    },
    [client, versionId],
  );
}
