/**
 * Test fixtures for the Express page: an invented quote with every date tier, a welcome gift, the
 * priced add-ons and a wallet, and a client that prices a choice the way the API does, from its
 * own table. Every figure is made up; none is a real quote. Used by tests only.
 */
import {
  QUOTE_PAGE_BASELINE,
  QuotePageView,
  standardQuotePresentation,
  type QuoteCheckoutRequest,
  type QuoteChoicePrice,
  type QuoteChoicePriceRequest,
  type QuotePageInteraction,
  type QuotePagePresentation,
  type QuotePageVariation,
  type QuoteServiceAddressRequest,
} from '@handy-os/contracts';
import { expect } from 'vitest';
import type { QuoteClient } from '../api';
import type {
  CardHandlers,
  CardOutcome,
  WalletApproval,
  WalletHandlers,
  WalletLoader,
  WalletStart,
} from './wallet';

export const GIFT_BATH = '11111111-1111-4111-8111-111111111111';
export const GIFT_PICTURES = '22222222-2222-4222-8222-222222222222';
export const GIFT_HANDLES = '33333333-3333-4333-8333-333333333333';
/** The provider's secret for a payment the fake API started: what the page confirms it with. */
export const CLIENT_SECRET = 'pi_invented_secret_invented';

const line = (key: string, description: string, pricePence: number) => ({
  key,
  answer: null,
  description,
  pricePence,
  includesMaterials: false,
  notIncluded: [],
});

/** Every tier's deposit is the fake API's own rule (30% to the pound), so the page and the price route agree. */
const tier = (over: Record<string, unknown>) => ({
  label: 'Pick a Day',
  summary: 'Pick the exact date',
  chooser: 'exact_date',
  discountBps: 0,
  discountLabel: 'Full price',
  maxDates: 1,
  windowDays: 1,
  confirmNoticeHours: 0,
  popular: false,
  totalPence: 19_900,
  discountPence: 0,
  depositPence: 6_000,
  payInFull: { duePence: 19_400, discountPence: 500 },
  days: [],
  ...over,
});

