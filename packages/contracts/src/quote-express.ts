/**
 * The Express quote page (docs/handover/quote-express): the A/B tests it can run, what each quote
 * link is shown, and the page interactions kept for reading them.
 *
 * None of this is a price. A variation says how the page is set out; the price, the deposit and the
 * days are the same under every one (the handoff's section 4, held by the pricing-parity tests).
 */
import { z } from 'zod';
import { PICKS_BOOK_REFUSALS } from './api-picks';
import { QUOTE_CHECKOUT_REFUSALS, QUOTE_SERVICE_ADDRESS_REFUSALS } from './quote-refusals';
import { SERVICE_OPTIONS } from './vocabulary';

/**
 * The A/B tests ready to run (the handoff's section 7), each with its baseline first:
 *
 *   page        the price-first page, the Express page it replaced, or the page that was live
 *               before both
 *   defaultDay  a day already chosen on arrival, or one the customer must pick before Book
 *   barTheme    the dark sticky bar, or the light one
 *   giftCard    the welcome gift's promo card, or no gift offered (new customers)
 *
 * A test that is not running shows everyone its baseline. The page test's baseline is the page the
 * business keeps as its standard one (`standardPage` of `quoting.quote_page`), which is how the
 * Express page is switched back to: the first listed here only until a business chooses another.
 */
export const QUOTE_PAGE_EXPERIMENTS = {
  page: ['price_first', 'express', 'live'],
  defaultDay: ['preset', 'required'],
  barTheme: ['dark', 'light'],
  giftCard: ['shown', 'hidden'],
} as const;
export type QuotePageExperiment = keyof typeof QUOTE_PAGE_EXPERIMENTS;
export const QUOTE_PAGE_EXPERIMENT_NAMES = Object.keys(QUOTE_PAGE_EXPERIMENTS) as QuotePageExperiment[];

/** Each test in the words the founder's pages use. */
export const QUOTE_PAGE_TEST_WORDS: Record<QuotePageExperiment, string> = {
  page: 'Price-first page against the Express page and the earlier page',
  defaultDay: 'Day already chosen against day to pick',
  barTheme: 'Dark book bar against light',
  giftCard: 'Welcome gift card shown against hidden',
};

/** What one quote link is shown: one variant of each test. */
export const QuotePageVariation = z.strictObject({
  page: z.enum(QUOTE_PAGE_EXPERIMENTS.page),
  defaultDay: z.enum(QUOTE_PAGE_EXPERIMENTS.defaultDay),
  barTheme: z.enum(QUOTE_PAGE_EXPERIMENTS.barTheme),
  giftCard: z.enum(QUOTE_PAGE_EXPERIMENTS.giftCard),
});
export type QuotePageVariation = z.infer<typeof QuotePageVariation>;

/** Each page of the page test in the words the founder's pages use. */
export const QUOTE_PAGE_WORDS: Record<QuotePageVariation['page'], string> = {
  price_first: 'Price-first page',
  express: 'Express page',
  live: 'Earlier page',
};

/**
 * The extras offered before paying in the ready-to-pay sheet: one suggested extra, every one, or
 * none.
 */
export const QUOTE_EXTRAS_OFFERED = ['one_then_after', 'all_before', 'after_only'] as const;
export type QuoteExtrasOffered = (typeof QUOTE_EXTRAS_OFFERED)[number];
/** The day already chosen on arrival: the soonest cheaper one, or the soonest at the standard price. */
export const QUOTE_DAY_PRESETS = ['soonest_cheaper', 'soonest_standard'] as const;
export type QuoteDayPreset = (typeof QUOTE_DAY_PRESETS)[number];

/** How the ready-to-pay sheet is set out. Nothing in it is a price. */
export const QuoteSheetSettings = z.object({
  extrasOffered: z.enum(QUOTE_EXTRAS_OFFERED),
  dayPreset: z.enum(QUOTE_DAY_PRESETS),
  /** Priority in a row of its own, rather than among the day choices. */
  priorityRow: z.boolean(),
});
export type QuoteSheetSettings = z.infer<typeof QuoteSheetSettings>;

/**
 * How the price card offers the visit: the three ways to book (Let us pick, Pick a day, Priority) with
 * extras and the steps after booking, or one Book on the day already chosen, as the page was before.
 */
export const QUOTE_WAYS_TO_BOOK = ['three_ways', 'one_book'] as const;
export type QuoteWaysToBook = (typeof QUOTE_WAYS_TO_BOOK)[number];

