/**
 * The growth drafts (HAO-1300, the growth skill plan): the pages and offers the Handy agent
 * drafts for the founder's yes. A draft waits in `growth_drafts` with the figures that chose it and
 * the jobs behind each; nothing reaches a customer until the founder approves it, and nothing in
 * this file drafts or publishes.
 *
 * The content checks here run on every save, the founder's edits included. A figure enters a page
 * or an offer only as a token the code fills, so a draft can never say a price, a rate, a guarantee
 * length or an insured sum the business has not stated; the words never say the writer is a machine;
 * and a draft is for one trade and one place the business covers, never gas work.
 *
 * Pure: the service that saves, approves and lapses drafts is in @handy-os/desk (`growth-drafts.ts`).
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { HANDYMAN_SKILLS } from './vocabulary';

export const GROWTH_DRAFT_KINDS = ['page', 'offer'] as const;
export type GrowthDraftKind = (typeof GROWTH_DRAFT_KINDS)[number];

/** `changed` is a draft the founder edited and then approved; it is recorded as edited. */
export const GROWTH_DRAFT_STATES = ['waiting', 'approved', 'changed', 'rejected', 'lapsed'] as const;
export type GrowthDraftState = (typeof GROWTH_DRAFT_STATES)[number];

/** How many drafts wait for the founder at once. */
export const MAX_WAITING_GROWTH_DRAFTS = 3;
/** A draft nobody has answered for this many days lapses. */
export const GROWTH_DRAFT_LAPSE_DAYS = 14;

/** The only figures a draft may carry: the code fills each from the business's own facts. */
export const GROWTH_FIGURE_TOKENS = ['insuredAmount', 'guarantee', 'minimum'] as const;
/** Tokens the page renderer fills that are names, not figures. */
export const GROWTH_NAME_TOKENS = ['service', 'place', 'city', 'brand'] as const;

const id = z.uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const words = (max: number, min = 1) => z.string().trim().min(min).max(max);

// ---------------------------------------------------------------- the draft's fields

/** A trade in a city or in one suburb of it, in the fields the code-built pages use. */
export const PageDraftFields = z.strictObject({
  pageKind: z.enum(['trade_city', 'trade_suburb']),
  /** One trade, as the matcher names it (`HANDYMAN_SKILLS`). */
  trade: words(40),
  /** An area of `area.coverage`. */
  city: words(60),
  /** A place inside that area; present exactly on a suburb page. */
  suburb: words(60).nullable(),
  title: words(70),
  metaDescription: words(170),
  intro: words(800),
  benefits: z.array(words(200)).min(3).max(6),
  sections: z
    .array(z.strictObject({ heading: words(80), body: words(1200) }))
    .min(1)
    .max(6),
  faq: z
    .array(z.strictObject({ q: words(140), a: words(600) }))
    .min(3)
    .max(5),
});
export type PageDraftFields = z.infer<typeof PageDraftFields>;

/** Words and dates only: the gift's terms are copied by code from the last approved offer. */
export const OfferDraftFields = z.strictObject({
  name: words(60),
  pageWords: words(200),
  whatsappWords: words(200, 8),
  startDay: day,
  endDay: day,
  snow: z.boolean(),
});
export type OfferDraftFields = z.infer<typeof OfferDraftFields>;

export const GrowthDraftInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), fields: PageDraftFields }),
  z.strictObject({ kind: z.literal('offer'), fields: OfferDraftFields }),
]);
export type GrowthDraftInput = z.infer<typeof GrowthDraftInput>;

// ---------------------------------------------------------------- the reason

/** What a figure was read from. */
export const GROWTH_FIGURE_SOURCES = [
  'paid_jobs_by_page',
  'paid_jobs_by_campaign',
  'page_test',
  'paid_jobs_by_offer',
  'search_console',
  'diary_room',
] as const;
export type GrowthFigureSource = (typeof GROWTH_FIGURE_SOURCES)[number];

/** How many job ids one figure lists; the figure's value counts them all. */
export const GROWTH_FIGURE_JOBS_LISTED = 50;

/** One figure that chose the draft, with the jobs behind it. Words here are for the founder alone. */
export const GrowthFigure = z.strictObject({
  source: z.enum(GROWTH_FIGURE_SOURCES),
  label: words(80),
  value: z.number().int().min(0),
  jobIds: z.array(id).max(GROWTH_FIGURE_JOBS_LISTED),
});
export type GrowthFigure = z.infer<typeof GrowthFigure>;