/** A small visit of three jobs for a new customer: Mon 12 to Fri 23 Oct 2026, nearby on the 14th, 16th and 20th. */
export const EXPRESS_VIEW = QuotePageView.parse({
  state: 'open',
  business: { name: 'Handy Services', vatNumber: 'GB000000009', whatsapp: '+447700900123' },
  customerFirstName: 'Priya',
  handymanName: 'Alex',
  skin: { name: 'Alex', photoUrl: null, intro: null },
  jobTitle: 'Fix the tap and put up shelves',
  quote: {
    explanation: null,
    answerable: true,
    versionId: '44444444-4444-4444-8444-444444444444',
    headline: null,
    message: null,
    bullets: [],
    lines: [
      line('tap', 'Fix the dripping kitchen tap', 7_100),
      line('shelves', 'Put up three shelves', 6_800),
      line('door', 'Ease the sticking back door', 6_000),
    ],
    totalPence: 19_900,
    vatPence: 3_317,
    deposit: { duePence: 6_000, balancePence: 13_900 },
    payInFull: { duePence: 19_400, discountPence: 500 },
    estimatedMinutes: 150,
    dateTiers: [
      tier({
        tier: 'priority',
        label: 'Priority',
        summary: 'Next working day or within 48 hours',
        totalPence: 23_700,
        premiumPence: 3_800,
        premiumLabel: '+20% on labour',
        depositPence: 7_100,
        payInFull: { duePence: 23_100, discountPence: 600 },
        days: [{ day: '2026-10-07', slots: ['am', 'pm'], reason: null }],
      }),
      tier({
        tier: 'pick_a_day',
        days: [
          { day: '2026-10-12', slots: ['am', 'pm'], reason: null },
          { day: '2026-10-13', slots: ['am', 'pm'], reason: null },
          { day: '2026-10-15', slots: ['am'], reason: null },
          {
            day: '2026-10-19',
            slots: ['am', 'pm'],
            reason: null,
            band: { kind: 'new_day', pence: 2_000, label: '+£20' },
            totalPence: 21_900,
          },
        ],
      }),
      tier({
        tier: 'flex',
        label: 'Flex',
        summary: 'Up to 3 dates within 14 days',
        chooser: 'up_to_dates',
        discountBps: 1000,
        discountLabel: '−10%',
        maxDates: 3,
        windowDays: 14,
        popular: true,
        totalPence: 18_000,
        discountPence: 1_900,
        depositPence: 5_400,
        payInFull: { duePence: 17_500, discountPence: 500 },
        days: [
          { day: '2026-10-16', slots: ['am'], reason: 'Already nearby' },
          { day: '2026-10-14', slots: ['pm'], reason: 'Already nearby' },
          { day: '2026-10-20', slots: ['am'], reason: 'Already nearby' },
        ],
      }),
      tier({
        tier: 'relax',
        label: 'Relax',
        summary: 'Any 14-day window, we pick the day',
        chooser: 'business_picks',
        discountBps: 1500,
        discountLabel: '−15%',
        windowDays: 14,
        confirmNoticeHours: 24,
        totalPence: 17_100,
        discountPence: 2_800,
        depositPence: 5_100,
        payInFull: { duePence: 16_600, discountPence: 500 },
      }),
    ],
  },
  priceLockedUntil: '2026-10-08T08:14:00.000Z',
  canRefresh: false,
  dates: [
    { day: '2026-10-12', slots: ['am', 'pm'] },
    { day: '2026-10-13', slots: ['am', 'pm'] },
  ],
  checkout: null,
  booking: null,
  extraWork: null,
  trust: { rating: '4.9 from 212 reviews' },
  welcomeGift: {
    minQuotePence: 15_000,
    options: [
      {
        id: GIFT_BATH,
        label: 'Reseal your bath',
        category: 'plumbing_minor',
        listPricePence: 6_500,
        minutes: 40,
      },
      {
        id: GIFT_PICTURES,
        label: 'Hang 2 pictures',
        category: 'general_fixing',
        listPricePence: 4_500,
        minutes: 30,
      },
      {
        id: GIFT_HANDLES,
        label: 'Fix loose handles',
        category: 'carpentry',
        listPricePence: 5_000,
        minutes: 30,
      },
    ],
  },
  serviceOptions: [
    {
      option: 'photo_report',
      label: 'Photo report',
      summary: 'Before and after photos of the work.',
      fixedPence: 1_500,
      percentBps: 0,
      minutes: 15,
    },
    {
      option: 'arrival_window',
      label: 'Guaranteed 2-hour arrival window',
      summary: 'We arrive within a two-hour window.',
      fixedPence: 3_000,
      percentBps: 600,
      minutes: 0,
    },
  ],
  express: {
    variation: QUOTE_PAGE_BASELINE,
    payments: { provider: 'stripe', publishableKey: 'pk_test_invented', visitDays: false },
  },
});
export type View = QuotePageView;

/** The open quote with fields replaced, a variation set, or its presentation changed. Parsed. */
export function expressView(
  over: Partial<View> = {},
  set: {
    variation?: Partial<QuotePageVariation>;
    presentation?: Partial<QuotePagePresentation>;
    wallet?: { visitDays?: boolean } | null;
  } = {},
): View {
  const base = { ...EXPRESS_VIEW, ...over };
  return QuotePageView.parse({
    ...base,
    quote: base.quote
      ? {
          ...base.quote,
          presentation: { ...standardQuotePresentation(), ...base.quote.presentation, ...set.presentation },
        }
      : null,
    express: {
      variation: { ...QUOTE_PAGE_BASELINE, ...set.variation },
      ...(set.wallet === null
        ? {}
        : { payments: { ...EXPRESS_VIEW.express!.payments!, ...(set.wallet ?? {}) } }),
    },
  });
}

const OPTION_PENCE = {
  photo_report: 1_500,
  arrival_window: 4_100,
  tenant_liaison: 2_500,
  key_collection: 2_500,
};