/** The business's checkout on the quote page: the ready-to-pay sheet and how it is set out. */
export const QuoteCheckoutSettings = z.strictObject({
  /** Off: the grown bar and Review and pay, in place of the one sheet. */
  readyToPay: z.boolean(),
  ...QuoteSheetSettings.shape,
  /** Defaulted so a setting saved before the ways existed reads as the new layout. */
  ways: z.enum(QUOTE_WAYS_TO_BOOK).default('three_ways'),
});
export type QuoteCheckoutSettings = z.infer<typeof QuoteCheckoutSettings>;

/** Every test at its baseline: what a page shows when none is running, or none was told to it. */
export const QUOTE_PAGE_BASELINE: QuotePageVariation = {
  page: 'price_first',
  defaultDay: 'preset',
  barTheme: 'dark',
  giftCard: 'shown',
};

/**
 * The page interactions kept: the handoff's section 6, by its names, then the steps from Book to
 * payment and what stopped them. The server writes `way_chosen` when a checkout is opened (the way
 * to book it was opened with, once per checkout), `paid` when the payment lands, `refused` when a
 * route on the way to paying answers no or fails, and `card_declined` when the provider says a card
 * attempt was declined; the page cannot send those four. `booking_rescheduled` is read later from
 * the booking's own events, joined by booking id, and is not recorded here.
 */
export const QUOTE_PAGE_INTERACTIONS = [
  'quote_opened',
  'skeleton_ms',
  'gift_shown',
  'gift_changed',
  'gift_removed',
  'day_changed',
  'panel_opened',
  'addon_toggled',
  'pay_option',
  'nudge_shown',
  'book_tapped',
  'wallet_shown',
  'wallet_day_changed',
  'way_chosen',
  'paid',
  'book_blocked',
  'review_shown',
  'review_left',
  'address_asked',
  'address_invalid',
  'address_saved',
  'pay_tapped',
  'wallet_cancelled',
  'payment_waiting',
  'payment_resumed',
  'payment_cancel_tapped',
  'payment_returned',
  'payment_left',
  'payment_unconfirmed',
  'page_error',
  'refused',
  'card_declined',
] as const;
export type QuotePageInteractionName = (typeof QUOTE_PAGE_INTERACTIONS)[number];

export const QUOTE_DAY_CHANGE_SOURCES = ['strip', 'panel', 'card', 'wallet'] as const;
export const QUOTE_PAY_MODES = ['deposit', 'full'] as const;
export const QUOTE_WALLET_KINDS = ['apple', 'google', 'card'] as const;
export type QuoteWalletKind = (typeof QUOTE_WALLET_KINDS)[number];

/**
 * Why a tap on Book, or on a way to pay, did not go on to paying: no day to book, no day chosen, a
 * Priority day without the early start request, a price that is not in, or card fields unfinished.
 */
export const QUOTE_BOOK_BLOCKS = ['no_days', 'day', 'early_start', 'window', 'pricing', 'card'] as const;
export type QuoteBookBlock = (typeof QUOTE_BOOK_BLOCKS)[number];

/** How the customer left Review and pay without paying: closed it, or went back to change a choice. */
export const QUOTE_REVIEW_EXITS = ['close', 'change'] as const;
export const QUOTE_PAY_METHODS = ['card', 'wallet'] as const;
/** The address fields the page checks itself, before it sends one. */
export const QUOTE_ADDRESS_FIELDS = ['line1', 'town', 'postcode'] as const;
export type QuoteAddressField = (typeof QUOTE_ADDRESS_FIELDS)[number];

/**
 * The step on the way to paying where something was refused or failed. `instant` is Handy's price
 * booked at once; `checkout` is every other booking. `offer` was a named handyman's price, retired
 * and kept so that a step on record still reads.
 */
export const QUOTE_BOOKING_STEPS = [
  'price',
  'address',
  'checkout',
  'instant',
  'offer',
  'cancel',
  'wallet',
] as const;
export type QuoteBookingStep = (typeof QUOTE_BOOKING_STEPS)[number];

/**
 * A failure only the page can see: its request got no answer, or one it could not read; the wallet
 * sheet showed an amount that was no longer the price; or the wallet payment, or the one made from
 * the card fields on the page, did not go through.
 */
export const QUOTE_PAGE_ERRORS = [
  'unreachable',
  'unexpected_answer',
  'price_moved',
  'wallet_failed',
  'card_failed',
] as const;
export type QuotePageErrorReason = (typeof QUOTE_PAGE_ERRORS)[number];

/**
 * What the server did not do beyond the routes' own refusals: the price needs the business to confirm
 * it, no payment provider is set up, the provider's call failed, or ours did.
 */
export const QUOTE_SERVER_FAILURES = [
  'needs_confirmation',
  'payments_not_configured',
  'payment_provider_error',
  'server_error',
] as const;

/** Refusals no route answers any more, kept so that one on record still reads. */
const QUOTE_RETIRED_REFUSALS = ['offer_gone'] as const;

