/** Case-specific context. No demographic labels, free text values or monetary authority. */
import { z } from 'zod';
import { SERVICE_OPTIONS } from './vocabulary';

export const PICTURE_VALUES = {
  property: ['own_home', 'landlord', 'managing_agent', 'business_premises'],
  urgency: ['none', 'preferred_by', 'urgent', 'danger'],
  priceSensitivity: ['explicitly_comparing', 'explicitly_budget_limited', 'best_price_requested'],
  detail: ['concise', 'standard', 'detailed'],
  decisionMaker: ['same', 'distinct'],
  payer: ['same', 'distinct'],
  concerns: [
    'scope_certainty',
    'disruption',
    'timing',
    'invoice_records',
    'proof_of_work',
    'vetting',
    'materials',
    'workmanship',
    'reliability',
  ],
  communication: ['text_only', 'call_requested', 'no_preference'],
  commercialFacts: ['verified_account', 'approved_terms', 'volume_commitment', 'published_offer'],
} as const;
export const PICTURE_DIMENSIONS = Object.keys(PICTURE_VALUES) as [
  keyof typeof PICTURE_VALUES,
  ...(keyof typeof PICTURE_VALUES)[],
];
export type PictureDimension = keyof typeof PICTURE_VALUES;
export const PictureDimension = z.enum(PICTURE_DIMENSIONS);
export const PictureStatus = z.enum(['unknown', 'supported', 'confirmed', 'disputed', 'expired']);
export const PictureBasis = z.enum(['said', 'hedged', 'staff_set', 'staff_suggested', 'verified_record']);
export const PictureFact = z
  .strictObject({
    id: z.string(),
    dimension: PictureDimension,
    value: z.string().nullable(),
    evidenceIds: z.array(z.string()),
    sourceTurnId: z.string().nullable(),
    sourceType: z.enum(['message', 'call', 'staff', 'record', 'none']),
    speaker: z.enum(['customer', 'staff', 'service', 'unknown']),
    basis: PictureBasis,
    polarity: z.enum(['asserted', 'negated']).default('asserted'),
    confidenceBand: z.enum(['low', 'medium', 'high']),
    status: PictureStatus,
    observedAt: z.iso.datetime(),
    supersedes: z.string().nullable(),
  })
  .superRefine((fact, ctx) => {
    if (fact.value !== null && !(PICTURE_VALUES[fact.dimension] as readonly string[]).includes(fact.value))
      ctx.addIssue({ code: 'custom', message: 'Value is not valid for the dimension' });
    if ((fact.status === 'unknown') !== (fact.value === null))
      ctx.addIssue({ code: 'custom', message: 'Unknown has no value' });
  });
export type PictureFact = z.infer<typeof PictureFact>;

/**
 * A customer statement the picture could not take at its word: a negation sits in or near the
 * quoted words, or the statement denies a value rather than asserting one. Its fact stays supported
 * at most, so it is never confirmed and never moves money. The notice is for Ben to read in the
 * case's context view; it raises no queue card and is kept once per statement.
 */
export const PictureNotice = z.strictObject({
  id: z.string(),
  dimension: PictureDimension,
  value: z.string(),
  polarity: z.enum(['asserted', 'negated']),
  quote: z.string().max(120),
  sourceTurnId: z.string(),
  observedAt: z.iso.datetime(),
});
export type PictureNotice = z.infer<typeof PictureNotice>;
export const CustomerPicture = z.strictObject({
  schemaVersion: z.literal(1),
  version: z.number().int().positive(),
  facts: z.array(PictureFact),
  history: z.array(PictureFact),
  evidence: z.array(
    z.strictObject({
      id: z.string(),
      turnId: z.string().nullable(),
      quote: z.string().max(120).nullable(),
      sourceFingerprint: z.string().optional(),
    }),
  ),
  /** Statements to check, once each; absent on a picture stored before notices were kept. */
  notices: z.array(PictureNotice).optional(),
});
export type CustomerPicture = z.infer<typeof CustomerPicture>;

