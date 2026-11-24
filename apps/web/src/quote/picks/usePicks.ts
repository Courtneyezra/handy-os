/**
 * The named offers behind the link, read while they are still arriving.
 *
 * The page asks every few seconds until three have arrived or the ten-minute window has ended, and
 * then only now and then: an offer binds for a day, so one may still lapse or come late. The hook
 * reads and decides nothing; the order, the cap of three and every figure are the API's.
 */
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';
import { useClock } from '../../lib/clock';
import { QuoteFailure, type QuoteClient } from '../api';
import { inShownOrder, modelOf, type PickOffer, type PicksModel } from './model';

export const PICKS_QUERY_KEY = ['quote-picks'] as const;
export const PICKS_POLL_MS = 5_000;
export const PICKS_SLOW_POLL_MS = 30_000;

export function usePicks(client: QuoteClient): UseQueryResult<PicksModel | null> {
  const clock = useClock();
  return useQuery({
    queryKey: PICKS_QUERY_KEY,
    // A page served by an API without the picks model simply has none.
    queryFn: async () => {
      if (!client.picks) return null;
      const view = await client.picks();
      // A price a person approved, or a job a handyman holds, is the ordinary quote page.
      return view.held ? null : modelOf(view);
    },
    retry: (failures, error) => !(error instanceof QuoteFailure && error.status >= 400) && failures < 2,
    refetchInterval: (query) => {
      const picks = query.state.data;
      if (!picks) return false;
      const open = picks.offersCloseAt ? clock().getTime() < Date.parse(picks.offersCloseAt) : false;
      return picks.offers.length < 3 && open ? PICKS_POLL_MS : PICKS_SLOW_POLL_MS;
    },
  });
}

/** Which handyman the customer has selected, and which of his days: nobody means the first available. */
export interface PickSelection {
  offer: PickOffer | null;
  /** The day she picked for him: his held day until she taps another of his days. Null with nobody. */
  day: string | null;
  /** Select a handyman (null: the first available), on one of his days; his held day when none is named. */
  select: (id: string | null, day?: string) => void;
}

export function usePickSelection(offers: readonly PickOffer[]): PickSelection {
  const [selected, setSelected] = useState<{ id: string | null; day: string | null }>({
    id: null,
    day: null,
  });
  const shown = inShownOrder(offers);
  // An offer that has lapsed or been withdrawn is no longer one he can pick.
  const offer = shown.find((o) => o.id === selected.id) ?? null;
  // A day no longer among his is no longer one to book him on: back to his held day.
  const day = offer
    ? selected.day && offer.days.some((d) => d.day === selected.day)
      ? selected.day
      : offer.day
    : null;
  return {
    offer,
    day,
    select: (id, picked) => setSelected({ id, day: picked ?? null }),
  };
}