/** What a choice comes to, from the fixture's own table: the fake API's pricing, not the page's. */
export function priceOf(view: View, request: QuoteChoicePriceRequest): QuoteChoicePrice {
  const quote = view.quote!;
  const dropped = quote.lines
    .filter((l) => (request.declined ?? []).includes(l.key))
    .reduce((sum, l) => sum + l.pricePence, 0);
  const added = (request.options ?? []).reduce((sum, option) => sum + OPTION_PENCE[option], 0);
  const at = (t: (typeof quote.dateTiers)[number]) => {
    const totalPence = t.totalPence - dropped + added;
    const depositPence = Math.round((totalPence * 0.3) / 100) * 100;
    return {
      ...t,
      totalPence,
      depositPence,
      serviceOptions: (request.options ?? []).map((option) => ({ option, pricePence: OPTION_PENCE[option] })),
      payInFull: { duePence: totalPence - 500, discountPence: 500 },
      // A gift takes diary time: the first Flex day no longer fits.
      days: (request.gift && t.tier === 'flex' ? t.days.filter((d) => d.day !== '2026-10-16') : t.days).map(
        (day) => ({ ...day, totalPence: totalPence + (day.band?.pence ?? 0) }),
      ),
    };
  };
  const dateTiers = quote.dateTiers.map(at);
  const chosen = dateTiers.find((t) => t.tier === (request.tier ?? 'pick_a_day'))!;
  const band =
    request.day && chosen.tier === 'pick_a_day'
      ? (chosen.days.find((d) => d.day === request.day)?.band?.pence ?? 0)
      : 0;
  const totalPence = chosen.totalPence + band;
  const duePence = Math.round((totalPence * 0.3) / 100) * 100;
  return {
    dates: view.dates,
    dateTiers,
    serviceOptions: (view.serviceOptions ?? []).map((o) => ({
      option: o.option,
      pricePence: OPTION_PENCE[o.option],
    })),
    payInFull: { duePence: totalPence - 500, discountPence: 500 },
    totalPence,
    discountPence: chosen.discountPence,
    ...(chosen.premiumPence ? { premiumPence: chosen.premiumPence } : {}),
    ...(band ? { routeBandPence: band } : {}),
    vatPence: 0,
    deposit: { duePence, balancePence: totalPence - duePence },
  };
}

export interface FakeApi {
  client: QuoteClient;
  checkouts: QuoteCheckoutRequest[];
  interactions: QuotePageInteraction[];
  prices: QuoteChoicePriceRequest[];
  opens: number;
  views: number;
  cancels: number;
  /** What the next read answers: set it to move the quote on (to `accepted`, say). */
  page: View;
  /** What a started payment answers as its amount, when a test wants it to differ from the page's. */
  walletAmount: number | null;
  /** Make the next checkout refuse with this code. */
  refuse: string | null;
  /** The service addresses the page gave, in order. */
  addresses: QuoteServiceAddressRequest[];
  /** Make the next service address refuse with this code. */
  refuseAddress: string | null;
}

/** A client that answers a quote from the fixture and records what the page asked of it. */
export function fakeApi(page: View = EXPRESS_VIEW): FakeApi {
  const api: FakeApi = {
    checkouts: [],
    interactions: [],
    prices: [],
    opens: 0,
    views: 0,
    cancels: 0,
    page,
    walletAmount: null,
    refuse: null,
    addresses: [],
    refuseAddress: null,
    client: undefined as never,
  };
  const amountOf = (request: QuoteCheckoutRequest) => {
    const priced = priceOf(api.page, {
      declined: request.declined ?? [],
      options: request.options ?? [],
      ...(request.tier ? { tier: request.tier } : {}),
      ...(request.day ? { day: request.day } : {}),
    });
    return request.paymentOption === 'pay_in_full' ? priced.payInFull!.duePence : priced.deposit.duePence;
  };
  const refusing = async () => {
    const { QuoteFailure } = await import('../api');
    const code = api.refuse!;
    api.refuse = null;
    throw new QuoteFailure(409, code);
  };
  api.client = {
    open: async () => {
      api.opens += 1;
      return api.page;
    },
    view: async () => {
      api.views += 1;
      return api.page;
    },
    checkout: async (request) => {
      api.checkouts.push(request);
      if (api.refuse) await refusing();
      return {
        clientSecret: CLIENT_SECRET,
        amountPence: api.walletAmount ?? amountOf(request),
        holdExpiresAt: '2026-10-06T10:31:00.000Z',
      };
    },
    price: async (request) => {
      api.prices.push(request);
      return priceOf(api.page, request);
    },
    interaction: async (interaction) => {
      api.interactions.push(interaction);
    },
    refresh: async () => api.page,
    cancel: async () => {
      api.cancels += 1;
      return api.page;
    },
    acceptExtraWork: async () => api.page,
    declineExtraWork: async () => api.page,
    concern: async () => api.page,
    serviceAddress: async (address) => {
      api.addresses.push(address);
      if (api.refuseAddress) {
        const { QuoteFailure } = await import('../api');
        const code = api.refuseAddress;
        api.refuseAddress = null;
        throw new QuoteFailure(409, code);
      }
      // On record: the page no longer needs it, and still holds no street address.
      api.page = { ...api.page, serviceAddress: { needed: false, postcode: address.postcode.toUpperCase() } };
      return api.page;
    },
  };
  return api;
}