/** Every reason a `refused` can carry: a route's own refusal, or a failure. */
export const QuoteRefusalReason = z.union([
  z.enum(QUOTE_CHECKOUT_REFUSALS),
  z.enum(QUOTE_SERVICE_ADDRESS_REFUSALS),
  z.enum(PICKS_BOOK_REFUSALS),
  z.enum(QUOTE_SERVER_FAILURES),
  z.enum(QUOTE_RETIRED_REFUSALS),
]);
export type QuoteRefusalReason = z.infer<typeof QuoteRefusalReason>;

/**
 * Why a card attempt was declined, from the provider's codes, grouped. A bank's fraud, lost and
 * stolen codes are all `declined`: the record cannot be erased, and says nothing about a person.
 */
export const CARD_DECLINE_REASONS = [
  'insufficient_funds',
  'expired_card',
  'incorrect_details',
  'authentication_failed',
  'processing_error',
  'limit_exceeded',
  'not_supported',
  'declined',
  'other',
] as const;
export type CardDeclineReason = (typeof CARD_DECLINE_REASONS)[number];

/** Every reason a step on the way to paying can carry for not going through. */
export const QuoteStopReason = z.union([
  z.enum(QUOTE_BOOK_BLOCKS),
  z.enum(QUOTE_PAGE_ERRORS),
  QuoteRefusalReason,
  z.enum(CARD_DECLINE_REASONS),
]);
export type QuoteStopReason = z.infer<typeof QuoteStopReason>;

/** The interactions that record such a reason. */
export const QUOTE_STOP_STEPS = ['book_blocked', 'page_error', 'refused', 'card_declined'] as const;
export type QuoteStopStep = (typeof QUOTE_STOP_STEPS)[number];

/** The recorded step a customer stopped at, and why. */
export const QuoteStop = z.strictObject({ step: z.enum(QUOTE_STOP_STEPS), reason: QuoteStopReason });
export type QuoteStop = z.infer<typeof QuoteStop>;

/** How far a customer got with a quote they have not booked: `book` is a tap on Book, or any step after it. */
export const QUOTE_REACHES = ['unopened', 'opened', 'book'] as const;
export type QuoteReach = (typeof QUOTE_REACHES)[number];

/** How long a skeleton can plausibly have shown: a longer figure is a clock gone wrong. */
const SKELETON_MS_MAX = 10 * 60_000;

/**
 * One interaction as the page reports it: a name from the closed list and, where the handoff gives
 * it one, a detail that is an id or a closed word. Never a customer's words, and never an amount:
 * what was paid is the server's to say.
 */
export const QuotePageInteraction = z.discriminatedUnion('name', [
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('quote_opened') }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('skeleton_ms'),
    ms: z.number().int().min(0).max(SKELETON_MS_MAX),
  }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('gift_shown') }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('gift_changed'), id: z.uuid() }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('gift_removed') }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('day_changed'),
    source: z.enum(QUOTE_DAY_CHANGE_SOURCES),
  }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('panel_opened') }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('addon_toggled'),
    id: z.enum(SERVICE_OPTIONS),
  }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('pay_option'),
    option: z.enum(QUOTE_PAY_MODES),
  }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('nudge_shown') }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('book_tapped') }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('wallet_shown'),
    wallet: z.enum(QUOTE_WALLET_KINDS),
  }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('wallet_day_changed') }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('book_blocked'),
    reason: z.enum(QUOTE_BOOK_BLOCKS),
  }),
  // `handyman` marks the named handyman's Review and pay (customer picks).
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('review_shown'),
    handyman: z.literal(true).optional(),
  }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('review_left'),
    via: z.enum(QUOTE_REVIEW_EXITS),
    handyman: z.literal(true).optional(),
  }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('address_asked') }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('address_invalid'),
    field: z.enum(QUOTE_ADDRESS_FIELDS),
  }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('address_saved') }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('pay_tapped'),
    method: z.enum(QUOTE_PAY_METHODS),
    handyman: z.literal(true).optional(),
  }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('wallet_cancelled') }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('payment_waiting') }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('payment_resumed') }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('payment_cancel_tapped') }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('payment_returned') }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('payment_left') }),
  z.strictObject({ versionId: z.uuid().optional(), name: z.literal('payment_unconfirmed') }),
  z.strictObject({
    versionId: z.uuid().optional(),
    name: z.literal('page_error'),
    at: z.enum(QUOTE_BOOKING_STEPS),
    reason: z.enum(QUOTE_PAGE_ERRORS),
  }),
]);
export type QuotePageInteraction = z.infer<typeof QuotePageInteraction>;

