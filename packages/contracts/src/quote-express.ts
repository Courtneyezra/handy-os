/**
 * The Express quote page (docs/handover/quote-express): the A/B tests it can run, what each quote
 * link is shown, and the page interactions kept for reading them.
 *
 * None of this is a price. A variation says how the page is set out; the price, the deposit and the
 * days are the same under every one (the handoff's section 4, held by the pricing-parity tests).
 */
import { z } from 'zod';
import { SERVICE_OPTIONS } from './vocabulary';

/**
 * The A/B tests ready to run (the handoff's section 7), each with its baseline first:
 *
 *   page        the Express page, or the page that was live before it
 *   defaultDay  a day already chosen on arrival, or one the customer must pick before Book
 *   barTheme    the dark sticky bar, or the light one
 *   giftCard    the welcome gift's promo card, or no gift offered (new customers)
 *
 * A test that is not running shows everyone its baseline.
 */
export const QUOTE_PAGE_EXPERIMENTS = {
  page: ['express', 'live'],
  defaultDay: ['preset', 'required'],
  barTheme: ['dark', 'light'],
  giftCard: ['shown', 'hidden'],
} as const;
export type QuotePageExperiment = keyof typeof QUOTE_PAGE_EXPERIMENTS;
export const QUOTE_PAGE_EXPERIMENT_NAMES = Object.keys(QUOTE_PAGE_EXPERIMENTS) as QuotePageExperiment[];

/** What one quote link is shown: one variant of each test. */
export const QuotePageVariation = z.strictObject({
  page: z.enum(QUOTE_PAGE_EXPERIMENTS.page),
  defaultDay: z.enum(QUOTE_PAGE_EXPERIMENTS.defaultDay),
  barTheme: z.enum(QUOTE_PAGE_EXPERIMENTS.barTheme),
  giftCard: z.enum(QUOTE_PAGE_EXPERIMENTS.giftCard),
});
export type QuotePageVariation = z.infer<typeof QuotePageVariation>;

/** Every test at its baseline: what a page shows when none is running, or none was told to it. */
export const QUOTE_PAGE_BASELINE: QuotePageVariation = {
  page: 'express',
  defaultDay: 'preset',
  barTheme: 'dark',
  giftCard: 'shown',
};

/**
 * The page interactions kept (the handoff's section 6, by its names). `paid` is the server's own,
 * written when the payment lands; the page cannot send it. `booking_rescheduled` is read later from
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
  'paid',
] as const;
export type QuotePageInteractionName = (typeof QUOTE_PAGE_INTERACTIONS)[number];

export const QUOTE_DAY_CHANGE_SOURCES = ['strip', 'panel', 'wallet'] as const;
export const QUOTE_PAY_MODES = ['deposit', 'full'] as const;
export const QUOTE_WALLET_KINDS = ['apple', 'google', 'card'] as const;
export type QuoteWalletKind = (typeof QUOTE_WALLET_KINDS)[number];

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
]);
export type QuotePageInteraction = z.infer<typeof QuotePageInteraction>;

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
  /** On `paid` only: what the payment was, and whether it was the deposit or all of it. */
  amountPence: z.number().int().positive().optional(),
  mode: z.enum(QUOTE_PAY_MODES).optional(),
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
    default:
      return {};
  }
}

/**
 * What makes two interactions the same one: the name, and the detail that tells its kinds apart.
 * A timing or an amount is not part of it, so each is kept once for a quote version. The record is
 * therefore bounded by this vocabulary however often a page is tapped.
 */
export function quotePageInteractionKey(
  name: QuotePageInteractionName,
  detail: QuotePageInteractionDetail,
): string {
  const kind = detail.giftId ?? detail.source ?? detail.addon ?? detail.payOption ?? detail.wallet ?? '';
  return kind ? `${name}:${kind}` : name;
}
