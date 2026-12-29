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
 * Pure: the service that saves, approves and lapses drafts is in @handy-os/orchestration (`growth-drafts.ts`);
 * the founder's verdicts are read back per draft with `readGrowthDecisions` (@handy-os/desk), which feeds
 * nothing to the autonomy ladder.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { OfferGift, offerPounds } from './offers';
import { pageBodyLinks, pageTargetProblem } from './page-path';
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
/** A job id as it is stored and compared: lower case, whatever spelling it arrived in. */
const jobId = z.uuid().transform((value) => value.toLowerCase());
const day = z.iso.date();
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
  /** Whether the website falls snow while it is live; a drafts stored before it existed has none. */
  snow: z.boolean().default(false),
});
export type OfferDraftFields = z.infer<typeof OfferDraftFields>;

/**
 * An offer draft's fields as a read carries them: without `snow`, which the read adds beside them. A
 * browser from before snow parses these fields strictly and would reject a draft that held it.
 */
export const OfferDraftViewFields = OfferDraftFields.omit({ snow: true });
export type OfferDraftViewFields = z.infer<typeof OfferDraftViewFields>;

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

/** The sources whose figure counts searches or diary room, not jobs. */
export const GROWTH_UNJOBBED_SOURCES: readonly GrowthFigureSource[] = ['search_console', 'diary_room'];

/** One figure that chose the draft, with the jobs behind it. Words here are for the founder alone. */
export const GrowthFigure = z
  .strictObject({
    source: z.enum(GROWTH_FIGURE_SOURCES),
    label: words(80),
    value: z.number().int().min(0),
    jobIds: z.array(jobId),
  })
  .superRefine((figure, ctx) => {
    const counted = GROWTH_UNJOBBED_SOURCES.includes(figure.source);
    // A figure counting jobs lists every job it counts, so each number opens all of its jobs and an
    // erasure finds the draft; one that counts searches or diary room has none, and says so on the panel.
    const expected = counted ? 0 : figure.value;
    if (new Set(figure.jobIds).size !== figure.jobIds.length || figure.jobIds.length !== expected)
      ctx.addIssue({
        code: 'custom',
        path: ['jobIds'],
        message: counted
          ? 'this figure has no jobs behind it'
          : `this figure lists the ${expected} jobs it counts, each once`,
      });
  });
export type GrowthFigure = z.infer<typeof GrowthFigure>;

export const GrowthReason = z.strictObject({ figures: z.array(GrowthFigure).min(1).max(8) });
export type GrowthReason = z.infer<typeof GrowthReason>;

// ---------------------------------------------------------------- the content checks

/** What a page must clear to be indexable. A record clears it when drafted and when approved. */
export const SEO_THIN_CONTENT = {
  minVisibleWords: 250,
  minFaqItems: 3,
  minInternalLinks: 4,
  /** Different words in a page's own text: a repeated word is not depth. */
  minDistinctOwnWords: 100,
} as const;

export const GROWTH_CHECKS = [
  'typed_figure',
  'ai_word',
  'gas_work',
  'multi_trade',
  'unknown_token',
  'place_not_covered',
  'trade_not_covered',
  'dates',
  'thin_content',
  'shape',
] as const;
export type GrowthCheck = (typeof GROWTH_CHECKS)[number];

export interface GrowthProblem {
  check: GrowthCheck;
  /** The plain reason the founder reads, naming the field. */
  message: string;
}

const ownWords = (fields: PageDraftFields): string[] =>
  [
    fields.intro,
    ...fields.benefits,
    ...fields.sections.flatMap((s) => [s.heading, s.body]),
    ...fields.faq.flatMap((f) => [f.q, f.a]),
  ]
    .join(' ')
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token));

/** Every word the page says on its own: a token with a letter or a digit counts as one word. */
export const pageOwnWordCount = (fields: PageDraftFields): number => ownWords(fields).length;

