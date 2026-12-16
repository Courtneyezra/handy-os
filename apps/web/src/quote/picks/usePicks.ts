/**
 * Customer picks, as both pages read it: Handy's price or guide range behind the link, and booking
 * Handy's price.
 *
 * The page asks again now and then: the days an eligible handyman has move, and so does who holds a
 * booked job. The hook reads and decides nothing; every figure is the API's.
 */
import { useQuery } from '@tanstack/react-query';
import type { QuoteBookInstantRequest, QuoteCheckoutRequest, QuotePicksView } from '@handy-os/contracts';
import { QuoteFailure, type QuoteClient } from '../api';
import { modelOf, type PicksModel } from './model';

export const PICKS_QUERY_KEY = ['quote-picks'] as const;
export const PICKS_POLL_MS = 30_000;

/** The one read of the customer-picks view, which the page and the ask of an earlier time share. */
export const picksQuery = (client: QuoteClient) => ({
  queryKey: PICKS_QUERY_KEY,
  queryFn: () => client.picks!(),
  // A page served by an API without the picks model simply has none.
  enabled: Boolean(client.picks),
  retry: (failures: number, error: Error) =>
    !(error instanceof QuoteFailure && error.status >= 400) && failures < 2,
  // A price a person approved, or a job a handyman holds, is asked again only while an ask is running.
  refetchInterval: (query: { state: { data?: QuotePicksView | undefined } }) =>
    query.state.data && (!query.state.data.held || query.state.data.earlier) ? PICKS_POLL_MS : false,
});

/** The customer-picks page; null when the link has none; undefined until the first read has answered. */
export function usePicks(client: QuoteClient): PicksModel | null | undefined {
  const read = useQuery({
    ...picksQuery(client),
    // A price a person approved, or a job a handyman holds, is the ordinary quote page.
    select: (view) => (view.held ? null : modelOf(view)),
  });
  if (!client.picks) return null;
  if (read.isPending) return undefined;
  return read.data ?? null;
}

/**
 * The client the Express page pays through. With Handy's price on offer (instant mode) the booking
 * goes to the picks route for it, on the day chosen; otherwise the page's own checkout stands.
 */
export function payingThrough(client: QuoteClient, instantOffered: boolean): QuoteClient {
  if (!instantOffered || !client.bookInstant) return client;
  // Her kept lines, her tier and its days are charged, as on the old checkout. Pick a Day carries a
  // day and its part beside the tier: the booking refuses it without them. Priority on Handy's price
  // is the tier alone (a day sent with it is refused), but for today, which carries today and its
  // part; Let us pick is the tier with the days she crossed out; on a job a handyman leads Priority
  // carries a day.
  const instant = (request: QuoteCheckoutRequest & Pick<QuoteBookInstantRequest, 'notDays'>) => {
    const {
      day,
      slot,
      tier,
      days,
      notDays,
      declined,
      options,
      gift,
      tenant,
      startWithinCancellationPeriod,
      marketingConsent,
      paymentOption,
    } = request;
    if (!tier && !(day && slot)) throw new QuoteFailure(422, 'slot_unavailable');
    return {
      paymentOption,
      ...(tier ? { tier } : {}),
      ...(days ? { days } : {}),
      ...(notDays ? { notDays } : {}),
      ...(day && slot ? { day, slot } : {}),
      ...(declined?.length ? { declined } : {}),
      ...(options?.length ? { options } : {}),
      ...(gift ? { gift } : {}),
      ...(tenant ? { tenant } : {}),
      ...(startWithinCancellationPeriod ? { startWithinCancellationPeriod } : {}),
      ...(marketingConsent ? { marketingConsent } : {}),
    };
  };
  return {
    ...client,
    checkout: (request) => client.bookInstant!(instant(request)),
    ...(client.bookInstantWallet
      ? { checkoutWallet: (request: QuoteCheckoutRequest) => client.bookInstantWallet!(instant(request)) }
      : {}),
  };
}
