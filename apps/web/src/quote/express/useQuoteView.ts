/**
 * The quote behind the link, read once for the whole page: the Express page, the page that was
 * live before it, and the booked screen all look at the same answer.
 *
 * The first read is the customer opening the quote, which starts the price lock; every later one
 * only looks. Back from paying, or while a payment is being confirmed, it asks again until the
 * provider has told the API; while fresh Flex days are being suggested it reads them as they land.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useRef } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';

export const QUOTE_QUERY_KEY = ['quote'] as const;

/** How often the page asks whether a payment has landed, and for how long. */
export const PAYMENT_POLL_MS = 3_000;
export const PAYMENT_POLL_FOR_MS = 2 * 60_000;
/** While fresh Flex and Relax days are being suggested, the page reads itself this often, for this long. */
const DATES_POLL_MS = 2_000;
const DATES_POLL_FOR_MS = 30_000;

export function useQuoteView(
  client: QuoteClient,
  /** A payment was made or started and its outcome is awaited: since when, or null for none. */
  awaitingPaymentSince: number | null,
): UseQueryResult<QuotePageView> {
  const queries = useQueryClient();
  const startedAt = useRef(Date.now());
  return useQuery({
    queryKey: QUOTE_QUERY_KEY,
    // Each completed read is a new answer: sharing an equal object with the last read would hide it from
    // the booked page's tap, which must drop a confirmation a fresh read no longer shows.
    structuralSharing: false,
    queryFn: () => (queries.getQueryData(QUOTE_QUERY_KEY) === undefined ? client.open() : client.view()),
    retry: (failures, error) => !(error instanceof QuoteFailure && error.status >= 400) && failures < 2,
    refetchInterval: (query) =>
      awaitingPaymentSince !== null &&
      query.state.data?.state === 'open' &&
      Date.now() - awaitingPaymentSince < PAYMENT_POLL_FOR_MS
        ? PAYMENT_POLL_MS
        : query.state.data?.datesRefreshing && Date.now() - startedAt.current < DATES_POLL_FOR_MS
          ? DATES_POLL_MS
          : false,
  });
}