/** The thin-content guard on a record's own words: the shared layout does not count toward its depth. */
export function pageThinProblems(fields: PageDraftFields): GrowthProblem[] {
  const problems: GrowthProblem[] = [];
  const words = pageOwnWordCount(fields);
  if (words < SEO_THIN_CONTENT.minVisibleWords)
    problems.push({
      check: 'thin_content',
      message: `the page says ${words} words of its own; a page needs ${SEO_THIN_CONTENT.minVisibleWords} to be indexed`,
    });
  const distinct = new Set(ownWords(fields).map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''))).size;
  if (distinct < SEO_THIN_CONTENT.minDistinctOwnWords)
    problems.push({
      check: 'thin_content',
      message: `the page uses ${distinct} different words; it needs ${SEO_THIN_CONTENT.minDistinctOwnWords}`,
    });
  if (fields.faq.length < SEO_THIN_CONTENT.minFaqItems)
    problems.push({
      check: 'thin_content',
      message: `the page has ${fields.faq.length} questions; it needs ${SEO_THIN_CONTENT.minFaqItems}`,
    });
  const links = new Set(pageBodyLinks(fields)).size;
  if (links < SEO_THIN_CONTENT.minInternalLinks)
    problems.push({
      check: 'thin_content',
      message: `the page links to ${links} of the website's pages; it needs ${SEO_THIN_CONTENT.minInternalLinks}`,
    });
  return problems;
}

/** What the business covers, read from its settings by the caller. */
export interface GrowthCoverage {
  /** The areas of `area.coverage`, each with the places in it. */
  areas: readonly { name: string; places: readonly string[] }[];
  /** Whether somebody cleared to take work today holds the trade, as the welcome gift reads it. */
  coversTrade(trade: string): boolean;
}

/** The trades a page may be for: every trade a handyman is matched on but `other`, and never gas. */
export const GROWTH_TRADES: readonly string[] = HANDYMAN_SKILLS.filter(
  (trade) => trade !== 'other' && !/gas|boiler/.test(trade),
);

const TOKEN = /\{([A-Za-z]+)\}/g;
const ALLOWED_TOKENS: readonly string[] = [...GROWTH_FIGURE_TOKENS, ...GROWTH_NAME_TOKENS];

const NUMBER_WORD =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|half|double|triple)';
/** A figure or rate typed out: a digit or money sign, a number word with its unit, or a stated rate. */
const TYPED_FIGURE = new RegExp(
  `[£$€%\\d]|\\b${NUMBER_WORD}[- ](?:[a-z]+[- ]){0,2}?(?:years?|months?|weeks?|days?|hours?|minutes?|pounds?)\\b|` +
    `\\b(?:half|quarter|a\\s+third)\\s+(?:price|off|on|the\\s+(?:price|labour|cost))\\b|` +
    `\\b(?:save|saving|savings)\\s+(?:a\\s+)?(?:${NUMBER_WORD}|third)\\b|\\b${NUMBER_WORD}\\s+(?:off|discount)\\b|` +
    String.raw`\b(?:buy\s+one\W+get\s+one|bogof|two\s+for\s+one)\b|\b(?:lifetime|life-?long)\s+guarantee\b|\b(?:per\s*cent|percent|hourly|hour(?:ly)?\s+rate|per\s+hour|an\s+hour|p\/h|day\s+rate|daily\s+rate|per\s+day|half[- ]day\s+rate|pounds?|quid|pence)\b`,
  'i',
);
const AI_WORD = /\b(?:ai|a\.i\.|artificial\s+intelligence|chat\s*bots?|bots?|models?|algorithms?)\b|gpt/i;
const GAS_WORK = /\b(?:gas|lpg|propane|boilers?|gas\s+safe|combi|flues?)\b/i;
const MULTI_TRADE =
  /\bmulti[- ]?trade\b|\bmultiple\s+trades\b|\b(?:all|every|several|many)\s+trades?\b|\b(?:full|complete|whole)\s+(?:renovation|refurbishment|rewire|bathroom|kitchen|house)\b|\b(?:bathroom|kitchen)\s+(?:refits?|installations?|fittings?|renovations?|makeovers?|upgrades?|overhauls?|remodel(?:s|ling)?|projects?)\b|\b(?:upgrade|overhaul|remodel|redo|replace|new)\s+(?:your\s+|a\s+|the\s+)?(?:whole\s+)?(?:bathroom|kitchen)\b|\brefits?\b|\bextensions?\b|\bconversions?\b|\bproject\s+manage(?:ment|d)?\b/i;