export interface FakeWallet {
  load: WalletLoader;
  /** The handlers the page gave the wallet button, once it is mounted. */
  handlers: WalletHandlers | null;
  /** The handlers the page gave the card fields, once they are drawn. */
  cardHandlers: CardHandlers | null;
  starts: WalletStart[];
  amounts: number[];
  destroyed: number;
  /** What each Pay by card started, as the page answered the provider. */
  cardApprovals: WalletApproval[];
  /** How the provider ends the next card payment once it has started; paid unless a test says otherwise. */
  nextCard: CardOutcome;
  /** Whether what is typed is a whole card: when not, Pay starts nothing. */
  cardComplete: boolean;
  /** The secret of each payment the provider took by card, in order. */
  paid: string[];
}

/** A wallet that is ready at once with the kind given, or has none (`null`), or cannot load (`'broken'`). */
export function fakeWallet(kind: 'apple' | 'google' | null | 'broken' = 'apple'): FakeWallet {
  const wallet: FakeWallet = {
    handlers: null,
    cardHandlers: null,
    starts: [],
    amounts: [],
    destroyed: 0,
    cardApprovals: [],
    nextCard: { kind: 'paid' },
    cardComplete: true,
    paid: [],
    load: async (start) => {
      wallet.starts.push(start);
      if (kind === 'broken') return null;
      return {
        mount: (_node, handlers) => {
          wallet.handlers = handlers;
          handlers.onReady(kind);
        },
        mountCard: (_node, handlers) => {
          wallet.cardHandlers = handlers;
          handlers.onReady();
        },
        payByCard: async (start) => {
          if (!wallet.cardComplete) return { kind: 'incomplete', message: 'Your card number is incomplete.' };
          const approval = await start();
          wallet.cardApprovals.push(approval);
          if (approval.kind !== 'started') return approval;
          if (wallet.nextCard.kind === 'paid') wallet.paid.push(approval.clientSecret);
          return wallet.nextCard;
        },
        setAmount: (amount) => {
          wallet.amounts.push(amount);
        },
        destroy: () => {
          wallet.destroyed += 1;
        },
      };
    },
  };
  return wallet;
}

/** Payment in place, as the API offers it on a page that can take one. */
export const PAYMENTS_IN_PLACE = {
  provider: 'stripe',
  publishableKey: 'pk_test_invented',
  visitDays: false,
} as const;

/** A view as the API serves it when payment is taken in place: with the provider's public key. */
export function takingPayment<V extends View>(view: V): V {
  return {
    ...view,
    express: { variation: view.express?.variation ?? QUOTE_PAGE_BASELINE, payments: PAYMENTS_IN_PLACE },
  };
}

/** Press Pay on the pay sheet that is open, once its card fields are drawn, as she does. */
export async function payInPlace(user: { click(element: Element): Promise<void> }): Promise<void> {
  const { screen, waitFor, within } = await import('@testing-library/react');
  const panel = await screen.findByRole('group', { name: 'Pay' });
  const pay = within(panel).getByRole('button', { name: /^Pay / });
  await waitFor(() => expect(pay).toBeEnabled());
  await user.click(pay);
}
