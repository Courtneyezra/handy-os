/**
 * The quote page as its own small app: no session, no shell, nothing of the signed-in app. Whoever
 * holds the link is shown the quote, so the page loads no login provider at all.
 *
 * A first visit opens on the loading stage and the welcome offer; a return visit to the same link,
 * on this browser, goes straight to the quote. The welcome gift picked is kept with the link, so a
 * reload keeps it; the checkout checks it again either way.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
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
  /** Play the opening on a first visit. On unless a caller turns it off. */
  intro?: boolean;
}

const seenKey = (token: string) => `handy.quote.seen.${token}`;
const giftKey = (token: string) => `handy.quote.gift.${token}`;

/** Storage that may be missing or refuse: a private window, or blocked site data. The page works without it. */
function stored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Nothing to keep it in: the page carries on without it.
  }
}

export function QuoteApp({ token, search = '', api, onPay, intro = true }: QuoteAppProps) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 10_000 } } }));
  const client = useMemo(() => createQuoteClient({ token, ...api }), [token, api]);
  const [staging, setStaging] = useState(() => intro && stored(seenKey(token)) === null);
  const [gift, setGift] = useState<string | null>(() => stored(giftKey(token)));
  const changeGift = useCallback(
    (next: string | null) => {
      setGift(next);
      store(giftKey(token), next);
    },
    [token],
  );
  const introDone = useCallback(
    (picked: string | null) => {
      store(seenKey(token), '1');
      if (picked) changeGift(picked);
      setStaging(false);
    },
    [token, changeGift],
  );
  return (
    <QueryClientProvider client={queries}>
      <QuotePage
        client={client}
        returnedFromPaying={new URLSearchParams(search).get('paid') === '1'}
        onPay={onPay}
        intro={staging}
        onIntroDone={introDone}
        gift={gift}
        onGiftChange={changeGift}
      />
    </QueryClientProvider>
  );
}