/** One stem per trade; two joined by "and", "plus" or a comma offer the two trades as one piece of work. */
const TRADE_STEM =
  '(?:plumb\\w*|wir(?:e|es|ed|ing)|rewir\\w*|electric\\w*|carpent\\w*|joiner\\w*|plaster\\w*|til(?:e|es|ing)|roof\\w*|paint\\w*|decorat\\w*|bricklay\\w*|glaz\\w*)';
/** "with X" bundles a trade only when X is work offered ("with plumbing included"), not a fitting met on the way ("with electrical sockets masked"). */
const WITH_OFFERED = String.raw`with\s+(?=${TRADE_STEM}\s+(?:included|too|work|services?|jobs?|repairs?|as\s+well|thrown\s+in)\b)`;
const TRADE_JOIN = String.raw`(?:\s*,\s*(?:and\s+|plus\s+|then\s+|${WITH_OFFERED}|including\s+|also\s+)?|\s*&\s*|\s+(?:and|plus|then|including|also|as\s+well\s+as)\s+|\s+${WITH_OFFERED})`;
/** A run of trades joined into one list: "plumbing, wiring and tiling". */
const TRADE_CHAIN = new RegExp(`\\b${TRADE_STEM}(?:${TRADE_JOIN}${TRADE_STEM})+`, 'gi');

/** Each stem's trade: "painting" and "decorating" are one trade, so naming both is not a second trade. */
const STEM_TRADE: readonly [RegExp, string][] = [
  [/^plumb/i, 'plumbing'],
  [/^(?:wir|rewir|electric)/i, 'electrical'],
  [/^(?:carpent|joiner)/i, 'carpentry'],
  [/^plaster/i, 'plastering'],
  [/^til/i, 'tiling'],
  [/^roof/i, 'roofing'],
  [/^(?:paint|decorat)/i, 'painting'],
  [/^bricklay/i, 'brickwork'],
  [/^glaz/i, 'glazing'],
];
const tradeOfStem = (word: string) => STEM_TRADE.find(([stem]) => stem.test(word))?.[1] ?? word;
/** Whether any joined list of trades holds more than one trade once aliases are resolved. */
const namesSeveralTrades = (text: string) =>
  [...text.matchAll(TRADE_CHAIN)].some(
    (chain) =>
      new Set(
        chain[0]
          .split(/[^A-Za-z]+/)
          .filter((word) => STEM_TRADE.some(([stem]) => stem.test(word)))
          .map(tradeOfStem),
      ).size > 1,
  );

/** The tokens the code fills for a kind of draft: a page's figures and names, an offer's {minimum} alone. */
const PAGE_TOKENS: readonly string[] = ALLOWED_TOKENS;
const OFFER_TOKENS: readonly string[] = ['minimum'];

function problemsInWords(
  field: string,
  text: string,
  tokens: readonly string[] = PAGE_TOKENS,
): GrowthProblem[] {
  const found: GrowthProblem[] = [];
  const unknown = new Set<string>();
  const bare = text.replace(TOKEN, (_all, name: string) => {
    if (!tokens.includes(name)) unknown.add(name);
    return ' ';
  });
  const only = tokens.map((name) => `{${name}}`).join(', ');
  for (const name of unknown)
    found.push({
      check: 'unknown_token',
      message: `${field} uses {${name}}, which the code does not fill${tokens === OFFER_TOKENS ? `: only ${only}` : ''}`,
    });
  // Any brace left over is a placeholder written wrongly, which would reach customers as typed.
  if (/[{}]/.test(bare))
    found.push({
      check: 'unknown_token',
      message: `${field} has a placeholder the code does not fill; the only ones are ${only}`,
    });
  if (TYPED_FIGURE.test(bare))
    found.push({
      check: 'typed_figure',
      message: `${field} types a figure or a rate; a figure enters only as ${only}`,
    });
  if (AI_WORD.test(bare))
    found.push({ check: 'ai_word', message: `${field} names AI or a machine as the writer` });
  if (GAS_WORK.test(bare))
    found.push({ check: 'gas_work', message: `${field} is about gas work, which Handy does not take on` });
  if (MULTI_TRADE.test(bare) || namesSeveralTrades(bare))
    found.push({ check: 'multi_trade', message: `${field} sells a project across several trades` });
  return found;
}

