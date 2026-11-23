/**
 * Invented offers for the picks tests and the e2e fixture server. The cast is the journeys':
 * Dev and Tariq are rated, Joel is new. Every figure is made up.
 */
import { QuotePicksView } from '@handy-os/contracts';
import type { QuoteClient } from '../api';

const offer = (over: Record<string, unknown>, handyman: Record<string, unknown>) => ({
  slot: 'am',
  expiresAt: '2026-10-07T10:00:00.000Z',
  bookable: true,
  ...over,
  availableDays: over.availableDays ?? [{ day: over.day, slots: ['am'] }],
  handyman: { photoUrl: null, newToHandy: false, ...handyman },
});

/** Offers as the API answers them (`QuotePicksView.offers`). */
export const DEV = offer(
  {
    offerId: 'a1111111-1111-4111-8111-111111111111',
    totalPence: 18_900,
    depositPence: 5_700,
    day: '2026-10-14',
    // His free days, soonest first, his held day (14th) among them.
    availableDays: [
      { day: '2026-10-09', slots: ['am', 'pm'] },
      { day: '2026-10-12', slots: ['pm'] },
      { day: '2026-10-14', slots: ['am'] },
      { day: '2026-10-15', slots: ['am'] },
    ],
    freeExtra: 'Reseal round the shower tray',
  },
  { firstName: 'Dev', rating: 4.9, jobsDone: 212, distanceMiles: 1.8 },
);
export const TARIQ = offer(
  {
    offerId: 'a2222222-2222-4222-8222-222222222222',
    totalPence: 18_000,
    depositPence: 5_400,
    day: '2026-10-16',
    freeExtra: 'Tighten loose door handles',
  },
  { firstName: 'Tariq', rating: 4.7, jobsDone: 96, distanceMiles: 3.1 },
);
export const JOEL = offer(
  {
    offerId: 'a3333333-3333-4333-8333-333333333333',
    totalPence: 21_000,
    depositPence: 6_300,
    day: '2026-10-13',
    freeExtra: 'Bleed the radiators',
  },
  { firstName: 'Joel', rating: null, newToHandy: true, jobsDone: 0, distanceMiles: 4.4 },
);

export const picksView = (over: Record<string, unknown> = {}): QuotePicksView => {
  const guide = over.mode === 'guide';
  return QuotePicksView.parse({
    held: false,
    mode: 'instant',
    jobs: ['Fix the dripping kitchen tap', 'Put up three shelves'],
    instant: guide
      ? null
      : { totalPence: 20_000, depositPence: 6_000, fastTrack: null, checkFirst: false, days: [] },
    guide: guide ? { lowPence: 18_000, highPence: 22_000 } : null,
    offers: [],
    offersCloseAt: '2026-10-06T10:15:00.000Z',
    pricesComing: false,
    handymenLooking: 4,
    booked: null,
    ...over,
  });
};

export interface FakePicks {
  view: QuotePicksView;
  /** What the picks read answers with jobs crossed off; the plain view when unset. */
  kept?: QuotePicksView;
  instantBookings: Record<string, unknown>[];
  offerBookings: Record<string, unknown>[];
  reads: number;
  /** What a booking's started payment answers as its amount; 6,000 pence unless a test sets it. */
  amountPence?: number;
}

/** A client that carries the picks routes over another, and keeps what was booked. */
export function withPicks(client: QuoteClient, start: QuotePicksView): QuoteClient & { fake: FakePicks } {
  const fake: FakePicks = { view: start, instantBookings: [], offerBookings: [], reads: 0 };
  const started = (path: string, amountPence: number) => ({
    clientSecret: `pi_${path}_secret_invented`,
    amountPence: fake.amountPence ?? amountPence,
    holdExpiresAt: '2026-10-06T10:31:00.000Z',
  });
  return {
    ...client,
    fake,
    picks: async (declined = []) => {
      fake.reads += 1;
      return declined.length && fake.kept ? fake.kept : fake.view;
    },
    bookInstant: async (request) => {
      fake.instantBookings.push(request);
      // What Handy's price comes to for her choice, as the page's own checkout prices it.
      const { amountPence } = await client.checkout(request);
      return started('instant', amountPence);
    },
    bookOffer: async (offerId, request) => {
      fake.offerBookings.push({ offerId, ...request });
      const offer = [...(fake.kept?.offers ?? []), ...fake.view.offers].find((o) => o.offerId === offerId);
      const due =
        request.paymentOption === 'pay_in_full'
          ? (offer?.payInFullPence ?? offer?.totalPence)
          : offer?.depositPence;
      return started('offer', due ?? 6_000);
    },
  };
}
