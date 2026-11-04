/**
 * Customer context: how a quote is set out, never what it costs (the segmentation design, slice 1,
 * the shadow version). Two axes read from what the customer says about the job's situation and
 * their needs, and from what the system can see for itself:
 *
 *   property  whose property the job is in, and so who pays: their own home (only when evidenced), a
 *             property they let, one they manage for others, or business premises.
 *   need      what matters most to them this time: nothing in particular (the default), hands-off,
 *             a list of small jobs, urgent (not danger), price, or reassurance (only when asked).
 *
 * The vocabularies are closed, so nothing outside them can be stored. No signal kind can hold an
 * age, a sex, a health condition, a disability, a family circumstance, where someone lives or with
 * whom, or any other protected characteristic (Equality Act 2010 s.4; UK GDPR art. 9): the kinds
 * name the job's situation and the customer's stated needs, never the person.
 *
 * A reading never reaches a price input: the parity test and the lint fence on the price side
 * (eslint.config.mjs) hold that. The rules that turn signals into a reading are in @handy-os/domain
 * (`readCustomerContext`), and the block on the case file is @handy-os/desk's.
 */
import { z } from 'zod';
import { CustomerPicture, PictureGap, PresentationDirectives } from './customer-picture';

/** Whose property the job is in, and so who pays. `unknown` is the default. */
export const CONTEXT_PROPERTY = [
  'unknown',
  'own_home',
  'landlord',
  'managing_agent',
  'business_premises',
] as const;
export type ContextProperty = (typeof CONTEXT_PROPERTY)[number];

/** What matters most this time. `none` is the default; `reassurance` is only ever set by the customer asking. */
export const CONTEXT_NEED = ['none', 'hands_off', 'list', 'urgent', 'price_focused', 'reassurance'] as const;
export type ContextNeed = (typeof CONTEXT_NEED)[number];

/**
 * What the customer said about the situation, read by the extraction pass with their words quoted.
 * `asks_best_price` is a second ask or a haggle: asking the price once is not a signal (ruling 62).
 */
export const SAID_CONTEXT_SIGNAL_KINDS = [
  'says_lets_property',
  'says_manages_for_others',
  'says_business_premises',
  'says_own_home',
  'says_wont_be_there',
  'says_tenant_will_give_access',
  'says_comparing_quotes',
  'asks_best_price',
  'says_needs_soon',
  'asks_about_vetting',
] as const;
export type SaidContextSignalKind = (typeof SAID_CONTEXT_SIGNAL_KINDS)[number];

/**
 * What code observes from the record, with no quote: a company named, an email at a company domain
 * (only the class is kept, never the domain), how many jobs are listed, an urgent timeframe, the
 * router reading a price negotiation, and a person's correction (`staff_set`, whose value is the
 * axis value they set). `returning_context` is reserved; this release does not produce it.
 */
export const OBSERVED_CONTEXT_SIGNAL_KINDS = [
  'company_name_given',
  'company_email_domain',
  'jobs_listed',
  'timeframe_urgent',
  'router_price_negotiation',
  'returning_context',
  'staff_set',
] as const;
export type ObservedContextSignalKind = (typeof OBSERVED_CONTEXT_SIGNAL_KINDS)[number];

export const CONTEXT_SIGNAL_KINDS = [...SAID_CONTEXT_SIGNAL_KINDS, ...OBSERVED_CONTEXT_SIGNAL_KINDS] as const;
export type ContextSignalKind = (typeof CONTEXT_SIGNAL_KINDS)[number];

/** The longest quote a said signal keeps: a phrase, never a whole message. */
export const CONTEXT_QUOTE_MAX = 120;

/** How sure a reading is, as the event and Ben's badge carry it: never the score itself. */
export const CONTEXT_CONFIDENCE_BANDS = ['low', 'medium', 'high'] as const;
export type ContextConfidenceBand = (typeof CONTEXT_CONFIDENCE_BANDS)[number];

/** Ben's mark on a reading: the measure of its precision before anything is switched on. */
export const CONTEXT_VERDICTS = ['right', 'wrong'] as const;
export type ContextVerdict = (typeof CONTEXT_VERDICTS)[number];

/** One reading as an event carries it: the axis values and bands, never a quote or a person's words. */
export const ContextReadPayload = z.strictObject({
  /** The reading's number on the case: it counts up each time the reading changes. */
  reading: z.number().int().min(1),
  property: z.enum(CONTEXT_PROPERTY),
  propertyBand: z.enum(CONTEXT_CONFIDENCE_BANDS),
  need: z.enum(CONTEXT_NEED),
  needBand: z.enum(CONTEXT_CONFIDENCE_BANDS),
  rulesVersion: z.number().int().min(1),
});

/** Ben's mark on a reading, with the axis values he set when he marked it wrong. */
export const ContextMarkedPayload = z.strictObject({
  reading: z.number().int().min(1),
  verdict: z.enum(CONTEXT_VERDICTS),
  property: z.enum(CONTEXT_PROPERTY).optional(),
  need: z.enum(CONTEXT_NEED).optional(),
});

/** One piece of evidence as Ben's badge shows it. */
export const ContextEvidenceView = z.object({
  kind: z.enum(CONTEXT_SIGNAL_KINDS),
  value: z.union([z.string(), z.number(), z.boolean()]),
  /** The customer's own words, for a said signal; null for one code observed. */
  quote: z.string().nullable(),
  confidence: z.number().min(0).max(1),
});

/** The case's customer context as Ben's case view reads it; null reading until one was made. */
export const CustomerContextView = z.object({
  caseFileId: z.uuid(),
  picture: CustomerPicture.optional(),
  presentation: PresentationDirectives.optional(),
  callChecklist: z.array(PictureGap).optional(),
  presentationHistory: z
    .array(
      z.strictObject({
        id: z.string(),
        purpose: z.enum(['reply', 'quote']),
        sourceTurnId: z.string().nullable(),
        pictureVersion: z.number().int().nonnegative(),
        directives: PresentationDirectives,
        at: z.iso.datetime(),
        replyTurnId: z.string().optional(),
        quoteVersionId: z.string().optional(),
      }),
    )
    .optional(),
  reading: z
    .object({
      n: z.number().int().min(1),
      property: z.enum(CONTEXT_PROPERTY),
      propertyBand: z.enum(CONTEXT_CONFIDENCE_BANDS),
      need: z.enum(CONTEXT_NEED),
      needBand: z.enum(CONTEXT_CONFIDENCE_BANDS),
      at: z.iso.datetime(),
    })
    .nullable(),
  /** The evidence the reading weighed. */
  evidence: z.array(ContextEvidenceView),
  /** Ben's mark on the current reading, when he has marked it. */
  mark: z.object({ verdict: z.enum(CONTEXT_VERDICTS), at: z.iso.datetime() }).nullable(),
});
export type CustomerContextView = z.infer<typeof CustomerContextView>;

/** Ben marks the current reading right, or wrong with what it should have read. */
export const MarkContextBody = z.strictObject({
  reading: z.number().int().min(1),
  verdict: z.enum(CONTEXT_VERDICTS),
  property: z.enum(CONTEXT_PROPERTY).optional(),
  need: z.enum(CONTEXT_NEED).optional(),
});
export type MarkContextBody = z.infer<typeof MarkContextBody>;