export const GrowthReason = z.strictObject({ figures: z.array(GrowthFigure).min(1).max(8) });
export type GrowthReason = z.infer<typeof GrowthReason>;

// ---------------------------------------------------------------- the content checks

export const GROWTH_CHECKS = [
  'typed_figure',
  'ai_word',
  'gas_work',
  'multi_trade',
  'unknown_token',
  'place_not_covered',
  'trade_not_covered',
  'dates',
  'shape',
] as const;
export type GrowthCheck = (typeof GROWTH_CHECKS)[number];

export interface GrowthProblem {
  check: GrowthCheck;
  /** The plain reason the founder reads, naming the field. */
  message: string;
}

/** What the business covers, read from its settings by the caller. */
export interface GrowthCoverage {
  /** The area of `area.coverage` that covers a place, from the one coverage check; null when none does. */
  areaOf(place: string): string | null;
  trades: readonly string[];
}

/** The trades a page may be for: every trade a handyman is matched on but `other`, and never gas. */
export const GROWTH_TRADES: readonly string[] = HANDYMAN_SKILLS.filter(
  (trade) => trade !== 'other' && !/gas|boiler/.test(trade),
);

const TOKEN = /\{([A-Za-z]+)\}/g;
const ALLOWED_TOKENS: readonly string[] = [...GROWTH_FIGURE_TOKENS, ...GROWTH_NAME_TOKENS];

const TYPED_FIGURE =
  /[£$€%\d]|\b(?:per\s*cent|percent|hourly|hour(?:ly)?\s+rate|per\s+hour|an\s+hour|p\/h|day\s+rate|daily\s+rate|per\s+day|a\s+day\s+rate|half[- ]day\s+rate|pounds?|quid|pence)\b/i;
const AI_WORD = /\b(?:ai|a\.i\.|artificial\s+intelligence|chat\s*bots?|bots?|models?|algorithms?)\b|gpt/i;
const GAS_WORK = /\b(?:gas|boilers?|gas\s+safe|combi)\b/i;
const MULTI_TRADE =
  /\bmulti[- ]?trade\b|\bmultiple\s+trades\b|\bfull\s+(?:renovation|refurbishment|rewire)\b|\bextensions?\b|\bproject\s+manage(?:ment|d)?\b|\bcomplete\s+(?:renovation|refurbishment)\b/i;

function problemsInWords(field: string, text: string): GrowthProblem[] {
  const found: GrowthProblem[] = [];
  const unknown = new Set<string>();
  const bare = text.replace(TOKEN, (_all, name: string) => {
    if (!ALLOWED_TOKENS.includes(name)) unknown.add(name);
    return ' ';
  });
  for (const name of unknown)
    found.push({ check: 'unknown_token', message: `${field} uses {${name}}, which the code does not fill` });
  if (TYPED_FIGURE.test(bare))
    found.push({
      check: 'typed_figure',
      message: `${field} types a figure or a rate; a figure enters only as {insuredAmount}, {guarantee} or {minimum}`,
    });
  if (AI_WORD.test(bare))
    found.push({ check: 'ai_word', message: `${field} names AI or a machine as the writer` });
  if (GAS_WORK.test(bare))
    found.push({ check: 'gas_work', message: `${field} is about gas work, which Handy does not take on` });
  if (MULTI_TRADE.test(bare))
    found.push({ check: 'multi_trade', message: `${field} sells a project across several trades` });
  return found;
}

const norm = (value: string) => value.trim().toLowerCase();

/** Every word the draft would show a customer, with the field it is in. */
export function growthDraftWords(draft: GrowthDraftInput): { field: string; text: string }[] {
  if (draft.kind === 'offer') {
    const f = draft.fields;
    return [
      { field: 'name', text: f.name },
      { field: 'pageWords', text: f.pageWords },
      { field: 'whatsappWords', text: f.whatsappWords },
    ];
  }
  const f = draft.fields;
  return [
    { field: 'title', text: f.title },
    { field: 'metaDescription', text: f.metaDescription },
    { field: 'intro', text: f.intro },
    ...f.benefits.map((text, i) => ({ field: `benefits ${i + 1}`, text })),
    ...f.sections.flatMap((s, i) => [
      { field: `section ${i + 1} heading`, text: s.heading },
      { field: `section ${i + 1} body`, text: s.body },
    ]),
    ...f.faq.flatMap((q, i) => [
      { field: `question ${i + 1}`, text: q.q },
      { field: `answer ${i + 1}`, text: q.a },
    ]),
  ];
}

