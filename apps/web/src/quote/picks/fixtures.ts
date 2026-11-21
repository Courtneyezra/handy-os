/**
 * Invented offers for the picks tests and the e2e fixture server. The cast is the journeys':
 * Dev and Tariq are rated, Joel is new. Every figure is made up.
 */
import { PicksView, type PickBookRequest } from './contract';
import type { QuoteClient } from '../api';

const offer = (over: Record<string, unknown>, handyman: Record<string, unknown>) => ({
  slot: 'am',
  expiresAt: '2026-10-07T10:00:00.000Z',
  ...over,
  handyman: { photoUrl: null, newToHandy: false, ...handyman },
});

/** Offers as the API answers them (`QuotePicksView.offers`). */
export const DEV = offer(
  {
    offerId: 'offer-dev',
    totalPence: 18_900,
    depositPence: 5_700,
    day: '2026-10-14',
    freeExtra: 'Reseal round the shower tray',
  },
  { firstName: 'Dev', rating: 4.9, jobsDone: 212, distanceMiles: 1.8 },
);
export const TARIQ = offer(
  {
    offerId: 'offer-tariq',
    totalPence: 18_000,
    depositPence: 5_400,
    day: '2026-10-16',
    freeExtra: 'Tighten loose door handles',
  },
  { firstName: 'Tariq', rating: 4.7, jobsDone: 96, distanceMiles: 3.1 },
);
export const JOEL = offer(
  {
    offerId: 'offer-joel',
    totalPence: 21_000,
    depositPence: 6_300,
    day: '2026-10-13',
    freeExtra: 'Bleed the radiators',
  },
  { firstName: 'Joel', rating: null, newToHandy: true, jobsDone: 0, distanceMiles: 4.4 },
);

export const picksView = (over: Record<string, unknown> = {}) => {
  const guide = over.mode === 'guide';
  return PicksView.parse({
    mode: 'instant',
    jobs: ['Fix the dripping kitchen tap', 'Put up three shelves'],
    instant: guide ? null : { totalPence: 20_000, depositPence: 6_000, days: [] },
    guide: guide ? { lowPence: 18_000, highPence: 22_000 } : null,
    offers: [],
    offersCloseAt: '2026-10-06T10:10:00.000Z',
    pricesComing: false,
    booked: null,
    ...over,
  });
};

export interface FakePicks {
  view: PicksView;
  bookings: PickBookRequest[];
  reads: number;
}

/** A client that carries the picks routes over another, and keeps what was booked. */
export function withPicks(client: QuoteClient, start: PicksView): QuoteClient & { fake: FakePicks } {
  const fake: FakePicks = { view: start, bookings: [], reads: 0 };
  return {
    ...client,
    fake,
    picks: async () => {
      fake.reads += 1;
      return fake.view;
    },
    bookPick: async (request) => {
      fake.bookings.push(request);
      return { payUrl: 'https://pay.example.invalid/pick' };
    },
  };
}
