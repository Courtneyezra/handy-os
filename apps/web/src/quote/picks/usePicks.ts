/**
 * The named offers behind the link, read while they are still arriving.
 *
 * The page asks every few seconds until three have arrived or the ten-minute window has ended, and
 * then only now and then: an offer binds for a day, so one may still lapse or come late. The hook
 * reads and decides nothing; the order, the cap of three and every figure are the API's.
 */
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { inShownOrder, type PickOffer, type PicksView } from './contract';

export const PICKS_QUERY_KEY = ['quote-picks'] as const;
export const PICKS_POLL_MS = 5_000;
export const PICKS_SLOW_POLL_MS = 30_000;

export function usePicks(client: QuoteClient): UseQueryResult<PicksView | null> {
  return useQuery({
    queryKey: PICKS_QUERY_KEY,
    // A page served by an API without the picks model simply has none.
    queryFn: () => (client.picks ? client.picks() : Promise.resolve(null)),
    retry: (failures, error) => !(error instanceof QuoteFailure && error.status >= 400) && failures < 2,
    refetchInterval: (query) => {
      const picks = query.state.data;
      if (!picks) return false;
      const open = picks.windowEndsAt ? Date.now() < Date.parse(picks.windowEndsAt) : false;
      return picks.offers.length < 3 && open ? PICKS_POLL_MS : PICKS_SLOW_POLL_MS;
    },
  });
}

/** Which handyman the customer has selected, and which of his days: nobody means the first available. */
export interface PickSelection {
  offer: PickOffer | null;
  /** The index of the day in his diary. */
  dayIndex: number;
  select: (id: string | null) => void;
  pickDay: (index: number) => void;
}

export function usePickSelection(offers: readonly PickOffer[]): PickSelection {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dayIndex, setDayIndex] = useState(0);
  const shown = inShownOrder(offers);
  // An offer that has lapsed or been withdrawn is no longer one he can pick.
  const offer = shown.find((o) => o.id === selectedId) ?? null;
  return {
    offer,
    dayIndex: offer ? Math.min(dayIndex, offer.days.length - 1) : 0,
    select: (id) => {
      setSelectedId(id);
      setDayIndex(0);
    },
    pickDay: setDayIndex,
  };
}