/**
 * Every content check a draft must pass, run on each save and on each edit. An empty list is a draft
 * that may wait for the founder; each problem names its check and the field.
 */
export function checkGrowthDraft(input: unknown, coverage: GrowthCoverage): GrowthProblem[] {
  const parsed = GrowthDraftInput.safeParse(input);
  if (!parsed.success)
    return parsed.error.issues.map((issue) => ({
      check: 'shape' as const,
      message: `${issue.path.join('.') || 'draft'}: ${issue.message}`,
    }));
  const draft = parsed.data;
  const problems = growthDraftWords(draft).flatMap(({ field, text }) => problemsInWords(field, text));
  if (draft.kind === 'offer') {
    const { startDay, endDay } = draft.fields;
    if (endDay < startDay) problems.push({ check: 'dates', message: 'the offer ends before it starts' });
    return problems;
  }
  const f = draft.fields;
  if (!coverage.trades.some((trade) => norm(trade) === norm(f.trade)))
    problems.push({ check: 'trade_not_covered', message: `${f.trade} is not a trade the business covers` });
  if (/[,&/+]|\band\b/i.test(f.trade))
    problems.push({ check: 'multi_trade', message: 'a page is for one trade' });
  const cityArea = coverage.areaOf(f.city);
  if (!cityArea)
    problems.push({
      check: 'place_not_covered',
      message: `${f.city} is outside the area the business covers`,
    });
  if ((f.pageKind === 'trade_suburb') !== (f.suburb !== null))
    problems.push({ check: 'shape', message: 'a suburb page names its suburb and a city page does not' });
  if (f.suburb !== null) {
    const suburbArea = coverage.areaOf(f.suburb);
    if (!suburbArea || (cityArea && suburbArea !== cityArea))
      problems.push({
        check: 'place_not_covered',
        message: `${f.suburb} is outside ${f.city}, which the business covers`,
      });
  }
  return problems;
}

// ---------------------------------------------------------------- the screen

export const GrowthDraftView = z.object({
  id,
  kind: z.enum(GROWTH_DRAFT_KINDS),
  state: z.enum(GROWTH_DRAFT_STATES),
  fields: z.union([PageDraftFields, OfferDraftFields]),
  reason: GrowthReason,
  createdAt: z.iso.datetime(),
  /** When a draft nobody answers lapses. */
  lapsesAt: z.iso.datetime(),
  /** The founder changed the words before approving them. */
  edited: z.boolean(),
});
export type GrowthDraftView = z.infer<typeof GrowthDraftView>;

export const GrowthDraftsView = z.object({
  waiting: z.array(GrowthDraftView),
  /** The title of each job a figure names, so a number opens its jobs. */
  jobs: z.array(z.object({ jobId: id, title: z.string() })),
  max: z.number().int().positive(),
});
export type GrowthDraftsView = z.infer<typeof GrowthDraftsView>;

export const GrowthApproveRequest = z.strictObject({});
/** Change, then approve: the founder's edit, checked like any save. */
export const GrowthChangeRequest = z.strictObject({ draft: GrowthDraftInput });
export const GrowthRejectRequest = z.strictObject({
  reason: words(300).regex(/^[^\n\r]*$/, 'a reason is one line'),
});

/** Why the API refused a verdict. */
export const GROWTH_REFUSALS = ['not_found', 'not_waiting', 'content', 'too_many_waiting'] as const;
export type GrowthRefusal = (typeof GROWTH_REFUSALS)[number];

/** The routes the founder's panel uses. Spread into `API_ROUTES` (./api); only types come from ./api. */
export const GROWTH_ROUTES = {
  growthDrafts: { path: '/v1/growth/drafts', anyOf: ['growth.approve'], response: GrowthDraftsView },
  growthDraftApprove: {
    path: '/v1/growth/drafts/:id/approve',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthApproveRequest,
    response: GrowthDraftsView,
  },
  growthDraftChange: {
    path: '/v1/growth/drafts/:id/change',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthChangeRequest,
    response: GrowthDraftsView,
  },
  growthDraftReject: {
    path: '/v1/growth/drafts/:id/reject',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthRejectRequest,
    response: GrowthDraftsView,
  },
} as const satisfies Record<string, ApiRoute>;