/** The kinds of proof a customer may ask a quote to show: each is one of the picture's concerns. */
export const PRESENTATION_PROOF = ['invoice_records', 'proof_of_work', 'vetting'] as const;
export type PresentationProof = (typeof PRESENTATION_PROOF)[number];

/**
 * The Handy Guarantee's promises, each a card on the quote page; their words are the page's. A quote
 * names which it carries and in what order. `changed_mind` (the 14 days to cancel) is not named by a
 * quote: the page adds it last for a home or neutral customer, whatever order a quote kept.
 */
export const GUARANTEE_PROMISES = [
  'put_right',
  'fixed_price',
  'pay_after',
  'vetted',
  'invoice_record',
  'tidy_up',
  'refund_if_we_cancel',
  'out_of_hours_business',
  'changed_mind',
] as const;
export const GuaranteePromise = z.enum(GUARANTEE_PROMISES);
export type GuaranteePromise = z.infer<typeof GuaranteePromise>;
/**
 * Service options named, each at most once: the customer's choice on a booking, whose prices and
 * minutes the checkout charges, and the order they are set out in (`ExtrasOrder`).
 */
export const ServiceOptionSet = z
  .array(z.enum(SERVICE_OPTIONS))
  .max(SERVICE_OPTIONS.length)
  .refine((options) => new Set(options).size === options.length, { message: 'each option once' });
/**
 * The order the service options are set out in: presentation only. No price, offer or charge
 * reads it, and every option stays on offer at its own price whatever the order. A partial order is
 * read as it stands: an option it does not name goes last.
 */
export const ExtrasOrder = ServiceOptionSet;
export type ExtrasOrder = z.infer<typeof ExtrasOrder>;
/** The extras as set out for a customer nothing is known about. */
export const STANDARD_EXTRAS_ORDER: ExtrasOrder = [
  'photo_report',
  'tenant_liaison',
  'arrival_window',
  'key_collection',
];
/**
 * Which set of worried questions the page puts above the promises. The page is sent this name, so no
 * name may be one of the picture's own property values.
 */
export const GUARANTEE_FEARS = ['home', 'letting', 'agent', 'business', 'neutral'] as const;
export type GuaranteeFears = (typeof GUARANTEE_FEARS)[number];
/** The guarantee as set out for a customer nothing is known about. */
export const STANDARD_GUARANTEE_ORDER: readonly GuaranteePromise[] = [
  'put_right',
  'fixed_price',
  'pay_after',
  'vetted',
  'invoice_record',
  'tidy_up',
  'refund_if_we_cancel',
];

/**
 * The guarantee with the promise a stated worry asks about first: done properly leads with the
 * put-right promise, turning up with the refund if we cancel (put-right still first when both). Only
 * the order moves; no promise is added or taken away.
 */
export function guaranteeLedBy(
  order: readonly GuaranteePromise[],
  concerns: readonly string[],
): GuaranteePromise[] {
  const lead: GuaranteePromise[] = [
    ...(concerns.includes('workmanship') ? (['put_right'] as const) : []),
    ...(concerns.includes('reliability') ? (['refund_if_we_cancel'] as const) : []),
  ];
  return [...lead.filter((key) => order.includes(key)), ...order.filter((key) => !lead.includes(key))];
}

/**
 * The complete, bounded interface to a reply/copy writer. Never a price or scope input.
 *
 * A field it does not know is dropped, not refused: a release that adds one is read by pages and
 * desk tabs opened before it, and its kept receipts by a release rolled back to. A value it does not
 * know in a field it does is still refused.
 */