const norm = (value: string) => value.trim().toLowerCase();

/** The one token an offer's words may carry: the code fills it from the gift's own minimum spend. */
export const OFFER_FILLABLE_TOKEN = 'minimum';

/**
 * An offer draft's words as they enter the Offers record: {minimum} becomes the gift's minimum spend.
 * The words never carry a typed figure, so the gift's terms are the only source of a pound in them.
 */
export const fillOfferWords = (text: string, gift: Pick<OfferGift, 'minQuotePence'>): string =>
  text.replaceAll(`{${OFFER_FILLABLE_TOKEN}}`, offerPounds(gift.minQuotePence));

/** Words that follow a targeting cue without naming a place ("available in any month"). */
const NOT_A_PLACE =
  /^(?:the|your|any|all|every|each|our|one|two|three|this|that|these|those|most|some|a|an|store|stores|selected|participating|january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|autumn|winter|weekdays?|weekends?|evenings?|mornings?|term|time|full|part)$/i;
/** Words that start what follows a list of places ("over {minimum}", "with a booking"), not another place. */
const TAIL_WORD =
  /^(?:over|with|when|if|from|until|till|for|on|to|after|before|during|between|at|by|while|so|then|but|just|free|get|book|call|message|text|whatsapp|as|up|off|save|once|this|that|only)$/i;
/** "available in X", "only in X", "serving X", "across X", "customers in X": what follows is the promise. */
const TARGET_CUE =
  /\b(?:(?:available|valid|offered|operating|working|based|only)\s+(?:only\s+)?(?:in|across|near|within)|serving|covering|across|customers\s+in|homes\s+in)\s+([^.!?;:()\n]{1,80})/gi;
/** Towns an offer's words might name beside a cue-free mention ("Leeds only"); a covered one is fine. */
export const GROWTH_KNOWN_PLACES: readonly string[] = [
  'Birmingham',
  'Bradford',
  'Brighton',
  'Bristol',
  'Cambridge',
  'Cardiff',
  'Coventry',
  'Edinburgh',
  'Glasgow',
  'Hull',
  'Leeds',
  'Leicester',
  'Liverpool',
  'London',
  'Manchester',
  'Newcastle',
  'Norwich',
  'Oxford',
  'Plymouth',
  'Portsmouth',
  'Sheffield',
  'Southampton',
  'Stoke',
  'Sunderland',
  'Wolverhampton',
  'York',
];

/**
 * The place the words promise that the business's areas do not hold, or null. A targeting cue is read
 * with the longest run of words that names a covered place; if none does, what follows the cue is the
 * unresolved target. A known town named anywhere, in any case, that is not covered is also refused.
 */
function unresolvedPlace(text: string, coverage: GrowthCoverage): string | null {
  const covered = new Set(coverage.areas.flatMap((a) => [a.name, ...a.places].map(norm)));
  const holds = (words: string[]) =>
    [3, 2, 1].some((n) => words.length >= n && covered.has(norm(words.slice(0, n).join(' '))));
  for (const match of text.matchAll(TARGET_CUE)) {
    // Every item of the list is a target, whatever its case: "Nottingham, Beeston and mansfield". A
    // tail word such as "over" ends the list.
    const items = match[1]!
      .replace(/\{[A-Za-z]+\}/g, ' ')
      .split(/\s*(?:,|&|\band\b|\bor\b|\bplus\b|\bas\s+well\s+as\b|\/)\s*/i)
      .map((item) =>
        item
          .trim()
          .replace(/^(?:including|also|as\s+well\s+as)\s+/i, '')
          .split(/\s+/)
          .filter(Boolean),
      )
      .filter((words) => words.length);
    for (const [i, words] of items.entries()) {
      if (NOT_A_PLACE.test(words[0]!) && !covered.has(norm(words[0]!))) continue;
      if (i > 0 && TAIL_WORD.test(words[0]!)) break;
      if (!holds(words)) return words.slice(0, 2).join(' ');
    }
  }
  return (
    GROWTH_KNOWN_PLACES.find(
      (name) => !covered.has(norm(name)) && new RegExp(`\\b${name}\\b`, 'i').test(text),
    ) ?? null
  );
}

