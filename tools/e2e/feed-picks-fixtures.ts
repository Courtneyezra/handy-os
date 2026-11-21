/**
 * The customer-picks side of the Feed for the iPhone journey: typed stand-ins for what the API says
 * about a post once `picks-claims` lands its contract (draft 1). The spec lays them over the real
 * Feed answer (Playwright routes) and plays the three commands, so the real screen runs against the
 * real posts.
 */
import type { FeedPicks } from '@handy-os/contracts';

const base: FeedPicks = {
  jobId: '00000000-0000-4000-8000-000000000001',
  state: 'unavailable',
  action: 'none',
  why: null,
  urgent: false,
  handyPricePence: 20500,
  handyPayPence: 14350,
  day: null,
  slot: null,
  band: { minPence: 18500, maxPence: 22500 },
  extras: ['Reseal round the shower tray', 'Tighten loose door handles', 'Bleed the radiators'],
  soonest: { day: '2026-12-03', slot: 'am' },
  offersCloseAt: null,
  offersStanding: 0,
  yourOffer: null,
  yourClaim: null,
  barredUntil: null,
};

export const OPEN: FeedPicks = { ...base, state: 'open', action: 'offer' };

export const CLAIMABLE: FeedPicks = {
  ...base,
  state: 'claimable',
  action: 'claim',
  day: '2026-12-03',
  slot: 'am',
};

export const NOT_PICKED: FeedPicks = {
  ...base,
  state: 'not_picked',
  yourOffer: {
    offerId: 'o1',
    pricePence: 20500,
    payPence: 14350,
    day: '2026-12-05',
    slot: 'am',
    extra: 'Bleed the radiators',
    expiresAt: '2026-11-22T10:00:00.000Z',
    status: 'not_picked',
    outcome: 'sooner_date',
    wonBy: 'Dev',
    slotHeld: false,
  },
};

export const TAKEN: FeedPicks = { ...base, state: 'taken', why: 'taken', day: '2026-12-03', slot: 'am' };

export const putForward = (extra: string, pricePence: number): FeedPicks => ({
  ...base,
  state: 'put_forward',
  why: 'already_offered',
  yourOffer: {
    offerId: 'o2',
    pricePence,
    payPence: Math.round(pricePence * 0.7),
    day: '2026-12-03',
    slot: 'am',
    extra,
    expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
    status: 'standing',
    outcome: null,
    wonBy: null,
    slotHeld: true,
  },
});

export const WON: FeedPicks = {
  ...base,
  state: 'claimed',
  why: 'held_by_you',
  day: '2026-12-03',
  slot: 'am',
  yourClaim: { day: '2026-12-03', slot: 'am', dropBars: true },
};