export const PresentationDirectives = z.object({
  version: z.literal(1),
  pictureVersion: z.number().int().nonnegative(),
  leadWith: z.enum(['standard', 'scope_certainty', 'timing', 'inclusions']),
  detail: z.enum(['concise', 'standard', 'detailed']),
  tone: z.enum(['plain', 'reassuring']),
  channel: z.enum(['current', 'text_only', 'call_requested']),
  showProof: z.array(z.enum(PRESENTATION_PROOF)),
  concernAnswers: z.array(z.enum(PICTURE_VALUES.concerns)),
  payerNote: z.enum(['none', 'confirm_approval', 'confirm_payer', 'confirm_both']),
  // Defaulted: directives kept before the guarantee was set out per customer carry neither.
  guaranteeOrder: z.array(GuaranteePromise).default(() => [...STANDARD_GUARANTEE_ORDER]),
  fears: z.enum(GUARANTEE_FEARS).default('neutral'),
  // Defaulted like the guarantee's: directives kept before the extras were set out carry none.
  extrasOrder: ExtrasOrder.default(() => [...STANDARD_EXTRAS_ORDER]),
  // The extras the page after paying lists up front; the rest sit under More extras. Display only.
  extrasAfterPayment: ExtrasOrder.default(() => [...STANDARD_EXTRAS_ORDER]),
  evidenceIds: z.array(z.string()),
});
export type PresentationDirectives = z.infer<typeof PresentationDirectives>;

/**
 * What the customer's quote page is told of a quote version's directives: how to set the quote out,
 * and nothing of why. The evidence ids, the picture's version and the reply channel stay behind. The
 * API sends a page only as `QuotePageView` reads it, so any other field is dropped before it leaves:
 * a picture fact, a customer's words or a context reading cannot ride along.
 */
export const QuotePagePresentation = PresentationDirectives.pick({
  leadWith: true,
  detail: true,
  tone: true,
  showProof: true,
  concernAnswers: true,
  payerNote: true,
  guaranteeOrder: true,
  fears: true,
  extrasOrder: true,
  extrasAfterPayment: true,
});
export type QuotePagePresentation = z.infer<typeof QuotePagePresentation>;

/** How a quote is set out when no directives were kept for its version: nothing is tailored. */
export const standardQuotePresentation = (): QuotePagePresentation => ({
  leadWith: 'standard',
  detail: 'standard',
  tone: 'plain',
  showProof: [],
  concernAnswers: [],
  payerNote: 'none',
  guaranteeOrder: [...STANDARD_GUARANTEE_ORDER],
  fears: 'neutral',
  extrasOrder: [...STANDARD_EXTRAS_ORDER],
  extrasAfterPayment: [...STANDARD_EXTRAS_ORDER],
});

/** The page's part of a version's directives, field by field: nothing else of them is copied. */
export const quotePagePresentationOf = (directives: PresentationDirectives): QuotePagePresentation => ({
  leadWith: directives.leadWith,
  detail: directives.detail,
  tone: directives.tone,
  showProof: [...directives.showProof],
  concernAnswers: [...directives.concernAnswers],
  payerNote: directives.payerNote,
  guaranteeOrder: [...directives.guaranteeOrder],
  fears: directives.fears,
  extrasOrder: [...directives.extrasOrder],
  extrasAfterPayment: [...directives.extrasAfterPayment],
});

/** One optional call prompt; choices are closed and unknown is always an option. */
export const PictureGap = z.strictObject({
  dimension: PictureDimension,
  prompt: z.string(),
  options: z.array(z.string()),
});
export type PictureGap = z.infer<typeof PictureGap>;
export const SetPictureBody = z.strictObject({
  pictureVersion: z.number().int().nonnegative(),
  dimension: PictureDimension,
  value: z.string(),
  basis: z.enum(['staff_set', 'staff_suggested']),
});
export type SetPictureBody = z.infer<typeof SetPictureBody>;

/** The existing extraction proposes explicit customer statements, never verified commercial facts. */
export const PictureStatement = z.strictObject({
  dimension: PictureDimension.exclude(['commercialFacts']),
  value: z.string(),
  quote: z.string().max(120),
  basis: z.enum(['said', 'hedged']),
  polarity: z.enum(['asserted', 'negated']),
  speaker: z.literal('customer'),
  operation: z.enum(['set', 'retract']).optional(),
  message: z.number().int().positive(),
});
export type PictureStatement = z.infer<typeof PictureStatement>;
