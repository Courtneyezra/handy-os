/**
 * The quote page as its own small app: no session, no shell, nothing of the signed-in app. Whoever
 * holds the link is shown the quote, so the page loads no login provider at all.
 *
 * The link opens on a skeleton of the quote and then the page the API names for it: the price-first
 * page, which is the standard page unless the founder chooses another, or one of the page test's
 * other arms, the Express page (docs/handover/quote-express) or the page that was live before it. A
 * first visit to a link, on this browser, is welcomed once. The welcome gift picked (or declined)
 * is kept with the link, so a reload keeps it; the checkout checks it again either way. Nothing
 * else is kept in the browser, and nothing that names the customer.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { createQuoteClient } from './api';
import { QuoteRouter } from './express/QuoteRouter';
import { loadStripeCard, loadStripeWallet } from './express/stripeWallet';
import type { CardLoader, WalletLoader } from './express/wallet';

export { quoteTokenOf } from './token';

export interface QuoteAppProps {
  token: string;
  /**
   * The address's query string: `?paid=1` is the customer coming back from paying, and `?paid=0`
   * back from the card page by its back link, without paying.
   */
  search?: string;
  api?: { baseUrl?: string; fetch?: typeof fetch };
  onPay?: (payUrl: string) => void;
  /** Play the opening on a first visit. On unless a caller turns it off. */
  intro?: boolean;
  /** Load the payment provider's wallet. The provider's own script unless a caller gives another. */
  loadWallet?: WalletLoader;
  /** Load the payment provider's card fields, the same way. */
  loadCard?: CardLoader;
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

export function QuoteApp({
  token,
  search = '',
  api,
  onPay,
  intro = true,
  loadWallet = loadStripeWallet,
  loadCard = loadStripeCard,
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
  const paid = new URLSearchParams(search).get('paid');
  return (
    <QueryClientProvider client={queries}>
      <QuoteRouter
        client={client}
        returnedFromPaying={paid === '1'}
        leftPaying={paid === '0'}
        onPay={pay}
        firstVisit={firstVisit}
        onSeen={seen}
        storedGift={gift}
        onGiftChange={changeGift}
        loadWallet={loadWallet}
        loadCard={loadCard}
        live={{ intro: staging, onIntroDone: introDone, gift }}
      />
    </QueryClientProvider>
  );
}
