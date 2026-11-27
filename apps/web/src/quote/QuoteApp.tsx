/**
 * The quote page as its own small app: no session, no shell, nothing of the signed-in app. Whoever
 * holds the link is shown the quote, so the page loads no login provider at all.
 *
 * The link opens on a skeleton of the quote and then the Express page (docs/handover/quote-express),
 * or the page that was live before it where the API puts the link in that arm of the A/B test. A
 * first visit to a link, on this browser, is welcomed once. The welcome gift picked (or declined)
 * is kept with the link, so a reload keeps it; the checkout checks it again either way. Nothing
 * else is kept in the browser, and nothing that names the customer.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { createQuoteClient } from './api';
import { QuoteRouter } from './express/QuoteRouter';
import { loadStripeWallet } from './express/stripeWallet';
import type { WalletLoader } from './express/wallet';

export { quoteTokenOf } from './token';

export interface QuoteAppProps {
  token: string;
  /** The address's query string: `?paid=1` is the customer coming back from paying. */
  search?: string;
  api?: { baseUrl?: string; fetch?: typeof fetch };
  onPay?: (payUrl: string) => void;
  /** Play the opening on a first visit. On unless a caller turns it off. */
  intro?: boolean;
  /** Load the payment provider's wallet. The provider's own script unless a caller gives another. */
  loadWallet?: WalletLoader;
}

const seenKey = (token: string) => `handy.quote.seen.${token}`;
const giftKey = (token: string) => `handy.quote.gift.${token}`;
/** The handymen's prices she has seen on this link: their offer ids only, never a name or a price. */
const offersKey = (token: string) => `handy.quote.offers.${token}`;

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

/** The kept offer ids, or null when none are kept or what is kept is not a list of them. */
function offerIds(kept: string | null): string[] | null {
  if (kept === null) return null;
  try {
    const ids: unknown = JSON.parse(kept);
    return Array.isArray(ids) && ids.every((id) => typeof id === 'string') ? ids : null;
  } catch {
    return null;
  }
}

export function QuoteApp({
  token,
  search = '',
  api,
  onPay,
  intro = true,
  loadWallet = loadStripeWallet,
}: QuoteAppProps) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 10_000 } } }));
  const client = useMemo(() => createQuoteClient({ token, ...api }), [token, api]);
  const [firstVisit] = useState(() => intro && stored(seenKey(token)) === null);
  const [staging, setStaging] = useState(firstVisit);
  const [gift, setGift] = useState<string | null>(() => stored(giftKey(token)));
  const changeGift = useCallback(
    (next: string | null) => {
      setGift(next);
      store(giftKey(token), next);
    },
    [token],
  );
  const seen = useCallback(() => store(seenKey(token), '1'), [token]);
  const [seenOffers] = useState<string[] | null>(() => offerIds(stored(offersKey(token))));
  const offersSeen = useCallback((ids: string[]) => store(offersKey(token), JSON.stringify(ids)), [token]);
  const introDone = useCallback(
    (picked: string | null) => {
      seen();
      if (picked) changeGift(picked);
      setStaging(false);
    },
    [seen, changeGift],
  );
  const pay = useCallback(
    (url: string) => (onPay ?? ((to: string) => window.location.assign(to)))(url),
    [onPay],
  );
  return (
    <QueryClientProvider client={queries}>
      <QuoteRouter
        client={client}
        returnedFromPaying={new URLSearchParams(search).get('paid') === '1'}
        onPay={pay}
        firstVisit={firstVisit}
        onSeen={seen}
        seenOffers={seenOffers}
        onOffersSeen={offersSeen}
        storedGift={gift}
        onGiftChange={changeGift}
        loadWallet={loadWallet}
        live={{ intro: staging, onIntroDone: introDone, gift }}
      />
    </QueryClientProvider>
  );
}