/** The ways a customer can book a visit, as the founder's bookings screen groups them. */
export const QUOTE_WAYS = ['let_us_pick', 'pick_a_day', 'priority'] as const;
export type QuoteWay = (typeof QUOTE_WAYS)[number];

/** A recipe or variant name: lower-case closed words an approved list holds, never a person's words. */
const QuoteShownWord = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

/**
 * What else a quote link was shown besides its page tests: the approved recipe, the desk's reply
 * style, the screen before the quote and the follow-up variant. Kept on `quote_opened` so a booking
 * reads back to what the customer saw. Each is absent until the piece that varies it names one.
 */
export const QuotePageShown = z.strictObject({
  recipe: QuoteShownWord.optional(),
  replyStyle: QuoteShownWord.optional(),
  screen: QuoteShownWord.optional(),
  followUp: QuoteShownWord.optional(),
});
export type QuotePageShown = z.infer<typeof QuotePageShown>;

/**
 * An interaction on the event record (`quote_page.interaction`, its subject the quote version the
 * page showed): the name, the variation the link was shown, and the detail. Ids and closed words
 * only, as every event payload is.
 */
export const QuotePageInteractionPayload = z.strictObject({
  name: z.enum(QUOTE_PAGE_INTERACTIONS),
  variation: QuotePageVariation,
  ms: z.number().int().min(0).max(SKELETON_MS_MAX).optional(),
  giftId: z.uuid().optional(),
  source: z.enum(QUOTE_DAY_CHANGE_SOURCES).optional(),
  addon: z.enum(SERVICE_OPTIONS).optional(),
  payOption: z.enum(QUOTE_PAY_MODES).optional(),
  wallet: z.enum(QUOTE_WALLET_KINDS).optional(),
  via: z.enum(QUOTE_REVIEW_EXITS).optional(),
  method: z.enum(QUOTE_PAY_METHODS).optional(),
  field: z.enum(QUOTE_ADDRESS_FIELDS).optional(),
  at: z.enum(QUOTE_BOOKING_STEPS).optional(),
  reason: QuoteStopReason.optional(),
  handyman: z.literal(true).optional(),
  /** On `paid` only: what the payment was, and whether it was the deposit or all of it. */
  amountPence: z.number().int().positive().optional(),
  mode: z.enum(QUOTE_PAY_MODES).optional(),
  /** On `quote_opened`: what the link was shown beyond its page tests. */
  shown: QuotePageShown.optional(),
  /** On `way_chosen`: the way to book the checkout was opened with, and the checkout. */
  way: z.enum(QUOTE_WAYS).optional(),
  checkoutId: z.uuid().optional(),
});
export type QuotePageInteractionPayload = z.infer<typeof QuotePageInteractionPayload>;

/** The detail of an interaction, as the event keeps it: the part of the payload that is not its name. */
export type QuotePageInteractionDetail = Omit<QuotePageInteractionPayload, 'name' | 'variation'>;

/** What the page reported, as the event's detail. */
export function quotePageInteractionDetail(interaction: QuotePageInteraction): QuotePageInteractionDetail {
  switch (interaction.name) {
    case 'skeleton_ms':
      return { ms: interaction.ms };
    case 'gift_changed':
      return { giftId: interaction.id };
    case 'day_changed':
      return { source: interaction.source };
    case 'addon_toggled':
      return { addon: interaction.id };
    case 'pay_option':
      return { payOption: interaction.option };
    case 'wallet_shown':
      return { wallet: interaction.wallet };
    case 'book_blocked':
      return { reason: interaction.reason };
    case 'review_shown':
      return interaction.handyman ? { handyman: true } : {};
    case 'review_left':
      return { via: interaction.via, ...(interaction.handyman ? { handyman: true } : {}) };
    case 'address_invalid':
      return { field: interaction.field };
    case 'pay_tapped':
      return { method: interaction.method, ...(interaction.handyman ? { handyman: true } : {}) };
    case 'page_error':
      return { at: interaction.at, reason: interaction.reason };
    default:
      return {};
  }
}

/**
 * What makes two interactions the same one: the name, and the detail that tells its kinds apart.
 * A timing or an amount is not part of it, so each is kept once for a quote version, and `way_chosen`
 * once for each checkout. The record is therefore bounded by this vocabulary and the checkouts opened,
 * however often a page is tapped.
 */
export function quotePageInteractionKey(
  name: QuotePageInteractionName,
  detail: QuotePageInteractionDetail,
): string {
  const kinds = [
    detail.giftId,
    detail.source,
    detail.addon,
    detail.payOption,
    detail.wallet,
    detail.via,
    detail.method,
    detail.field,
    detail.at,
    detail.reason,
    detail.checkoutId,
    detail.handyman ? 'handyman' : undefined,
  ].filter(Boolean);
  return [name, ...kinds].join(':');
}