/** What each trade is called in a customer's words, beside its own name. */
const TRADE_CLAIM: Readonly<Record<string, string>> = {
  plumbing: 'plumbers?|plumbing\\s+(?:work|repairs?|jobs?|services?)',
  electrical: 'electricians?|electrical\\s+(?:work|repairs?|jobs?|services?)|rewiring',
  carpentry: 'carpenters?|carpentry|joiners?',
  painting: 'painters?|decorators?|painting(?:\\s+and\\s+decorating)?',
  tiling: 'tilers?|tiling',
  plastering: 'plasterers?|plastering',
  lock_change: 'locksmiths?',
  guttering: 'guttering',
  pressure_washing: 'pressure[- ]washing',
  fencing: 'fencing',
  garden_maintenance: 'gardeners?|gardening',
  flooring: 'flooring',
  windows: 'window\\s+(?:repairs?|fitting)',
};
/** Whether the words offer a trade: its own name, its usual names, or its plural. */
const tradeClaimed = (text: string, trade: string) =>
  new RegExp(
    `\\b(?:${trade.replace(/_/g, '[ _-]')}s?${TRADE_CLAIM[trade] ? `|${TRADE_CLAIM[trade]}` : ''})\\b`,
    'i',
  ).test(text);

/** The first trade the words offer that nobody cleared holds. */
const uncoveredTrade = (text: string, coverage: GrowthCoverage) =>
  GROWTH_TRADES.find((name) => tradeClaimed(text, name) && !coverage.coversTrade(name));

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
  const problems = growthDraftWords(draft).flatMap(({ field, text }) =>
    problemsInWords(field, text, draft.kind === 'offer' ? OFFER_TOKENS : PAGE_TOKENS),
  );
  if (draft.kind === 'offer') {
    const { startDay, endDay } = draft.fields;
    if (endDay < startDay) problems.push({ check: 'dates', message: 'the offer ends before it starts' });
    // An offer is business-wide, but its words may not target a place or a trade the business does not cover.
    for (const { field, text } of growthDraftWords(draft)) {
      const place = unresolvedPlace(text, coverage);
      if (place)
        problems.push({
          check: 'place_not_covered',
          message: `${field} targets ${place}, which is not a place the business covers`,
        });
      const trade = uncoveredTrade(text, coverage);
      if (trade)
        problems.push({
          check: 'trade_not_covered',
          message: `${field} offers ${trade.replace(/_/g, ' ')}, which the business does not cover`,
        });
    }
    return problems;
  }
  for (const { field, text } of growthDraftWords(draft)) {
    // The renderer has no minimum charge to fill on a page, so the token would reach a visitor as typed.
    if (/\{minimum\}/.test(text))
      problems.push({
        check: 'unknown_token',
        message: `${field} uses {minimum}, which a page does not fill`,
      });
    const place = unresolvedPlace(text, coverage);
    if (place)
      problems.push({
        check: 'place_not_covered',
        message: `${field} targets ${place}, which is not a place the business covers`,
      });
    const offered = uncoveredTrade(text, coverage);
    if (offered && !problems.some((p) => p.check === 'trade_not_covered'))
      problems.push({
        check: 'trade_not_covered',
        message: `${field} offers ${offered.replace(/_/g, ' ')}, which the business does not cover`,
      });
  }
  const f = draft.fields;
  problems.push(...pageThinProblems(f));
  if (!GROWTH_TRADES.some((trade) => norm(trade) === norm(f.trade)) || !coverage.coversTrade(f.trade))
    problems.push({ check: 'trade_not_covered', message: `${f.trade} is not a trade the business covers` });
  if (/[,&/+]|\band\b/i.test(f.trade))
    problems.push({ check: 'multi_trade', message: 'a page is for one trade' });
  const unreachable = pageTargetProblem(f);
  if (unreachable) problems.push({ check: 'shape', message: unreachable });
  const area = coverage.areas.find((a) => norm(a.name) === norm(f.city));
  if (!area)
    problems.push({ check: 'place_not_covered', message: `${f.city} is not an area the business covers` });
  if ((f.pageKind === 'trade_suburb') !== (f.suburb !== null))
    problems.push({ check: 'shape', message: 'a suburb page names its suburb and a city page does not' });
  if (f.suburb !== null && area && !area.places.some((p) => norm(p) === norm(f.suburb!)))
    problems.push({
      check: 'place_not_covered',
      message: `${f.suburb} is not a place in ${area.name}, which the business covers`,
    });
  return problems;
}

