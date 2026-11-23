/**
 * Everything the two pages share about customer picks: the offers read live, the selection, and
 * booking the selected handyman on the day picked.
 */
import { useClock } from '../../lib/clock';
import type {
  PaymentOption,
  QuoteCheckoutRequest,
  QuoteCheckoutStarted,
  QuotePageView,
} from '@handy-os/contracts';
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
  /** The fifteen minutes for offers have not ended. */
  windowOpen: boolean;
  /** The day (YYYY-MM-DD) picked in the selected handyman's diary: his held day until she taps another. */
  day: string | null;
  /**
   * Hold the selected handyman on the day picked, on his price for the lines she keeps (`declined`
   * are the ones she crossed out), and start the one payment, paid in place on his sheet. Refused as
   * the API refuses it; the offers are read again then.
   */
  begin: (paymentOption: PaymentOption, declined?: readonly string[]) => Promise<QuoteCheckoutStarted>;
  /** The words for a refusal of `begin`. */
  refusal: (error: QuoteFailure) => string;
}

export function usePicksPage(client: QuoteClient): PicksPage | null {
  const read = usePicks(client);
  const view = read.data ?? null;
  const selection = usePickSelection(view?.offers ?? []);
  const clock = useClock();
  const [now, setNow] = useState(() => clock().getTime());
  const ends = view?.offersCloseAt ? Date.parse(view.offersCloseAt) : null;
  useEffect(() => {
    if (ends === null || now >= ends) return;
    const timer = setTimeout(() => setNow(clock().getTime()), Math.min(ends - now, 30_000) + 50);
    return () => clearTimeout(timer);
  }, [ends, now, clock]);
  const offer = selection.offer;
  const day = selection.day;
  if (!view || !client.picks) return null;
  return {
    view,
    selection,
    windowOpen: ends !== null && now < ends,
    day,
    begin: async (paymentOption, declined = []) => {
      if (!offer || !day || !client.bookOffer) throw new QuoteFailure(409, 'offer_gone');
      // Another of his days than the one his offer holds: named, with its first part of the day.
      const other = day === offer.day ? null : (offer.days.find((d) => d.day === day) ?? null);
      try {
        return await client.bookOffer(offer.id, {
          paymentOption,
          ...(other ? { day: other.day, slot: other.slots[0] } : {}),
          ...(declined.length > 0 ? { declined: [...declined] } : {}),
        });
      } catch (error) {
        void read.refetch();
        throw error;
      }
    },
    refusal: (error) =>
      ['offer_gone', 'slot_unavailable'].includes(error.code) ? PICK_GONE : COULD_NOT_BOOK_PICK,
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
  // Her kept lines and her tier or day are charged, as on the old checkout.
  const instant = (request: QuoteCheckoutRequest) => {
    const { day, slot, tier, days, declined, startWithinCancellationPeriod, paymentOption } = request;
    if (!tier && !(day && slot)) throw new QuoteFailure(422, 'slot_unavailable');
    return {
      paymentOption,
      ...(tier ? { tier, ...(days ? { days } : {}) } : { day, slot }),
      ...(declined?.length ? { declined } : {}),
      ...(startWithinCancellationPeriod ? { startWithinCancellationPeriod } : {}),
    };
  };
  return { ...client, checkout: (request) => client.bookInstant!(instant(request)) };
}
