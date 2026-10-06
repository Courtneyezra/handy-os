/**
 * The quote page as its own small app: no session, no shell, nothing of the signed-in app. Whoever
 * holds the link is shown the quote, so the page loads no login provider at all.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { createQuoteClient } from './api';
import { QuotePage } from './QuotePage';

/** The token in a quote page's address, or null when the address is not a quote page. */
export function quoteTokenOf(pathname: string): string | null {
  return /^\/quote\/([A-Za-z0-9_-]+)\/?$/.exec(pathname)?.[1] ?? null;
}

export interface QuoteAppProps {
  token: string;
  /** The address's query string: `?paid=1` is the customer coming back from paying. */
  search?: string;
  api?: { baseUrl?: string; fetch?: typeof fetch };
  onPay?: (payUrl: string) => void;
}

export function QuoteApp({ token, search = '', api, onPay }: QuoteAppProps) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 10_000 } } }));
  const client = useMemo(() => createQuoteClient({ token, ...api }), [token, api]);
  return (
    <QueryClientProvider client={queries}>
      <QuotePage
        client={client}
        returnedFromPaying={new URLSearchParams(search).get('paid') === '1'}
        onPay={onPay}
      />
    </QueryClientProvider>
  );
}
