/**
 * Invented picks views for the picks tests and the e2e fixture server. Every figure is made up.
 */
import { QuotePicksView } from '@handy-os/contracts';
import type { QuoteClient } from '../api';

export const picksView = (over: Record<string, unknown> = {}): QuotePicksView => {
  const guide = over.mode === 'guide';
  return QuotePicksView.parse({
    held: false,
    mode: 'instant',
    jobs: ['Fix the dripping kitchen tap', 'Put up three shelves'],
    instant: guide
      ? null
      : {
          totalPence: 20_000,
          depositPence: 6_000,
          fastTrack: null,
          checkFirst: false,
          days: [],
          priority: null,
          flexible: null,
        },
    guide: guide ? { lowPence: 18_000, highPence: 22_000 } : null,
    booked: null,
    ...over,
  });
};

export interface FakePicks {
  view: QuotePicksView;
  /** What the picks read answers with jobs crossed off; the plain view when unset. */
  kept?: QuotePicksView;
  instantBookings: Record<string, unknown>[];
  reads: number;
}

/** A client that carries the picks routes over another, and keeps what was booked. */
export function withPicks(client: QuoteClient, start: QuotePicksView): QuoteClient & { fake: FakePicks } {
  const fake: FakePicks = { view: start, instantBookings: [], reads: 0 };
  return {
    ...client,
    fake,
    picks: async (declined = []) => {
      fake.reads += 1;
      return declined.length && fake.kept ? fake.kept : fake.view;
    },
    bookInstant: async (request) => {
      fake.instantBookings.push(request);
      return {
        payUrl: 'https://pay.example.invalid/instant',
        amountPence: 6_000,
        holdExpiresAt: '2026-10-06T10:31:00.000Z',
      };
    },
  };
}
