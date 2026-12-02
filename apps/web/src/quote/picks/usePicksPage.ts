/**
 * Everything the two pages share about customer picks: the offers read live, the selection, and
 * booking the selected handyman on the day picked.
 */
import { useClock } from '../../lib/clock';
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
/** The booking's refusal when the job has no full service address on record. */
const ADDRESS_NEEDED = 'service_address_required';

export interface PicksPage {
  view: PicksModel;
  selection: PickSelection;
  /** The fifteen minutes for offers have not ended. */
  windowOpen: boolean;
  /** The day (YYYY-MM-DD) picked in the selected handyman's diary: his held day until she taps another. */
  day: string | null;
  busy: boolean;
  problem: string | null;
  /** What the last booking failed with, for the page's own record of it. */
  error: unknown;
  /**
   * Book the selected handyman on his price for the lines she keeps (`declined` are the ones she
   * crossed out). `onAddressNeeded` runs when the booking is refused for want of the job's full
   * address: the sheet asks for it, and no problem is set.
   */
  book: (declined?: readonly string[], onAddressNeeded?: () => void) => void;
}

/** The customer-picks page; null when the link has none; undefined until the first read has answered. */
export function usePicksPage(
  client: QuoteClient,
  onPay: (payUrl: string) => void,
): PicksPage | null | undefined {
  const read = usePicks(client);
  const view = read.data ?? null;
  const selection = usePickSelection(view?.offers ?? []);
  const [problem, setProblem] = useState<string | null>(null);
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
  const pay = useMutation({
    mutationFn: (pick: { offer: PickOffer; day: string; declined: readonly string[] }) => {
      // Another of his days than the one his offer holds: named, with its first part of the day.
      const other =
        pick.day === pick.offer.day ? null : (pick.offer.days.find((d) => d.day === pick.day) ?? null);
      return client.bookOffer!(pick.offer.id, {
        paymentOption: 'deposit_then_balance',
        ...(other ? { day: other.day, slot: other.slots[0] } : {}),
        ...(pick.declined.length > 0 ? { declined: [...pick.declined] } : {}),
      });
    },
    onSuccess: (started) => onPay(started.payUrl),
    onError: (error) => {
      const code = error instanceof QuoteFailure ? error.code : '';
      setProblem(
        code === ADDRESS_NEEDED
          ? null
          : ['offer_gone', 'slot_unavailable'].includes(code)
            ? PICK_GONE
            : COULD_NOT_BOOK_PICK,
      );
      void read.refetch();
    },
  });
  if (!client.picks) return null;
  if (read.isPending) return undefined;
  if (!view) return null;
  return {
    view,
    selection,
    windowOpen: ends !== null && now < ends,
    day,
    busy: pay.isPending,
    problem,
    error: pay.error,
    book: (declined = [], onAddressNeeded) => {
      if (!offer || !day || pay.isPending || !client.bookOffer) return;
      setProblem(null);
      pay.mutate(
        { offer, day, declined },
        {
          onError: (error) => {
            if (error instanceof QuoteFailure && error.code === ADDRESS_NEEDED) onAddressNeeded?.();
          },
        },
      );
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
  // Her kept lines, her tier and its days are charged, as on the old checkout. Pick a Day carries a
  // day and its part beside the tier: the booking refuses it without them. Priority on Handy's price
  // is the tier alone (a day sent with it is refused); on a job a handyman leads it carries a day.
  const instant = (request: QuoteCheckoutRequest) => {
    const { day, slot, tier, days, declined, startWithinCancellationPeriod, paymentOption } = request;
    if (!tier && !(day && slot)) throw new QuoteFailure(422, 'slot_unavailable');
    return {
      paymentOption,
      ...(tier ? { tier } : {}),
      ...(days ? { days } : {}),
      ...(day && slot ? { day, slot } : {}),
      ...(declined?.length ? { declined } : {}),
      ...(startWithinCancellationPeriod ? { startWithinCancellationPeriod } : {}),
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
