/**
 * Everything the two pages share about customer picks: the offers read live, the selection, and
 * booking the selected handyman on the day picked.
 */
import { useMutation } from '@tanstack/react-query';
import type { QuoteCheckoutRequest, QuotePageView } from '@handy-os/contracts';
import { useEffect, useState } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import type { PickOffer, PicksModel } from './model';
import { usePickSelection, usePicks, type PickSelection } from './usePicks';

export const COULD_NOT_BOOK_PICK =
  'We could not book that handyman just now. Please check his price and day and try again.';
export const PICK_GONE =
  'That offer is no longer available. Please choose another handyman, or Handy’s own price.';

export interface PicksPage {
  view: PicksModel;
  selection: PickSelection;
  /** The ten minutes for offers have not ended. */
  windowOpen: boolean;
  /** The day (YYYY-MM-DD) picked in the selected handyman's diary. */
  day: string | null;
  busy: boolean;
  problem: string | null;
  book: () => void;
}

export function usePicksPage(client: QuoteClient, onPay: (payUrl: string) => void): PicksPage | null {
  const read = usePicks(client);
  const view = read.data ?? null;
  const selection = usePickSelection(view?.offers ?? []);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const ends = view?.offersCloseAt ? Date.parse(view.offersCloseAt) : null;
  useEffect(() => {
    if (ends === null || now >= ends) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(ends - now, 30_000) + 50);
    return () => clearTimeout(timer);
  }, [ends, now]);
  const offer = selection.offer;
  const day = offer?.day ?? null;
  const pay = useMutation({
    mutationFn: (pick: { offer: PickOffer }) =>
      client.bookOffer!(pick.offer.id, { paymentOption: 'deposit_then_balance' }),
    onSuccess: (started) => onPay(started.payUrl),
    onError: (error) => {
      setProblem(
        error instanceof QuoteFailure && ['offer_gone', 'slot_unavailable'].includes(error.code)
          ? PICK_GONE
          : COULD_NOT_BOOK_PICK,
      );
      void read.refetch();
    },
  });
  if (!view || !client.picks) return null;
  return {
    view,
    selection,
    windowOpen: ends !== null && now < ends,
    day,
    busy: pay.isPending,
    problem,
    book: () => {
      if (!offer || !day || pay.isPending || !client.bookOffer) return;
      setProblem(null);
      pay.mutate({ offer });
    },
  };
}

/** The page as the selected handyman's: the section "Meet your handyman" follows the selection. */
export function viewAs(view: QuotePageView, offer: PickOffer | null): QuotePageView {
  if (!offer) return view;
  return {
    ...view,
    handymanName: offer.firstName,
    skin: {
      name: offer.firstName,
      photoUrl: offer.photoUrl,
      intro: null,
      trades: [],
    },
  };
}

/**
 * The client the Express page pays through. With Handy's price on offer (instant mode) the booking
 * goes to the picks route for it, on the day chosen; otherwise the page's own checkout stands.
 */
export function payingThrough(client: QuoteClient, instantOffered: boolean): QuoteClient {
  if (!instantOffered || !client.bookInstant) return client;
  const slotOf = (request: QuoteCheckoutRequest) => request.slot ?? 'am';
  const dayOf = (request: QuoteCheckoutRequest) => request.day ?? request.days?.[0];
  const instant = (request: QuoteCheckoutRequest) => {
    const day = dayOf(request);
    if (!day) throw new QuoteFailure(422, 'slot_unavailable');
    return { day, slot: slotOf(request), paymentOption: request.paymentOption };
  };
  return {
    ...client,
    checkout: (request) => client.bookInstant!(instant(request)),
    ...(client.bookInstantWallet
      ? { checkoutWallet: (request: QuoteCheckoutRequest) => client.bookInstantWallet!(instant(request)) }
      : {}),
  };
}