// ---------------------------------------------------------------- the screen

export const GrowthDraftView = z.object({
  id,
  kind: z.enum(GROWTH_DRAFT_KINDS),
  state: z.enum(GROWTH_DRAFT_STATES),
  fields: z.union([PageDraftFields, OfferDraftViewFields]),
  /** An offer draft's snow, beside its fields so an older browser's strict parse of them still holds. */
  snow: z.boolean().default(false),
  reason: GrowthReason,
  createdAt: z.iso.datetime(),
  /** When a draft nobody answers lapses. */
  lapsesAt: z.iso.datetime(),
  /** The founder changed the words before approving them. */
  edited: z.boolean(),
  /** An offer draft's gift terms, as the code would copy them now; null on a page. Never written by the agent. */
  gift: OfferGift.nullable().default(null),
});
export type GrowthDraftView = z.infer<typeof GrowthDraftView>;

export const GrowthDraftsView = z.object({
  waiting: z.array(GrowthDraftView),
  /** The title of each job a figure names, so a number opens its jobs. */
  jobs: z.array(z.object({ jobId: id, title: z.string() })),
  max: z.number().int().positive(),
});
export type GrowthDraftsView = z.infer<typeof GrowthDraftsView>;

/** What a verdict answers with: the panel reads the waiting list again itself. */
export const GrowthAnswered = z.strictObject({
  id,
  state: z.enum(['approved', 'changed', 'rejected']),
});
export type GrowthAnswered = z.infer<typeof GrowthAnswered>;

/**
 * `giftRevision` is `offerGiftRevision` of the gift the panel showed on an offer draft: the server
 * chooses the gift and refuses the approval when it is no longer that one. A page draft sends none.
 */
export const GrowthApproveRequest = z.strictObject({ giftRevision: z.string().max(100).optional() });
/** Change, then approve: the founder's edit, checked like any save. */
export const GrowthChangeRequest = z.strictObject({
  draft: GrowthDraftInput,
  giftRevision: z.string().max(100).optional(),
});
export const GrowthRejectRequest = z.strictObject({
  reason: words(300).regex(/^[^\n\r]*$/, 'a reason is one line'),
});

/** Why the API refused a verdict. */
export const GROWTH_REFUSALS = [
  'not_found',
  'not_waiting',
  'content',
  'too_many_waiting',
  'gift_changed',
] as const;
export type GrowthRefusal = (typeof GROWTH_REFUSALS)[number];

/** The routes the founder's panel uses. Spread into `API_ROUTES` (./api); only types come from ./api. */
export const GROWTH_ROUTES = {
  growthDrafts: { path: '/v1/growth/drafts', anyOf: ['growth.approve'], response: GrowthDraftsView },
  growthDraftApprove: {
    path: '/v1/growth/drafts/:id/approve',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthApproveRequest,
    response: GrowthAnswered,
  },
  growthDraftChange: {
    path: '/v1/growth/drafts/:id/change',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthChangeRequest,
    response: GrowthAnswered,
  },
  growthDraftReject: {
    path: '/v1/growth/drafts/:id/reject',
    method: 'POST',
    anyOf: ['growth.approve'],
    body: GrowthRejectRequest,
    response: GrowthAnswered,
  },
} as const satisfies Record<string, ApiRoute>;
