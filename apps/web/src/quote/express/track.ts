/**
 * Reporting what the customer does on the page (the handoff's section 6), to the API's own record
 * and nowhere else: no vendor script, no cookie, nothing stored in the browser.
 *
 * A report is never the page's problem: it is not awaited, and one that fails is dropped. The API
 * keeps each kind once for a quote, so the page reports each kind once too and saves the request.
 */
import type { QuoteBookingStep, QuotePageErrorReason, QuotePageInteraction } from '@handy-os/contracts';
import { quotePageInteractionDetail, quotePageInteractionKey } from '@handy-os/contracts';
import { useCallback, useEffect, useRef } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';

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

/**
 * What a failed request shows that the API cannot have recorded: it got no answer, or one that was
 * not the API's. Null for the API's own refusals and failures, which it records itself.
 */
export function unseenFailure(error: unknown): QuotePageErrorReason | null {
  if (!(error instanceof QuoteFailure)) return null;
  if (error.status === 0) return error.code === 'unreachable' ? 'unreachable' : 'unexpected_answer';
  // `error` is the client's word for a refusal whose body was not the API's.
  return error.code === 'error' ? 'unexpected_answer' : null;
}

export function trackFailure(track: Track | undefined, at: QuoteBookingStep, error: unknown): void {
  const reason = unseenFailure(error);
  if (reason) track?.({ name: 'page_error', at, reason });
}

/** `trackFailure` for a request whose error is read from state. */
export function useTrackedFailure(track: Track | undefined, at: QuoteBookingStep, error: unknown): void {
  useEffect(() => trackFailure(track, at, error), [track, at, error]);
}
