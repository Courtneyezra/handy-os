import { jobWords, lineCovers } from '../job-coverage';
import { FILING_GUIDE } from './filing';
import { PresentationDirectives } from '@handy-os/contracts';
/**
 * The quote agent (WP5, PRD requirements 13 and 14): one structured-generation step that drafts a
 * scoped job's quote for the handyman to approve. Its tools are read first, in the closed vocabulary
 * (`AGENT_TOOLS`): `rate_card`, `materials_catalogue`, `materials_search`, `similar_past_quotes`, `prior_attempt` and
 * `suggest_slots` (after the call, for the draft's time on site). One call on `QUOTE_MODEL` returns,
 * from the brief's words and what the photos and videos showed, each line with its category from the
 * closed list, its time, its materials, what it is priced assuming, what it does not include and its
 * steps for the customer, with a per-line confidence; the open questions with their impact; and the
 * quote's headline, its one-line summary and a plain-English explanation.
 *
 * What the model never decides, because code does:
 *
 * - **A price.** The model is shown no money: catalogue items by name and unit, past quotes by their
 *   description and materials, never their time. The price is the rate card's arithmetic and the business's price factors
 *   (`priceWithFactors` in @handy-os/domain), written by the one price writer in `@handy-os/quoting`;
 *   `previewQuotePrice` here is the same arithmetic for the eval trial.
 * - **A catalogue item.** A material that is not in the catalogue the tools returned is taken off the
 *   line, marked on it as unresolved and asked as an open question. So the draft never carries an
 *   invented item (the quote suite's hard gate, EVALS.md section 5).
 *
 * The catalogue the model reads is searched, not the list's first rows (the founder's decisions of
 * 23 Nov 2026): the category's items, then `materials_search` by the words of the brief. When the
 * model says the work needs a part no item shown matches, the part's own name is searched once more,
 * and if that finds items the model has not seen it is asked again with them. A part that still has
 * no match comes back as an allowance: its name, how many, and the model's estimate of its trade
 * cost. That estimate is the one figure the model writes; code charges it at the business's mark-up,
 * marks it as an estimate, and the handyman confirms the real part when he prices. A needed part with
 * neither a match nor an estimate is never priced at nothing in silence: it is marked on its line
 * (`unresolved`) and asked at medium impact. A material the customer supplies stays on the line with
 * a flag, charged at nothing.
 * - **A date.** The Flex date options are `suggest_slots`'s days for each tier, copied as they came.
 *
 * A second attempt after the handyman's clarification reads `prior_attempt` and keeps a line's key
 * when it is the same piece of work, so the version it becomes carries a diff against the first.
 *
 * Proved by `quote-agent.test.ts` and the quote suite bound in `tools/evals/agents.ts`.
 */
import {
  FLEX_TIERS,
  GATE_TAXONOMY,
  JOB_CATEGORIES,
  type JobCategory,
  OPEN_QUESTION_IMPACTS,
  subcategoriesAcross,
  subcategoriesFor,
  type AgentTool,
  type FlexTier,
  type OpenQuestionImpact,
} from '@handy-os/contracts';
import {
  DEFAULT_PRICE_FACTORS,
  NO_FACTOR_INPUTS,
  priceWithFactors,
  questionAbout,
  questionOwners,
  tradeDetailsAsked,
  gateFieldSlug,
  jobFieldKey,
  lineCategory,
  saysWeSupply,
  saysCustomerSupplies,
  onlyHandymanSupplies,
  chargedOnTopOfTvMount,
  mountsTv,
  tvExtraLines,
  type GateFieldRule,
  type PriceCard,
  type PriceFactorInputs,
  type PriceFactorsConfig,
  type RateCard,
} from '@handy-os/domain';
import { z } from 'zod';
import { QUOTE_MODEL, type ModelClient } from '../models/clients';
import { namesAsbestos, namesGasWork, type ApprovedKnowledge, type ModelCallRecord } from '@handy-os/desk';
import { knowledgeReference } from '../tools/lead/business-facts';
import {
  findProductPrice,
  isPriceSourceNote,
  priceQueryFor,
  PRICE_SEARCHES_PER_DRAFT,
  priceSourceNote,
  type FoundPrice,
} from './product-price';

// ---------------------------------------------------------------- what the tools answer

/**
 * Handy's price card as the `rate_card` tool answers it: what the customer pays, the same whoever
 * does the work (call C5a). Never shown to the model; the preview prices with it.
 */
export interface RateCardView extends RateCard {
  /** Which card: `pricecard:v<version>`. */
  ref: string;
  version?: number;
  /** A category's own rate, where it is not the card's. */
  categoryHourlyPence?: Partial<Record<string, number>>;
  /** A category's own minimum for the category floor, where it is not the market's. */
  categoryMinimumPence?: Partial<Record<string, number>>;
}

export interface CatalogueItem {
  /** The price-list reference the line cites (`sku:<code>`). */
  ref: string;
  name: string;
  unit: string;
  /** The list cost. Read by the price arithmetic; never shown to the model. */
  unitCostPence: number;
  category?: string | null;
}

export interface PastQuoteLine {
  description: string;
  hours: number;
  materials: string[];
}

export interface PastQuote {
  ref: string;
  category: string;
  lines: PastQuoteLine[];
}

export interface PriorAttemptLine {
  /** Set on an either-or option: the key of the line the customer may keep it in place of. */
  insteadOf?: string;
  category?: JobCategory;
  subcategories?: string[];
  assumptions?: string[];
  notIncluded?: string[];
  lineKey: string;
  description: string;
  hours: number;
  materials: Array<{ ref: string; quantity: number; customerSupplies?: boolean }>;
  /** What an earlier draft allowed for with no catalogue item, by name. */
  allowances?: Array<{ name: string; quantity: number; customerSupplies?: boolean }>;
  /** How many identical items the line covers, where it is counted. */
  quantity?: number | null;
  /** The line's minutes spent on a TV mount's extras. */
  extraMinutes?: number;
}

export interface PriorAttempt {
  versionNo: number;
  lines: PriorAttemptLine[];
  openQuestions: Array<{ question: string; impact: OpenQuestionImpact }>;
  /** What the handyman said when he asked for the redraft. Null on a first attempt's record. */
  clarification: string | null;
}

export interface SuggestedDay {
  date: string;
  slot?: string;
  routeReason: string;
  /** Whether the routing sidecar or the estimate measured the drive. */
  source?: 'vroom' | 'estimate';
  /** What the route measured: the driving the job adds to the day, and his jobs already on it. */
  addedDriveMinutes?: number;
  jobsThatDay?: number;
  /** While the day packer is on: the handyman whose route this day was read from. */
  handyman?: string;
}

export interface SlotSuggestion {
  tier: FlexTier;
  days: SuggestedDay[];
}

/**
 * The quote agent's tools. Every one is a read: the worker answers them from the services
 * (`apps/worker/src/quote-agent-lane.ts`), the eval binding from `recorded-tools/`.
 */
export interface QuoteAgentTools {
  rate_card(handyman: string): Promise<RateCardView>;
  materials_catalogue(category: string | null): Promise<CatalogueItem[]>;
  /** The price list's items whose name matches any of the words, best match first. */
  materials_search(terms: string[]): Promise<CatalogueItem[]>;
  similar_past_quotes(category: string | null): Promise<PastQuote[]>;
  prior_attempt(): Promise<PriorAttempt | null>;
  /** The days this handyman can do the job in a tier, for the draft's time on site. */
  suggest_slots(
    handyman: string,
    address: string | null,
    tier: FlexTier,
    minutes: number,
  ): Promise<SlotSuggestion>;
}

// ---------------------------------------------------------------- what it is asked and answers

/**
 * Opens the words an intake line carries when the customer asked for the price of two ways of the same
 * job. The line's detail is stored with the job's scope, so the ask reaches the quote agent without a
 * new column, and the draft is checked against it.
 */
export const PRICE_BOTH_MARK = 'Customer asked for both ways priced, keeps one: ';

export interface QuoteAgentInput {
  /** Copy directives consumed only after estimation; excluded from the model estimate prompt. */
  presentation?: PresentationDirectives;
  /** The scoped brief: the category and the fields the gate passed on. */
  brief: Record<string, unknown>;
  /** The lines the intake named, where it ran; the agent may refine them. */
  intakeLines?: Array<{
    lineKey?: string;
    title: string;
    detail?: string | null;
    category?: string | null;
    /** The sub-categories the intake filed the line to, where it ran. */
    subcategories?: string[];
    assumptions?: string[];
    notIncluded?: string[];
    /** How many identical items the customer asked for, where more than one. */
    quantity?: number | null;
  }>;
  /**
   * Lines of the prior attempt whose work the customer withdrew. The model is not shown them, since
   * it copies back a line it is shown; their keys stay taken.
   */
  withdrawnKeys?: readonly string[];
  /**
   * Lines of the prior attempt that the work described still lists under their own titles. Each is
   * answered as a line of its own: a model has folded one into another's, which loses what was kept
   * for it.
   */
  standingKeys?: readonly string[];
  /** What the photos and videos showed, in words. */
  mediaAnalysis?: string[];
  /**
   * What a handyman found on site: only what is added or changes is drafted, beside the work already
   * agreed, and agreed work that is not to be done is named. With `typed`, words the office typed or
   * pasted onto a quote it is making: they only add to the work listed.
   */
  foundWork?: {
    typed?: boolean;
    description: string;
    agreed: ReadonlyArray<{ lineKey: string; description: string; minutes: number }>;
    /** What he was asked about it and answered. Given, he is asked nothing more. */
    replies?: ReadonlyArray<{ question: string; answer: string }>;
  };
  /** The handyman the draft is priced for and his days are read from. */
  handyman: string;
  /** Where the job is, as the tools read it (a postcode or an address line). */
  address: string | null;
  /** The tiers to suggest days for; all but Priority by default. */
  tiers?: readonly FlexTier[];
  /** The knowledge base's approved entries, as a cached block of the instructions. A draft is never among them. */
  knowledge?: readonly ApprovedKnowledge[];
}

export interface DraftLine {
  category: JobCategory;
  /** The skills inside the category the work needs; empty is the whole category. */
  subcategories: string[];
  notIncluded: string[];
  /** The line's identity across the quote's versions. */
  lineKey: string;
  /** Set on an either-or option: the key of the line the customer may keep it in place of. */
  insteadOf?: string;
  description: string;
  hours: number;
  minutes: number;
  unit: 'hour';
  quantity: number;
  /** How many identical items the line covers, two or more; null for a line that is not counted. */
  unitCount: number | null;
  /** A TV mount's minutes spent on its extras, charged on top of its category's minimum. */
  extraMinutes?: number;
  /** On found work: the key of the agreed line this one redoes. */
  replaces?: string;
  /** The keys of the lines folded into this one, so what the intake noted against them is kept. */
  foldedKeys?: string[];
  /** A line of the prior attempt whose work nothing said since changes. */
  unchanged?: boolean;
  materials: Array<{ ref: string; quantity: number; customerSupplies?: boolean }>;
  /** Parts no catalogue item matches: an allowance each, at the price a web search found or else the model's estimate of the trade cost. */
  allowances: DraftAllowance[];
  /** A part the line needs that has neither a catalogue item nor an estimate. Null when every part is priced. */
  unresolved: string | null;
  confidence: number;
  assumptions: string[];
  /** What the work is, in three or four "Lead: clause" steps for the customer ("What we'll do"). */
  scopeSteps: string[];
}

export interface DraftAllowance {
  name: string;
  quantity: number;
  /** The cost of one before the mark-up: the model's estimate before VAT, or a found shop price with VAT included. 0 only when the customer supplies it. */
  unitCostPence: number;
  customerSupplies?: boolean;
}

/** The most one unit of an allowance may be estimated at: above it the part is for a person to source. */
export const MAX_ALLOWANCE_UNIT_PENCE = 200_000;

/** The most steps a line's "What we'll do" carries. */
const MAX_SCOPE_STEPS = 4;

export interface DraftOpenQuestion {
  question: string;
  impact: OpenQuestionImpact;
  /** The brief field the answer would settle, where one would. A high-impact one reopens the gate (WP4). */
  field: string | null;
}

export interface QuoteAgentDraft {
  presentation?: PresentationDirectives;
  lines: DraftLine[];
  /** On found work: the keys of the agreed lines that come off, those a drafted line redoes among them. */
  removedLines?: string[];
  openQuestions: DraftOpenQuestion[];
  /**
   * The price-first test's reading of each open question the model returned (the captain, HAO-846):
   * recorded as a decision event by the quote lane, never used to price, ask or send anything.
   */
  priceFirst?: Array<{
    question: string;
    impact: OpenQuestionImpact;
    twoAnswers: boolean;
    /**
     * The line as it would stand under the other answer, `insteadOf` the quote's line it replaces: priced
     * the way an either-or option is and written nowhere. Null when the model gave no measurable line: no answer could move the price (see `unchanging`), none was
     * given, it matched no line of the quote, or an item is off the price list.
     */
    other: DraftLine | null;
    /** The model said no answer could change the price (an explicit null on a question with one answer): recorded as no swing. */
    unchanging: boolean;
  }>;
  explanation: string;
  /** The quote page's headline, at most six words, and the work in one line. Empty when none came back. */
  headline: string;
  jobTopLine: string;
  /** Customer picks: the agent's verdict on the scope, and its reason for Ben. Null when it gave none. */
  scopeConfident: boolean | null;
  scopeNote: string;
  /** The job must be seen on site first: its price is checked by a person before it goes. */
  surveyNeeded: boolean;
  /**
   * Gas work was described, from either source: the model flagged it or a line of its answer named it and
   * was taken out, or the intake alone describes it (the answer may have left it off and set no flag).
   */
  gasWork?: boolean;
  /** On found work: the model's answer names asbestos, in a question nobody is asked or anywhere else. */
  asbestos?: boolean;
  flexDates: Partial<Record<FlexTier, SuggestedDay[]>>;
  /** Materials the model named that the catalogue does not hold: taken off their lines, now open questions. */
  removedItems: string[];
  rateCard: RateCardView;
  catalogue: CatalogueItem[];
}

export interface QuoteAgentToolCall {
  name: AgentTool;
  args: Record<string, unknown>;
}

export interface QuoteAgentRun {
  draft: QuoteAgentDraft | null;
  toolCalls: QuoteAgentToolCall[];
  record: ModelCallRecord | null;
  error?: string;
}

// ---------------------------------------------------------------- the one call

/**
 * The model's answer. No length bounds and no recursion (TECHNICAL-DECISIONS.md decision 7): the
 * lengths are trimmed after the parse, never refused.
 */
export const quoteAgentOutputSchema = z.object({
  lines: z.array(
    z.object({
      /** The prior attempt's key for the same piece of work, or null for a new line. */
      line_key: z.string().nullable(),
      description: z.string(),
      hours: z.number(),
      /** For a line of identical items: how many, and the minutes one takes. Optional so an older recorded answer still reads. */
      item_count: z.number().nullable().optional(),
      minutes_each: z.number().nullable().optional(),
      /** On a TV mount line: the minutes of its hours spent on extras. Optional so an older recorded answer still reads. */
      extra_minutes: z.number().nullable().optional(),
      materials: z.array(
        z.object({
          ref: z.string(),
          quantity: z.number(),
          /** The customer supplies this item: it stays on the line and is not charged. */
          customer_supplies: z.boolean().optional(),
        }),
      ),
      confidence: z.number(),
      assumptions: z.array(z.string()),
      /** One of the job categories; any other value falls back to the intake line's category, else other. */
      category: z.string().nullable(),
      /** One sub-category key of that category, or null when none fits. Optional so an older recorded answer still reads. */
      subcategory: z.string().nullable().optional(),
      not_included: z.array(z.string()),
      /** What the work is, step by step, for the customer. Optional so an older recorded answer still reads. */
      scope_steps: z.array(z.string()).optional(),
      /**
       * On a line kept from the prior attempt: nothing said since changes its work. Optional so an
       * older recorded answer still reads.
       */
      unchanged: z.boolean().optional(),
      /** On an either-or option, the description or key of the line it is the other way of doing. */
      instead_of: z.string().nullable().optional(),
      /** On found work: the ref of the agreed line this one redoes. */
      replaces: z.string().nullable().optional(),
    }),
  ),
  /** On found work: the refs of the agreed lines that will not be done at all. */
  removed_lines: z.array(z.string()).optional(),
  open_questions: z.array(
    z.object({
      question: z.string(),
      impact: z.enum(OPEN_QUESTION_IMPACTS),
      field: z.string().nullable(),
      /**
       * The answer only picks between two ways of doing the work, both of which could be done: the
       * quote prices both as an either-or pair instead. Optional so an older recorded answer still reads.
       */
      choice: z.boolean().optional(),
      /**
       * The price-first test: the line as it would be under the other answer to this question, in the
       * form of a line, naming the line of the quote it replaces. Priced only to measure the question
       * and never added to the quote. Null or absent when the answer cannot change the price.
       */
      other_answer: z
        .object({
          instead_of: z.string(),
          description: z.string(),
          hours: z.number(),
          materials: z.array(z.object({ ref: z.string(), quantity: z.number() })),
          category: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    }),
  ),
  /**
   * A material the work needs that no catalogue item matches. Never invent a reference for it. The
   * quantity and the estimated trade cost of one make it an allowance; optional so an older recorded
   * answer still reads.
   */
  no_catalogue_match: z.array(
    z.object({
      line: z.string(),
      material: z.string(),
      quantity: z.number().optional(),
      estimated_unit_cost_pence: z.number().optional(),
      customer_supplies: z.boolean().optional(),
    }),
  ),
  explanation: z.string(),
  headline: z.string().optional(),
  job_top_line: z.string().optional(),
  /**
   * Customer picks: whether the scope is clear enough to sell the price at once to the first
   * available handyman, and why, for Ben. Optional so an older recorded answer still reads.
   */
  scope_confident: z.boolean().optional(),
  scope_confidence_reason: z.string().optional(),
  /** Whether someone must see the job on site first. Optional so an older recorded answer still reads. */
  survey_needed: z.boolean().optional(),
  /** The work, or work left out of the lines, is gas work, which is never priced. */
  gas_work: z.boolean().optional(),
});
export type QuoteAgentOutput = z.infer<typeof quoteAgentOutputSchema>;

export const QUOTE_AGENT_SYSTEM = [
  'You are the quote agent for a handyman business. You draft the quote for one scoped job; the assigned handyman approves or edits it before the customer sees it.',
  'You never set a price. You are shown no money, and you write none: no figures in pounds, no discounts, no dates. Prices and dates are worked out after you, by the business’s own rules. The one figure you give is the estimated trade cost of a part the catalogue does not hold (no_catalogue_match).',
  'lines: one per kind of work the brief supports. Two different jobs are two lines even on one visit (fence panels and a fence post; patching a wall and repainting it). Write each description as a handyman writes a quote line: a verb, how many, and the thing, in at most eight words ("Replace two fence panels", "Replace kitchen mixer tap"). Name the work by what is fitted, as the catalogue names it ("Replace one concrete fence post"), not by what is wrong with the old one; a repaint of a repaired patch is "Repaint patched area to match". When a new part is fitted the verb is Replace, not Repair. When the customer supplies the item, the description says so ("Fit three customer-supplied shelves"). No sizes, brands or method in the description; they belong in assumptions.',
  'instead_of: when the customer asks for the price of the same work two ways, only one of which will be done (with or without something, one method or the other), write each way as a complete line of its own, and on the second give the first line’s description, word for word. The customer keeps one of the two. Do the same when the brief leaves open which of two ways the work is done, either could be done and they differ in time or materials (an electric or a mixer shower; a bath panel or tiles), or the customer asked which is cheaper or said who supplies a part depends on our price: price both ways as an either-or pair rather than assume one, so the customer picks on their quote. Supply either way is the pair: the first line fits the part the customer supplies (the part listed with customer_supplies true, no charge), the second, with instead_of naming it, supplies and fits it (the part priced from the catalogue or as an allowance). Work that would be done as well as another line is never an option: set null.',
  'Gas work (anything done to a gas appliance, a boiler, a gas pipe, valve or meter) is never a line and needs a Gas Safe registered engineer: leave it out, set gas_work true, and write the explanation, headline and job_top_line about the remaining work only.',
  'hours: time on site for that line, in quarter hours, as an experienced handyman would quote it, setting up and clearing away included; touching up a small repaired area is about an hour. Judge the time from this job’s own brief and photos; a past quote shows how work is described, never how long it takes.',
  'A TV mount is one line, though its brief names more than one kind of work: fitting its bracket and hiding or tidying its cables are part of that line’s time, materials and steps and never a line of their own; carry any assumption or exclusion of theirs onto it. The one exception: cable or bracket work the prior attempt holds as a line of its own stays a line of its own, under its line_key. On that line set extra_minutes to the minutes of its hours spent on cable work or on taking down an old mount or bracket, 0 when there is none; hanging the TV and fitting its bracket are not extra. On every other line it is null. A new socket, aerial or network cable is separate work.',
  'Identical items (chairs, flat-pack pieces, shelves, doors): when one line covers two or more, set item_count to how many and minutes_each to the minutes one of them takes, setting up included; hours is then item_count times minutes_each. Otherwise both are null.',
  'materials: only items from the catalogue given, by their exact ref, with a whole-number quantity (two panels is quantity 2). Size materials to the job: a small repair takes filler or an offcut from the van, not a new sheet or board, unless the brief says a large area is damaged. A repaint line includes the paint for it from the catalogue (the matching emulsion), and a repair line its filler. When the customer supplies a material, still list it and set customer_supplies true: it is shown on the quote and not charged. Never write a ref that is not in the catalogue.',
  'no_catalogue_match: every material the work needs that no catalogue item matches, and do not invent a ref for it. Give the line it belongs to (that line’s description, word for word), the material named as a trade counter would list it ("15mm isolating valve", "2.4m featheredge board"), a whole-number quantity, and estimated_unit_cost_pence: your best estimate of what one costs at a UK trade counter today, before VAT, in whole pence (a tube of sealant about 600, a mixer tap about 4500). It is an allowance the handyman confirms, so estimate sensibly rather than leave it out; never 0. Set customer_supplies true, with no cost, when the customer supplies it. Sundries the handyman carries on the van (screws, plugs, tape) are not materials.',
  'confidence: 0 to 1 for each line, how sure you are of its time and materials from what the brief and photos show.',
  'We supply: whenever a line, its assumptions or the work the customer described says we supply a material, or says supply and fit, that material is in materials or in no_catalogue_match with its estimated cost. Never say we supply a material you have not listed.',
  'open_questions: what the handyman must check before he can stand behind the quote and the brief does not say, each with its impact (high: it could change the lines or the time a lot; medium: a material or some time; low: wording) and the brief field it settles, or null. Ask about the hidden thing the work depends on: for plumbing, whether there is a working isolation valve; for repainting, which colour and finish the existing paint is (always ask this when a line repaints); for anything fixed to a wall, what the wall is made of when the brief does not say. Give each question other_answer: the line as it would be if the answer were the other way to what you allowed for, written as a line (instead_of naming the quote line it replaces, description, hours, materials from the catalogue); it is only measured and never added to the quote. null when no answer could change the price. Each question asks one thing in one short sentence, as a handyman would text it ("Is there an isolation valve under the sink?", "What colour and finish is the existing paint?"). Ask nothing the brief already answers, and at most three. A customer is asked nothing only a trade can judge (a board’s profile or thickness, what lies under a floor): write what you allow for as an assumption on its line instead. choice: true on a question whose answer only picks between two ways of doing the work that could both be done, which you then price both ways as an either-or pair (instead_of) for the customer to pick on their quote; false otherwise.',
  'When a prior attempt and the handyman’s clarification are given, redraft from them: keep a line’s line_key when it is the same piece of work, use null for new work, and drop a line the clarification rules out.',
  'unchanged: true on a line kept from the prior attempt when nothing said since changes that work: not its time, its count, its materials or who supplies them. A message about other work, or about nothing in the work, leaves it unchanged. Otherwise false. Judge this by what has been said since, never by your own estimate: a line nothing said since changes is unchanged, with the prior line’s hours, even where you would time it, file it or supply it differently, or list assumptions or materials the prior line does not.',
  'explanation: two or three plain-English sentences for the customer saying what the work is and what is assumed. No prices, no dates, no promises.',
  'scope_steps: for each line, three or four steps the customer will read under "What we\'ll do", in the order the work is done. Each step is a lead of at most three words, a colon, then a short clause of at most fifteen words saying what is done ("Protect floors: dust sheets down before any work starts", "Isolate water: turn off the supply at the valve under the sink", "Fit new tap: connect the mixer and its flexible hoses", "Test and tidy: check for leaks and clear away the old tap"). Plain British English. Only work the line covers: no extra work, no guarantees, no prices, no times or dates, nothing about the customer or the home\'s occupants.',
  'scope_confident: true only when what is to be done, how long it takes and what it needs are all clear from the brief and the photos, so any experienced handyman could turn up and do it at this price; false when the cause is unknown, the work could grow once something is opened up or inspected, or an open question could change the lines or the time. scope_confidence_reason: one short sentence saying why, for the office, not the customer.',
  'survey_needed: true only when someone must see the job on site before anyone could price it or do it safely (sizes the photos cannot give, structure, damp or a hidden fault whose extent is unknown); false for work a handyman can turn up to and do.',
  'headline: at most six words naming the outcome for this customer\'s job ("Kitchen tap swapped, no more drips"). job_top_line: the work of every line in one natural phrase of at most twelve words, without "and more" or "etc" ("Kitchen tap replaced and three shelves put up"). Neither has a price, a date, a discount or a claim about the business.',
  'Use what the photos and videos show to size the time and the materials and to word the assumptions, but a defect seen only in a photo is never a line of its own.',
  'Keep the line_key of the scoped intake line when refining that work, just as for prior attempts; where it is the same work as a prior attempt’s line, give the prior line’s key. Return its category and carry its supported assumptions and notIncluded into assumptions and not_included. New work has its own category.',
  `category: one of ${JSON.stringify(JOB_CATEGORIES)}, or null if unsure; the category sets the price. subcategory: the one key from that category's list below that names the skill the line needs, or null if none fits; it decides which handymen are offered the job. How to file:\n${FILING_GUIDE}`,
  'Reply with the JSON object only.',
].join('\n');

const clamp = (s: string, n: number): string => {
  const t = s.trim();
  return t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`;
};

const SEARCH_STOP_WORDS = new Set(
  'the and for with that this from have has not are was were will can you your our they them his her its out off one two three new old replace repair fit fix install supply customer need needs needed please job work category null true false title detail description'.split(
    ' ',
  ),
);

/** The words worth searching the price list for: letters and digits, three or more, each once, at most thirty. */
export function searchTermsOf(texts: readonly string[]): string[] {
  const terms = new Set<string>();
  for (const text of texts)
    for (const word of text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])
      if (!SEARCH_STOP_WORDS.has(word) && !/^\d+$/.test(word)) terms.add(word);
  return [...terms].slice(0, 30);
}

/** Two reads of the catalogue as one, each item once, the first read's order kept. */
function mergeCatalogue(first: readonly CatalogueItem[], more: readonly CatalogueItem[]): CatalogueItem[] {
  const seen = new Set(first.map((item) => item.ref));
  return [...first, ...more.filter((item) => !seen.has(item.ref) && seen.add(item.ref))];
}

/** Hours to the quarter, never below a quarter. */
const quarterHours = (hours: number): number => Math.max(0.25, Math.round(hours * 4) / 4);

const asCategory = (value: string | null | undefined): JobCategory | undefined =>
  JOB_CATEGORIES.includes(value as JobCategory) ? (value as JobCategory) : undefined;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/**
 * Whether a drafted line is still the work an earlier one named: it keeps every word of it. Words
 * added are the drafter describing the same work further ("Fit a customer-supplied shelf"); one
 * shared word is not enough, since neighbouring jobs share rooms and surfaces.
 */
const stillTheWork = (earlier: string, drafted: string): boolean => {
  const kept = new Set(wordsOf(drafted));
  return wordsOf(earlier).every((word) => kept.has(word));
};

/**
 * The words and keys of gas lines, from two independent sources: the answer's own gas lines, and gas work
 * the intake describes that the answer left off, whether or not it set the flag. A part listed for one of
 * them goes with it: it is neither priced nor searched for, and never put on another line.
 */
const gasLineNames = (
  lines: readonly { description: string; line_key?: string | null }[],
  intake: readonly { lineKey?: string | null; title: string }[] = [],
): Set<string> =>
  new Set(
    [
      ...lines
        .filter((line) => namesGasWork(line.description))
        .map((line) => [line.description, line.line_key ?? ''] as const),
      // A described gas job the model left off still has parts listed for it, under its key or its words.
      ...intake
        .map((line, index) => [line.title, line.lineKey ?? `intake-${index + 1}`] as const)
        .filter(([title]) => namesGasWork(title)),
    ]
      .flatMap((names) => names.map((name) => name.trim().toLowerCase()))
      .filter(Boolean),
  );
const intakeNamesGas = (intake: readonly { title: string }[]): boolean =>
  intake.some((line) => namesGasWork(line.title));
const gapIsGas = (gap: { line: string }, gone: ReadonlySet<string>): boolean =>
  gone.has(gap.line.trim().toLowerCase()) || namesGasWork(gap.line);

/** Lines of the prior attempt as a drafter is told them: each by its key and its words. */
const named = (prior: PriorAttempt | null, keys: readonly string[]): string =>
  (prior?.lines ?? [])
    .filter((line) => keys.includes(line.lineKey))
    .map((line) => `${line.lineKey} "${line.description}"`)
    .join('; ');

/** The ref an agreed line goes by in the prompt: its own key could be read as a drafted line's. */
const agreedRef = (index: number): string => `A${index + 1}`;

/** Words the office typed: a customer may have written them, so "I" is nobody in particular. */
function typedWorkPrompt(found: NonNullable<QuoteAgentInput['foundWork']>): string[] {
  return [
    `Work the office is adding to a quote it is making, typed by them or pasted from a customer's message:\n${found.description}`,
    `Work already listed on this quote (ref | work | hours):\n${
      found.agreed
        .map((line, index) => `${agreedRef(index)} | ${line.description} | ${line.minutes / 60}`)
        .join('\n') || '(nothing yet)'
    }`,
    'Gas work (anything done to a gas appliance, a boiler, a gas pipe, valve or meter, or a smell of gas) is never a line and needs a Gas Safe registered engineer: when the words include any, set gas_work true and ask nothing about it.',
    'Who supplies: set customer_supplies true only for a part the words say the customer already has or will supply.',
    'Draft one line for each separate piece of work in those words, however short they are. Never repeat work already listed, and change or remove none of it: replaces is null and removed_lines is empty.',
    'Every piece of work gets its line now, with what you allow for written as assumptions. open_questions here are for the office to check before sending: never hold a line back for an answer.',
  ];
}

/**
 * The jobs the customer described that an answer gives no line. The real drafter has answered a tap
 * and a TV mount with the tap's line alone while its headline still promised both (6 Dec 2026).
 *
 * A job is carried by a line that keeps its key or names its work (`lineCovers`); a TV's cable work
 * or bracket, by the line that mounts the TV, which is told to hold them. A job none carries is paired
 * with a line that carries no job at all: the drafter's own words for it. When more are uncarried
 * than such lines, which one each line stands for cannot be told, so every uncarried job is named.
 */
function droppedJobs(
  intake: NonNullable<QuoteAgentInput['intakeLines']>,
  lines: QuoteAgentOutput['lines'],
  standingKeys: readonly string[] = [],
): Array<{ lineKey: string; title: string }> {
  // A described gas job is never drafted, so its absence is no missing work.
  const jobs = intake
    .map((line, index) => ({
      lineKey: line.lineKey ?? `intake-${index + 1}`,
      title: line.title,
      category: line.category ?? '',
      // A title that names no work ("General repairs") is read with its detail, as `lostLines` reads it.
      work: jobWords(line.title).size ? line.title : `${line.title} ${line.detail ?? ''}`,
    }))
    .filter((job) => !namesGasWork(job.title));
  const keys = new Set(jobs.map((job) => job.lineKey));
  // On a re-price a quoted line kept as it was never names work she added: the kitchen tap's line does
  // not carry a tap in the utility room.
  const kept = new Set(standingKeys);
  const names = (line: QuoteAgentOutput['lines'][number], job: (typeof jobs)[number]) =>
    !(kept.has(line.line_key ?? '') && !kept.has(job.lineKey)) &&
    lineCovers({ title: line.description, detail: null }, job.work);
  const mount = lines.find((line) => mountsTv(line.description));
  const onTheMount = (job: (typeof jobs)[number]) =>
    !!mount &&
    tvExtraLines([
      { category: 'tv_mounting', description: mount.description },
      { category: job.category, description: job.title },
    ]).has(1);
  const uncarried = jobs.filter(
    (job) => !onTheMount(job) && !lines.some((line) => line.line_key === job.lineKey || names(line, job)),
  );
  const spare = lines.filter(
    (line) =>
      !line.instead_of?.trim() &&
      !(line.line_key && keys.has(line.line_key)) &&
      !jobs.some((job) => names(line, job)),
  );
  return uncarried.length > spare.length ? uncarried.map(({ lineKey, title }) => ({ lineKey, title })) : [];
}

function foundWorkPrompt(found: NonNullable<QuoteAgentInput['foundWork']>): string[] {
  if (found.typed) return typedWorkPrompt(found);
  return [
    `What the handyman found on site, as he showed, said and wrote it:\n${found.description}`,
    `Work already agreed and priced on this job (ref | work | hours):\n${found.agreed
      .map((line, index) => `${agreedRef(index)} | ${line.description} | ${line.minutes / 60}`)
      .join('\n')}`,
    'Gas work (anything done to a gas appliance, a boiler, a gas pipe, valve or meter, or a smell of gas) is never a line and needs a Gas Safe registered engineer: when what he shows or says includes any, set gas_work true and ask nothing about it.',
    'Who supplies: what is said and typed here is the handyman’s own, and he works for the business, so "I" is us and never the customer. A part he says he supplies, brings, buys, gets or has on his van is ours: list it in materials or no_catalogue_match with customer_supplies false, a hinge or a bracket from his van too, and never write that the customer supplies it. Set customer_supplies true only for a part he says the customer, or someone else who is not him, has or supplies.',
    'Draft lines only for what changes. New work is a new line. Agreed work that is to be done differently, more of it or less of it, is a line written whole as it should now be, with replaces set to its ref. Put in removed_lines the ref of agreed work that will not be done at all. Never repeat agreed work that stays as it is, and change or remove nothing he did not show, say or write.',
    ...(found.replies?.length
      ? [
          `He was asked and has answered:\n${found.replies.map((r) => `- ${r.question} ${r.answer}`).join('\n')}`,
          'Ask nothing more: leave open_questions empty.',
        ]
      : [
          'open_questions here are asked of him now, on site, before any price: ask only what you cannot price without, and mark it high only when the answer could change which lines there are or their time a lot.',
        ]),
  ];
}

function userPrompt(
  input: QuoteAgentInput,
  catalogue: CatalogueItem[],
  past: PastQuote[],
  prior: PriorAttempt | null,
): string {
  const parts: string[] = [
    `Brief:\n${JSON.stringify(input.brief)}`,
    ...(input.intakeLines?.length
      ? [
          `Work the customer described:\n${input.intakeLines
            .map((l, i) => JSON.stringify({ ...l, lineKey: l.lineKey ?? `intake-${i + 1}` }))
            .join('\n')}`,
        ]
      : []),
    ...(input.mediaAnalysis?.length ? [`What the photos show:\n${input.mediaAnalysis.join('\n')}`] : []),
    ...(input.foundWork ? foundWorkPrompt(input.foundWork) : []),
    `Catalogue (ref | name | unit):\n${catalogue.map((c) => `${c.ref} | ${c.name} | ${c.unit}`).join('\n') || '(empty)'}`,
    `Similar past quotes:\n${
      past
        .map(
          (q) =>
            `${q.category}: ${q.lines.map((l) => `${l.description}, ${l.materials.join(' + ') || 'no materials'}`).join('; ')}`,
        )
        .join('\n') || '(none)'
    }`,
  ];
  if (prior) {
    const standing = prior.lines.filter((l) => !input.withdrawnKeys?.includes(l.lineKey));
    parts.push(
      `Prior attempt (version ${prior.versionNo}):\n${standing.map((l) => JSON.stringify(l)).join('\n')}`,
    );
    // A price source note is for the desk: the model is shown no money, so a redraft never reads it back.
    const priorQuestions = prior.openQuestions.filter((q) => !isPriceSourceNote(q.question));
    if (priorQuestions.length)
      parts.push(`Its open questions:\n${priorQuestions.map((q) => `- ${q.question}`).join('\n')}`);
    if (prior.clarification) parts.push(`The handyman's clarification:\n${prior.clarification}`);
    // Said before the first answer: a reading can name one job's work in another's detail too, and
    // the rule that a TV mount is one line then draws a quoted cable job into the mount.
    if (input.standingKeys?.length)
      parts.push(
        `Quoted on their own: ${named(prior, input.standingKeys)}. Each is answered under its line_key, and its work is in no other line’s time or materials, whatever another line’s detail says of it.`,
      );
  }
  return parts.join('\n\n');
}

/**
 * One handyman does the whole mount, so the mount takes the skills of the work folded into it. Skills
 * that are not the mount's own trade, or none at all, leave the mount the whole category: the wider and
 * safer reading.
 */
function mountTakesSkills(mount: DraftLine, extra: readonly string[]): void {
  if (!mount.subcategories.length) return;
  const carried = subcategoriesFor(mount.category, extra);
  mount.subcategories =
    carried.length && carried.length === extra.length
      ? [...new Set([...mount.subcategories, ...carried])]
      : [];
}

/**
 * A TV mount's cable work and bracket put on its own line (`tvExtraLines`), under the mount's key.
 * A line of an either-or pair is never folded away: the customer keeps it or the other. A mount's
 * extras go on its either-or option too, so keeping that one keeps them. Extra work kept unchanged,
 * or `held` as a line of its own by the earlier draft, stays on its own line: folded in, it would
 * re-price a mount nothing changed.
 * `inherited` names the lines whose extra time came from the earlier draft.
 */
function foldTvExtras(lines: DraftLine[], inherited: Set<string>, held: Set<string>): DraftLine[] {
  const counted = lines.filter((line) => !line.insteadOf);
  const unpaired = (line: DraftLine) => !lines.some((option) => option.insteadOf === line.lineKey);
  const folds = [...tvExtraLines(counted)]
    .map(([from, into]) => ({ extra: counted[from]!, mount: counted[into]! }))
    .filter(({ extra }) => unpaired(extra) && !extra.unchanged && !held.has(extra.lineKey))
    .flatMap(({ extra, mount }) =>
      [mount, ...lines.filter((option) => option.insteadOf === mount.lineKey)].map((into) => ({
        extra,
        mount: into,
      })),
    );
  for (const { extra, mount } of folds) {
    mount.description = clamp(
      // "Hide cables" joins in lower case; "TV bracket" keeps its capitals.
      `${mount.description}; ${extra.description.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`,
      120,
    );
    mount.minutes += extra.minutes;
    if (
      chargedOnTopOfTvMount(extra.description) &&
      mount.category === 'tv_mounting' &&
      mountsTv(mount.description)
    ) {
      // A redraft that lists the extras as lines has restated them: adding the earlier figure
      // would charge them twice.
      if (inherited.delete(mount.lineKey)) delete mount.extraMinutes;
      mount.extraMinutes = (mount.extraMinutes ?? 0) + extra.minutes;
    }
    mountTakesSkills(mount, extra.subcategories);
    mount.foldedKeys = [...(mount.foldedKeys ?? []), extra.lineKey];
    delete mount.unchanged;
    mount.hours = mount.quantity = mount.minutes / 60;
    for (const material of extra.materials) {
      const same = mount.materials.find(
        (m) => m.ref === material.ref && !m.customerSupplies === !material.customerSupplies,
      );
      if (same) same.quantity += material.quantity;
      else mount.materials.push({ ...material });
    }
    mount.allowances.push(...extra.allowances.map((allowance) => ({ ...allowance })));
    mount.unresolved = clamp([mount.unresolved, extra.unresolved].filter(Boolean).join('; '), 300) || null;
    mount.confidence = Math.min(mount.confidence, extra.confidence);
    mount.assumptions = [...new Set([...mount.assumptions, ...extra.assumptions])];
    mount.notIncluded = [...new Set([...mount.notIncluded, ...extra.notIncluded])];
    mount.scopeSteps = [...new Set([...mount.scopeSteps, ...extra.scopeSteps])].slice(0, MAX_SCOPE_STEPS);
  }
  const folded = new Set(folds.map(({ extra }) => extra));
  return lines.filter((line) => !folded.has(line));
}

/**
 * Found work whose words say the handyman supplies, and nobody else: whatever the model marked or
 * wrote as the customer's is ours, and charged.
 */
function chargeHisParts(output: QuoteAgentOutput): QuoteAgentOutput {
  const ours = (texts: readonly string[]) => texts.filter((text) => !saysCustomerSupplies(text));
  return {
    ...output,
    lines: output.lines.map((line) => ({
      ...line,
      description: line.description.replace(/\bcustomer[- ]supplied\s+/gi, ''),
      materials: line.materials.map((material) => ({ ...material, customer_supplies: false })),
      assumptions: ours(line.assumptions),
      not_included: ours(line.not_included),
      ...(line.scope_steps ? { scope_steps: ours(line.scope_steps) } : {}),
    })),
    no_catalogue_match: output.no_catalogue_match.map((gap) => ({
      ...gap,
      line: gap.line.replace(/\bcustomer[- ]supplied\s+/gi, ''),
      customer_supplies: false,
    })),
  };
}

/** Words in a part's name that count or measure it and do not say what it is. */
const COUNTING = new Set([
  'm',
  'mm',
  'cm',
  'inch',
  'litre',
  'metre',
  'length',
  'roll',
  'pack',
  'pair',
  'box',
  'of',
  'x',
]);

/** What a part off the price list is, read from its name whatever the order of the words, and its sizes. */
function namedPart(name: string): { words: string; sizes: string } {
  const tokens = name.toLowerCase().match(/[a-z0-9]+(?:\.[0-9]+[a-z]*)?/g) ?? [];
  const plain = (list: string[]) => list.sort().join(' ');
  return {
    words: plain(
      tokens
        .filter((token) => !/\d/.test(token))
        .map((token) => token.replace(/(?<=[a-z]{3})(?<!s)s$/, ''))
        .filter((token) => !COUNTING.has(token)),
    ),
    sizes: plain(tokens.filter((token) => /\d/.test(token))),
  };
}

/**
 * The same time, count, price-list parts and other parts, each supplied by the same side. A redraft
 * words the same part off the price list afresh ("Cable trunking, white", "2m white cable trunking"),
 * so such a part is the same where its words are, and its sizes where both names give one. Anything
 * else may be a part she changed, and the drafter's word stands.
 */
function sameTimeAndParts(line: DraftLine, was: PriorAttemptLine): boolean {
  const parts = (list: ReadonlyArray<{ ref: string; quantity: number; customerSupplies?: boolean }>) =>
    list
      .map((part) => `${part.ref} ${part.quantity} ${!!part.customerSupplies}`)
      .sort()
      .join();
  const quoted = was.allowances ?? [];
  const unmatched = [...line.allowances];
  const stillHeld = quoted.every((part) => {
    const before = namedPart(part.name);
    const at = unmatched.findIndex((now) => {
      const after = namedPart(now.name);
      return (
        now.quantity === part.quantity &&
        !now.customerSupplies === !part.customerSupplies &&
        after.words === before.words &&
        (!after.sizes || !before.sizes || after.sizes === before.sizes)
      );
    });
    if (at < 0) return false;
    unmatched.splice(at, 1);
    return true;
  });
  return (
    !line.unresolved &&
    line.minutes === Math.round(was.hours * 60) &&
    line.unitCount === (was.quantity ?? null) &&
    (line.extraMinutes ?? 0) === (was.extraMinutes ?? 0) &&
    parts(line.materials) === parts(was.materials) &&
    stillHeld &&
    !unmatched.length
  );
}

/**
 * The model's answer made safe: every ref checked against the catalogue, every key against the prior
 * attempt. `leftAlone` names the quoted lines the reading of the thread listed under their own titles.
 */
export function settleDraft(
  answered: QuoteAgentOutput,
  catalogue: readonly CatalogueItem[],
  prior: PriorAttempt | null,
  intakeLines: QuoteAgentInput['intakeLines'] = [],
  agreed: NonNullable<QuoteAgentInput['foundWork']>['agreed'] = [],
  leftAlone: readonly string[] = [],
  withdrawn: readonly string[] = [],
): Pick<
  QuoteAgentDraft,
  | 'lines'
  | 'removedLines'
  | 'openQuestions'
  | 'priceFirst'
  | 'explanation'
  | 'headline'
  | 'jobTopLine'
  | 'removedItems'
  | 'scopeConfident'
  | 'scopeNote'
  | 'surveyNeeded'
  | 'gasWork'
> {
  // Gas work is never a line, whatever category or flag the model gave it: the desk's own gas check takes
  // such a line out and marks the draft, leaving the work beside it to be priced.
  const gasFree = answered.lines.filter((line) => !namesGasWork(line.description));
  // A described gas job the model left off is gas work out of the draft all the same, flagged or not.
  const gasDescribed = intakeNamesGas(intakeLines);
  const output: QuoteAgentOutput =
    gasFree.length === answered.lines.length && !gasDescribed
      ? answered
      : { ...answered, lines: gasFree, gas_work: true };
  // Parts the model listed for a line taken out as gas work go with it, never onto another line.
  const goneLines = gasLineNames(answered.lines, intakeLines);
  const standingPrior = prior?.lines.filter((l) => !withdrawn.includes(l.lineKey)) ?? [];
  const known = new Set(catalogue.map((c) => c.ref));
  const sourceLines = new Map<
    string,
    {
      words: string;
      category?: string | null;
      subcategories?: string[];
      detail?: string | null;
      assumptions?: string[];
      notIncluded?: string[];
    }
  >([
    ...intakeLines.map((l, i) => [l.lineKey ?? `intake-${i + 1}`, { ...l, words: l.title }] as const),
    ...standingPrior.map((l) => [l.lineKey, { ...l, words: l.description }] as const),
  ]);
  // A withdrawn line is no source of skills or words, but its key stays taken.
  const priorKeys = new Set([...sourceLines.keys(), ...(prior?.lines.map((l) => l.lineKey) ?? [])]);
  // The intake's count is read before an earlier draft's: it is of the work as it now stands.
  const counts = new Map<string, number | null | undefined>([
    ...(prior?.lines.map((l) => [l.lineKey, l.quantity] as const) ?? []),
    ...intakeLines.flatMap((l, i) =>
      l.quantity ? [[l.lineKey ?? `intake-${i + 1}`, l.quantity] as const] : [],
    ),
  ]);
  const used = new Set<string>();
  const agreedKeys = new Map(agreed.map((line, index) => [agreedRef(index), line.lineKey]));
  const agreedKey = (ref: string | null | undefined) => agreedKeys.get(ref?.trim().toUpperCase() ?? '');
  const redone = new Set<string>();
  const inheritedExtras = new Set<string>();
  const removedItems: string[] = [];
  const openQuestions: DraftOpenQuestion[] = output.open_questions.map((q) => ({
    question: clamp(q.question, 200),
    impact: q.impact,
    field: q.field ? clamp(q.field, 60) : null,
  }));
  const choices = new Set(openQuestions.filter((_, index) => output.open_questions[index]!.choice));
  let next = 1;
  const freshKey = () => {
    while (used.has(`line-${next}`) || priorKeys.has(`line-${next}`)) next++;
    return `line-${next}`;
  };
  const lines: DraftLine[] = output.lines.map((line) => {
    const keep = line.line_key && priorKeys.has(line.line_key) && !used.has(line.line_key);
    const lineKey = keep ? line.line_key! : freshKey();
    used.add(lineKey);
    const source = sourceLines.get(lineKey);
    const earlier = prior?.lines.find((l) => l.lineKey === lineKey);
    const revising = !!earlier;
    const description = clamp(line.description, 120);
    const materials: DraftLine['materials'] = [];
    const unpriced: string[] = [];
    for (const m of line.materials) {
      if (!known.has(m.ref)) {
        removedItems.push(m.ref);
        unpriced.push(m.ref);
        openQuestions.push({
          question: clamp(
            `No catalogue item matches "${m.ref}" for "${description}": which item should it be?`,
            200,
          ),
          impact: 'medium',
          field: null,
        });
        continue;
      }
      const quantity = Math.max(1, Math.round(m.quantity));
      const same = materials.find((x) => x.ref === m.ref);
      if (same) same.quantity += quantity;
      else
        materials.push({ ref: m.ref, quantity, ...(m.customer_supplies ? { customerSupplies: true } : {}) });
    }
    const count = Math.min(500, Math.round(line.item_count ?? counts.get(lineKey) ?? 1));
    const unitCount = count >= 2 ? count : null;
    const each = Math.round(line.minutes_each ?? 0);
    // Priced as one item's time times the count, never the model's own multiplication.
    const minutes =
      unitCount && each > 0 ? Math.max(15, each * unitCount) : Math.round(quarterHours(line.hours) * 60);
    const hours = minutes / 60;
    // A line key says nothing of the work once the model renumbers a redraft, so the category held
    // under it counts only while the line is still that work, or where the model names none.
    const held = asCategory(source?.category);
    const named = asCategory(line.category);
    const sameWork = !!source && stillTheWork(clamp(source.words, 120), description);
    const chosen = held && (sameWork || !named) ? held : (named ?? 'other');
    const assumptions = [
      ...new Set([...(!revising ? (source?.assumptions ?? []) : []), ...line.assumptions]),
    ];
    const category = lineCategory(chosen, description, [source?.detail ?? '', ...assumptions]);
    // An earlier line keeps its skills while it is still that work, whatever sibling the model offers
    // now; a line the model has changed to other work is filed afresh. Held skills never carry to
    // other work just because the model named no category.
    // Several trades' skills stay only while the line keeps the category it was filed under; one corrected
    // to another category keeps just the skills that belong to it.
    // Work the model renumbered finds its earlier line by its words: only one that is the single match both
    // ways, so two similar jobs never take each other's skills.
    // The earlier line is looked for by its words before the intake's, which only knows the skills the
    // intake filed it to: a moved-over line's own filing is the full one.
    const renumbered = standingPrior.filter(
      (l) => asCategory(l.category) === category && stillTheWork(clamp(l.description, 120), description),
    );
    const uniquePrior =
      renumbered?.length === 1 &&
      output.lines.filter((other) =>
        stillTheWork(clamp(renumbered[0]!.description, 120), clamp(other.description, 120)),
      ).length === 1
        ? renumbered[0]
        : undefined;
    // A standing filing with skills comes first, then the intake's for the same work; an empty filing
    // (every line from before filing existed) gives way to the intake rather than to a fresh guess.
    const intakeFiled = intakeLines.find((l, i) => (l.lineKey ?? `intake-${i + 1}`) === lineKey);
    const keptFrom = (filed: { category?: string | null; subcategories?: string[] } | undefined) =>
      !filed
        ? []
        : asCategory(filed.category) === category
          ? subcategoriesAcross(filed.subcategories)
          : subcategoriesFor(category, filed.subcategories);
    const keptSkills =
      [
        uniquePrior,
        sameWork ? source : undefined,
        intakeFiled && stillTheWork(clamp(intakeFiled.title, 120), description) ? intakeFiled : undefined,
      ]
        .map(keptFrom)
        .find((skills) => skills.length) ?? [];
    const subcategories = keptSkills.length ? keptSkills : subcategoriesFor(category, [line.subcategory]);
    // A redraft that says nothing of the extras keeps the ones its line had. The mount itself always
    // takes at least a quarter hour.
    const extraMinutes =
      category === 'tv_mounting' && mountsTv(description)
        ? Math.min(minutes - 15, Math.round(line.extra_minutes ?? earlier?.extraMinutes ?? 0))
        : 0;
    if (line.extra_minutes == null && extraMinutes > 0) inheritedExtras.add(lineKey);
    // One agreed line is redone by one drafted line; a second naming it is work beside the first.
    const target = agreedKey(line.replaces);
    const replaces = target && !redone.has(target) ? target : undefined;
    if (replaces) redone.add(replaces);
    return {
      lineKey,
      ...(replaces ? { replaces } : {}),
      ...(revising && line.unchanged ? { unchanged: true } : {}),
      description,
      hours,
      minutes,
      unit: 'hour',
      quantity: hours,
      unitCount,
      ...(extraMinutes > 0 ? { extraMinutes } : {}),
      materials,
      allowances: [],
      unresolved: unpriced.length ? clamp(`No price-list item for ${unpriced.join(', ')}`, 300) : null,
      confidence: Math.min(1, Math.max(0, line.confidence)),
      category,
      subcategories,
      assumptions,
      notIncluded: [...new Set([...(!revising ? (source?.notIncluded ?? []) : []), ...line.not_included])],
      scopeSteps: [
        ...new Set((line.scope_steps ?? []).map((step) => clamp(step, 120)).filter(Boolean)),
      ].slice(0, MAX_SCOPE_STEPS),
    };
  });
  // An either-or option names one line that is not itself an option and has no other yet. One that
  // does not stands as work of its own, and the handyman is asked which it is.
  output.lines.forEach((answer, index) => {
    const wanted = answer.instead_of?.trim().toLowerCase();
    if (!wanted) return;
    const option = lines[index]!;
    const named = lines.filter(
      (line, at) =>
        at !== index &&
        !output.lines[at]!.instead_of?.trim() &&
        (line.description.toLowerCase() === wanted || line.lineKey.toLowerCase() === wanted),
    );
    const counted = named.length === 1 ? named[0]! : null;
    if (counted && !lines.some((line) => line.insteadOf === counted.lineKey))
      option.insteadOf = counted.lineKey;
    else
      openQuestions.push({
        question: clamp(`Is "${option.description}" instead of other work here, or as well as it?`, 200),
        impact: 'medium',
        field: null,
      });
  });
  // A choice the quote prices both ways is the customer's to make on it, so nobody is asked it (the
  // captain, 6 Dec 2026, on a shower priced without knowing whether it was electric: "gave the
  // option of the choice on the quote"). With no pair standing, it is asked as any question is.
  if (lines.some((line) => line.insteadOf))
    for (const question of choices) openQuestions.splice(openQuestions.indexOf(question), 1);
  // The price-first test's other answer, as a line in the place of the one it names; an answer that names
  // no line of the quote, or cites an item the price list does not hold, is left unmeasured.
  const otherAnswerLine = (
    answer: (typeof output.open_questions)[number]['other_answer'],
    index: number,
  ): DraftLine | null => {
    const wanted = answer?.instead_of.trim().toLowerCase();
    if (!answer || !wanted) return null;
    const target = lines.find(
      (l, at) =>
        !output.lines[at]!.instead_of?.trim() &&
        (l.description.toLowerCase() === wanted || l.lineKey.toLowerCase() === wanted),
    );
    if (!target || answer.materials.some((m) => !known.has(m.ref))) return null;
    const minutes = Math.round(quarterHours(answer.hours) * 60);
    const category = JOB_CATEGORIES.includes(answer.category as JobCategory)
      ? (answer.category as JobCategory)
      : target.category;
    return {
      lineKey: `price-first-${index + 1}`,
      insteadOf: target.lineKey,
      description: clamp(answer.description, 120),
      category,
      subcategories: [],
      notIncluded: [],
      hours: minutes / 60,
      minutes,
      unit: 'hour',
      quantity: minutes / 60,
      unitCount: null,
      materials: answer.materials.map((m) => ({ ref: m.ref, quantity: Math.max(1, Math.round(m.quantity)) })),
      allowances: [],
      unresolved: null,
      confidence: 0.5,
      assumptions: [],
      scopeSteps: [],
    };
  };
  const lineOf = (words: string): DraftLine | undefined => {
    const wanted = words.trim().toLowerCase();
    return (
      lines.find((l) => l.description.toLowerCase() === wanted || l.lineKey.toLowerCase() === wanted) ??
      lines.find(
        (l) =>
          wanted &&
          (l.description.toLowerCase().includes(wanted) || wanted.includes(l.description.toLowerCase())),
      ) ??
      // A part is never dropped for want of a line to put it on: the work's first line carries it.
      lines[0]
    );
  };
  for (const gap of output.no_catalogue_match) {
    if (gapIsGas(gap, goneLines)) continue;
    const name = clamp(gap.material, 80);
    const line = lineOf(gap.line);
    if (!name || !line) continue;
    const quantity = Math.min(500, Math.max(1, Math.round(gap.quantity ?? 1)));
    const cost = Math.round(gap.estimated_unit_cost_pence ?? 0);
    if (gap.customer_supplies) {
      line.allowances.push({ name, quantity, unitCostPence: 0, customerSupplies: true });
      continue;
    }
    if (Number.isFinite(cost) && cost > 0 && cost <= MAX_ALLOWANCE_UNIT_PENCE) {
      // An allowance: charged at the mark-up, shown as an estimate, confirmed by the handyman.
      const same = line.allowances.find(
        (a) => a.name.toLowerCase() === name.toLowerCase() && !a.customerSupplies,
      );
      if (same) same.quantity = Math.min(500, same.quantity + quantity);
      else line.allowances.push({ name, quantity, unitCostPence: cost });
      openQuestions.push({
        question: clamp(
          `"${line.description}" allows for ${name} at an estimate: confirm the real part.`,
          200,
        ),
        impact: 'low',
        field: null,
      });
      continue;
    }
    // Neither a catalogue item nor an estimate: said on the line and asked, never priced at nothing in silence.
    line.unresolved = clamp([line.unresolved, `No price for ${name}`].filter(Boolean).join('; '), 300);
    openQuestions.push({
      question: clamp(
        `No catalogue item matches ${name} for "${line.description}": which item should it be?`,
        200,
      ),
      impact: 'medium',
      field: null,
    });
  }
  // The real drafter calls a line changed that it answers with the quoted time and parts, under a
  // title the reading kept: by the meaning it is told for `unchanged`, nothing changed it, and the
  // price typed for it holds.
  const quoted = new Map(prior?.lines.map((l) => [l.lineKey, l]));
  for (const line of lines) {
    const was = leftAlone.includes(line.lineKey) ? quoted.get(line.lineKey) : undefined;
    if (was && sameTimeAndParts(line, was)) line.unchanged = true;
  }
  // The prompt makes a TV mount one line, so the mount and cable work the intake listed on its own are
  // covered by it without a line of their own to fold: the mount takes the skills of all of that work,
  // whichever of their keys it took.
  for (const mount of lines.filter((line) => line.category === 'tv_mounting' && mountsTv(line.description)))
    for (const [index, intake] of intakeLines.entries()) {
      const key = intake.lineKey ?? `intake-${index + 1}`;
      if (used.has(key) && key !== mount.lineKey) continue;
      // The mount's own intake line adds nothing when it names no skill: that is no news of cable work.
      if (key === mount.lineKey && !intake.subcategories?.length) continue;
      const coveredCables = tvExtraLines([
        { category: 'tv_mounting', description: mount.description },
        { category: intake.category ?? '', description: intake.title },
      ]).has(1);
      if (coveredCables || intake.category === 'tv_mounting')
        mountTakesSkills(mount, intake.subcategories ?? []);
    }
  // Trade details are settled first: the question asked below quotes a line's words, which are not a
  // question about a trade detail.
  const draft = assumeTradeDetails({
    lines: foldTvExtras(lines, inheritedExtras, new Set(quoted.keys())),
    openQuestions,
  });
  for (const line of draft.lines) {
    const source = sourceLines.get(line.lineKey);
    const charged =
      line.materials.some((m) => !m.customerSupplies) || line.allowances.some((a) => !a.customerSupplies);
    if (
      charged ||
      line.unresolved ||
      !saysWeSupply([line.description, source?.detail ?? '', ...line.assumptions])
    )
      continue;
    line.unresolved = 'Says we supply materials, and none is priced';
    draft.openQuestions.push({
      question: clamp(`"${line.description}" says we supply materials: which, and what do they cost?`, 200),
      impact: 'medium',
      field: null,
    });
  }
  // The model's own words may promise the gas work whether it listed a line for it or only flagged it.
  const gasOut = gasFree.length !== answered.lines.length || !!answered.gas_work || gasDescribed;
  // What is priced, from the settled lines: either-or choices read as one piece of work with its other way.
  const primary = draft.lines.filter((line) => !line.insteadOf);
  const retained = primary
    .map((line) => {
      const other = draft.lines.find((option) => option.insteadOf === line.lineKey);
      return other ? `${line.description} or ${other.description}` : line.description;
    })
    .join('; ');
  const off = new Set([...redone, ...(output.removed_lines ?? []).flatMap((ref) => agreedKey(ref) ?? [])]);
  return {
    ...draft,
    ...(agreed.length ? { removedLines: [...off] } : {}),
    priceFirst: output.open_questions.map((q, index) => ({
      question: clamp(q.question, 200),
      impact: q.impact,
      twoAnswers: q.choice === true,
      other: otherAnswerLine(q.other_answer, index),
      unchanging: q.other_answer === null && q.choice !== true,
    })),
    // Words the model wrote with the gas work in mind are not the customer's to read once it is out.
    explanation: gasOut ? clamp(`The work: ${retained}.`, 600) : clamp(output.explanation, 600),
    headline: gasOut ? clamp(primary[0]?.description ?? '', 60) : clamp(output.headline ?? '', 60),
    jobTopLine: gasOut ? clamp(retained, 120) : clamp(output.job_top_line ?? '', 120),
    removedItems,
    scopeConfident: output.scope_confident ?? null,
    scopeNote: clamp(output.scope_confidence_reason ?? '', 300),
    surveyNeeded: output.survey_needed ?? false,
    ...(output.gas_work ? { gasWork: true } : {}),
  };
}

const GATE_FIELD_KEYS: ReadonlySet<string> = new Set(
  GATE_TAXONOMY.categories.flatMap((category) => category.fields.map((field) => field.key)),
);

/**
 * A question about a detail only a trade can judge (the taxonomy's `trade_details`) never goes back
 * to the customer: its lines state what the quote assumes, and the question stays for the handyman
 * below the reopen impact. A question that settles one of the gate's own fields is the gate's to
 * ask, in the taxonomy's words.
 */
function assumeTradeDetails(draft: Pick<QuoteAgentDraft, 'lines' | 'openQuestions'>) {
  const words = draft.lines.map((line) => ({
    title: line.description,
    detail: null,
    category: line.category ?? null,
  }));
  const lines = draft.lines.map((line) => ({ ...line, assumptions: [...line.assumptions] }));
  const openQuestions = draft.openQuestions.map((q) => {
    if (GATE_FIELD_KEYS.has(gateFieldSlug(q.field ?? '').split('__')[0]!)) return q;
    const details = tradeDetailsAsked(GATE_TAXONOMY, q.question);
    if (!details.length) return q;
    const owners = questionOwners(q, words);
    for (const [index, line] of lines.entries()) {
      if (owners.length && !owners.includes(index)) continue;
      for (const { assume } of details) if (!line.assumptions.includes(assume)) line.assumptions.push(assume);
    }
    return GATE_TAXONOMY.reopenImpacts.includes(q.impact) ? { ...q, impact: 'medium' as const } : q;
  });
  return { lines, openQuestions };
}

/**
 * Draft the quote: read the tools, make the one call, search the price of any branded part it allows
 * for, settle the answer. Never throws for the
 * model's sake: a failed call comes back as `error` with the tool calls it made, for the caller to
 * fall back on (the worker leaves the job for the engine's draft or Ben).
 */
export async function runQuoteAgent(
  input: QuoteAgentInput,
  tools: QuoteAgentTools,
  client: ModelClient,
): Promise<QuoteAgentRun> {
  const toolCalls: QuoteAgentToolCall[] = [];
  const category = typeof input.brief.category === 'string' ? input.brief.category : null;
  const call = async <T>(
    name: AgentTool,
    args: Record<string, unknown>,
    run: () => Promise<T>,
  ): Promise<T> => {
    toolCalls.push({ name, args });
    return run();
  };
  try {
    const rateCard = await call('rate_card', { handyman: input.handyman }, () =>
      tools.rate_card(input.handyman),
    );
    const byCategory = await call('materials_catalogue', { category }, () =>
      tools.materials_catalogue(category),
    );
    // The catalogue the model reads is searched by the words of the job, not the list's first rows.
    const terms = searchTermsOf([
      JSON.stringify(input.brief),
      ...(input.intakeLines ?? [])
        .filter((l) => !namesGasWork(l.title))
        .map((l) => `${l.title} ${l.detail ?? ''}`),
      input.foundWork?.description ?? '',
    ]);
    const searched = terms.length
      ? await call('materials_search', { terms }, () => tools.materials_search(terms))
      : [];
    let catalogue = mergeCatalogue(byCategory, searched);
    const past = await call('similar_past_quotes', { category }, () => tools.similar_past_quotes(category));
    const prior = await call('prior_attempt', {}, () => tools.prior_attempt());

    // Only what he said and typed: the video's reading goes on to what the picture shows.
    const hisWords =
      input.foundWork && !input.foundWork.typed
        ? [
            input.foundWork.description.split(/\bShown:/)[0]!,
            ...(input.foundWork.replies ?? []).map((reply) => reply.answer),
          ].join('\n')
        : '';
    const allOurs = onlyHandymanSupplies(hisWords);
    const generate = (correction?: string) => {
      const user = userPrompt(input, catalogue, past, prior);
      return client.structured<QuoteAgentOutput>({
        role: 'specialist',
        model: QUOTE_MODEL,
        effort: 'medium',
        // The approved entries follow the stable instructions, under the same cache breakpoint.
        system: input.knowledge?.length
          ? `${QUOTE_AGENT_SYSTEM}\n\n${knowledgeReference(input.knowledge)}`
          : QUOTE_AGENT_SYSTEM,
        user: correction ? `${user}\n\n${correction}` : user,
        schema: quoteAgentOutputSchema,
        // The cap holds the model's thinking as well as its answer: over the gateway, medium effort
        // gives Claude half of it to think in. An answer cut off at the cap is unreadable and drafts
        // nothing, and a re-price writes every job on the standing quote again.
        maxTokens: 8000,
      });
    };
    const ask = async (correction?: string) => {
      const answer = await generate(correction);
      return allOurs && answer.output ? { ...answer, output: chargeHisParts(answer.output) } : answer;
    };
    // Read from the whole answer: settling it lowers questions, cuts words short and drops either-or
    // options. A line break in JSON is \n, which would join the n to the word after it.
    const raisesAsbestos = (answer: QuoteAgentOutput) =>
      !!input.foundWork && namesAsbestos(JSON.stringify(answer).replace(/\\[nrt]/g, ' '));
    // Gas lines are taken out of the draft, so they neither answer a standing line nor cover a job.
    const eligible = (output: QuoteAgentOutput) =>
      output.lines.filter((line) => !namesGasWork(line.description));
    const unanswered = (output: QuoteAgentOutput) =>
      (input.standingKeys ?? []).filter((key) => !eligible(output).some((line) => line.line_key === key));
    // The handyman's clarification may rule work out, and the drafter is told to drop it then.
    const dropped = (output: QuoteAgentOutput) =>
      prior?.clarification ? [] : droppedJobs(input.intakeLines ?? [], eligible(output), input.standingKeys);
    let res = await ask();
    // The parts it could not match are searched by their own names, once; items it has not seen
    // are worth one more ask before a part is left as an allowance.
    const gaps = searchTermsOf(
      (res.output?.no_catalogue_match ?? [])
        .filter(
          (g) =>
            !g.customer_supplies &&
            !gapIsGas(g, gasLineNames(res.output?.lines ?? [], input.intakeLines ?? [])),
        )
        .map((g) => g.material),
    );
    // An answer that raises asbestos is never priced: a second one could leave it out.
    if (res.output && gaps.length && !raisesAsbestos(res.output)) {
      const found = await call('materials_search', { terms: gaps }, () => tools.materials_search(gaps));
      const wider = mergeCatalogue(catalogue, found);
      if (wider.length > catalogue.length) {
        catalogue = wider;
        const again = await ask();
        // A second answer that failed leaves the first standing: its allowances are still a priced draft.
        if (again.output?.lines.length) res = again;
      }
    }
    // A choice asked about but not priced both ways is asked for as the pair, so the customer picks
    // on the quote rather than being asked again or having one way assumed. It rides with any other
    // correction, so the draft costs at most one more request for it.
    const noPair =
      !!res.output && !input.foundWork && !res.output.lines.some((line) => line.instead_of?.trim());
    const unpriced = noPair
      ? res.output!.open_questions.filter((q) => q.choice).map((q) => q.question.trim())
      : [];
    // The customer asked for both ways, and the answer prices one: no step may drop the other.
    const bothAsked = noPair
      ? (input.intakeLines ?? [])
          .map((line) => line.detail?.split(PRICE_BOTH_MARK)[1]?.trim())
          .filter((ways): ways is string => !!ways)
      : [];
    const left = res.output ? unanswered(res.output) : [];
    const lost = res.output ? dropped(res.output).filter((job) => !left.includes(job.lineKey)) : [];
    if (left.length || lost.length || unpriced.length || bothAsked.length) {
      const again = await ask(
        [
          ...(left.length
            ? [
                `Your last answer gave no line under: ${named(prior, left)}. Each is quoted on its own: answer each under its line_key, take its work out of every other line, and judge all of these lines by what has been said since.`,
              ]
            : []),
          ...(lost.length
            ? [
                `Your last answer left out work the customer described: ${lost.map((job) => `${job.lineKey} "${job.title}"`).join('; ')}. Draft every piece of work the customer described, each of these under its line_key with its own time, materials and steps; the explanation, headline and job_top_line describe only the work on the lines.`,
              ]
            : []),
          ...(bothAsked.length
            ? [
                `The customer asked for the price of both ways: ${bothAsked.join('; ')}. Your last answer prices one. Write each way as a complete line of its own, and on the second give the first line’s description, word for word, in instead_of, so the customer picks one on their quote.`,
              ]
            : []),
          ...(unpriced.length
            ? [
                `Your last answer asks "${unpriced.join('" and "')}", which only picks between two ways of doing the work. Ask nothing about it: write both ways as complete lines of their own, and on the second give the first line’s description, word for word, in instead_of, so the customer picks one on their quote.`,
              ]
            : []),
        ].join('\n'),
      );
      // Asked only for the pair, an answer that failed, still prices one way or loses a job leaves
      // the first standing: its question is asked as any other.
      if (left.length || lost.length) res = again;
      else if (
        again.output?.lines.some((line) => line.instead_of?.trim()) &&
        !unanswered(again.output).length &&
        !dropped(again.output).length
      )
        res = again;
      // Stored without it, the job would be charged inside another line or not at all.
      if (res.output && unanswered(res.output).length)
        return {
          draft: null,
          toolCalls,
          record: res.record,
          error: 'the answer left a job on the standing quote without its own line',
        };
      // Stored without it, the customer would be quoted for less than the work the quote describes.
      if (res.output && dropped(res.output).length)
        return {
          draft: null,
          toolCalls,
          record: res.record,
          error: 'the answer left out a job the customer described',
        };
    }
    if (!res.output)
      return {
        draft: null,
        toolCalls,
        record: res.record,
        error: res.error ?? (res.refused ? 'the model declined' : 'no draft came back'),
      };
    const asbestos = raisesAsbestos(res.output);
    // Found work may draft no line: it only takes agreed work off, or nothing can be priced until
    // he answers. Once he has, there is no second asking.
    // Gas lines are taken out when the draft is settled, so an answer of only gas work has none left.
    const goneLines = gasLineNames(res.output.lines, input.intakeLines ?? []);
    const gasLines = res.output.lines.filter((line) => namesGasWork(line.description)).length;
    const gasWork = !!res.output.gas_work || gasLines > 0 || intakeNamesGas(input.intakeLines ?? []);
    const mayDraftNothing =
      input.foundWork &&
      (gasWork ||
        asbestos ||
        res.output.removed_lines?.length ||
        (!input.foundWork.replies && res.output.open_questions.some((q) => q.impact === 'high')));
    if (res.output.lines.length === gasLines && !mayDraftNothing)
      return {
        draft: null,
        toolCalls,
        record: res.record,
        error: gasWork ? 'the draft is gas work only, which is not priced' : 'the draft has no lines',
      };
    // A branded part the model allows for is priced from the web, not from its guess: the found price
    // replaces the estimate in the answer itself, so no later step can cost the part at another figure.
    const found = new Map<string, FoundPrice>();
    const priced = new Set<string>();
    if (!input.foundWork)
      for (const gap of res.output.no_catalogue_match) {
        const name = clamp(gap.material, 80);
        if (!name || gap.customer_supplies || priced.size >= PRICE_SEARCHES_PER_DRAFT) continue;
        if (gapIsGas(gap, goneLines)) continue;
        if (priced.has(name.toLowerCase()) || !priceQueryFor(name)) continue;
        priced.add(name.toLowerCase());
        const price = await findProductPrice(client, name, MAX_ALLOWANCE_UNIT_PENCE);
        if (price) found.set(name, price);
      }
    for (const gap of res.output.no_catalogue_match) {
      const price = [...found].find(([name]) => name.toLowerCase() === clamp(gap.material, 80).toLowerCase());
      if (price && !gap.customer_supplies) gap.estimated_unit_cost_pence = price[1].pence;
    }
    const settled = settleDraft(
      res.output,
      catalogue,
      prior,
      input.intakeLines,
      input.foundWork?.agreed,
      input.standingKeys,
      input.withdrawnKeys,
    );
    // Ben reads where each figure came from; the customer's page never carries a line of it.
    for (const [name, price] of found)
      if (
        settled.lines.some((line) =>
          line.allowances.some((a) => a.name.toLowerCase() === name.toLowerCase() && !a.customerSupplies),
        )
      )
        settled.openQuestions.push({ question: priceSourceNote(name, price), impact: 'low', field: null });
    // The days come after the time is known: each tier's days for the whole job's time on site.
    // They have to fit whichever either-or option the customer keeps.
    const minutes = settled.lines.reduce((sum, line) => {
      if (line.insteadOf) return sum;
      const option = settled.lines.find((other) => other.insteadOf === line.lineKey);
      return sum + Math.max(line.minutes, option?.minutes ?? 0);
    }, 0);
    const flexDates: QuoteAgentDraft['flexDates'] = {};
    // Priority's days are the diary's at the moment the customer looks, not the route's: none asked for.
    for (const tier of input.tiers ?? FLEX_TIERS.filter((t) => t !== 'priority')) {
      const slots = await call(
        'suggest_slots',
        { handyman: input.handyman, address: input.address, tier, minutes },
        () => tools.suggest_slots(input.handyman, input.address, tier, minutes),
      );
      flexDates[tier] = slots.days.map((d) => ({ ...d }));
    }
    return {
      draft: presentQuoteDraft(
        { ...settled, ...(asbestos ? { asbestos } : {}), flexDates, rateCard, catalogue },
        input.presentation,
      ),
      toolCalls,
      record: res.record,
    };
  } catch (error) {
    return {
      draft: null,
      toolCalls,
      record: null,
      error: `a quote tool failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * The draft at Handy's price card and the business's price factors, as the price writer will price
 * it: the same arithmetic (`priceWithFactors` in @handy-os/domain), the launch set unless other rules
 * are given. For the eval trial and the handyman's preview; nothing here stores a price.
 */
export function previewQuotePrice(
  draft: QuoteAgentDraft,
  factors: {
    config: PriceFactorsConfig;
    inputs: PriceFactorInputs;
    /** Each category's market minimum, for the category floor; the eval binding reads the price writer's. */
    categoryMinimumPence?: (category: JobCategory) => number | null;
  } = { config: DEFAULT_PRICE_FACTORS, inputs: NO_FACTOR_INPUTS },
) {
  const cost = new Map(draft.catalogue.map((c) => [c.ref, c.unitCostPence]));
  const rc = draft.rateCard;
  const card: PriceCard = {
    version: rc.version ?? 1,
    hourlyPence: rc.hourlyPence,
    minimumChargePence: rc.minimumChargePence,
    materialsMarkupBps: rc.materialsMarkupBps,
    categoryHourlyPence: rc.categoryHourlyPence ?? {},
    categoryMinimumPence: rc.categoryMinimumPence ?? {},
    areas: { enabled: false, rules: [] },
  };
  // An either-or option is no part of the total until the customer keeps it.
  const counted = draft.lines.filter((line) => !line.insteadOf);
  return priceWithFactors(
    counted.map((line) => ({
      key: line.lineKey,
      category: line.category,
      minutes: line.minutes,
      ...(line.extraMinutes ? { extraMinutes: line.extraMinutes } : {}),
      materials: [
        ...line.materials.map((m) => ({
          ref: m.ref,
          quantity: m.quantity,
          unitCostPence: cost.get(m.ref) ?? 0,
          ...(m.customerSupplies ? { customerSupplies: true } : {}),
        })),
        ...line.allowances.map((a) => ({
          ref: `allowance:${a.name}`,
          quantity: a.quantity,
          unitCostPence: a.unitCostPence,
          ...(a.customerSupplies ? { customerSupplies: true } : {}),
        })),
      ],
      categoryMinimumPence:
        card.categoryMinimumPence[line.category] ?? factors.categoryMinimumPence?.(line.category) ?? null,
    })),
    card,
    factors.config,
    factors.inputs,
  );
}

/**
 * Whether the draft's open questions reopen the gate (WP4): any at an impact the taxonomy names
 * (`reopen_impacts`). Which fields they put back is the gate's to say (`reopenGate` in @handy-os/domain).
 */
export function reopensGate(draft: Pick<QuoteAgentDraft, 'openQuestions'>): boolean {
  return draft.openQuestions.some((q) => GATE_TAXONOMY.reopenImpacts.includes(q.impact));
}

/**
 * A draft whose questions may not reopen the gate again: the case has had the quoter's reopen it
 * gets (`QUOTER_REOPENS_PER_CASE` in @handy-os/desk). Each question that would have reopened it is
 * written as what the quote assumes and the handyman confirms on arrival, on the line it is about
 * and only there (`questionOwners` in @handy-os/domain); one about no line in particular is of the
 * whole job, and is written on every line. It stays on the draft for him at medium impact, so the
 * draft goes to the offer instead of back to the customer.
 */
export function assumeReopeningQuestions<
  D extends {
    lines: ReadonlyArray<{
      assumptions: string[];
      description?: string;
      detail?: string | null;
      category?: string | null;
    }>;
    openQuestions: DraftOpenQuestion[];
  },
>(draft: D, include: (question: DraftOpenQuestion) => boolean = () => true): D {
  const reopening = draft.openQuestions.filter(
    (q) => GATE_TAXONOMY.reopenImpacts.includes(q.impact) && include(q),
  );
  if (!reopening.length) return draft;
  const words = draft.lines.map((line) => ({
    title: line.description ?? '',
    detail: line.detail ?? null,
    category: line.category ?? null,
  }));
  const assumed = reopening.map((q) => ({
    note: `Still to confirm: ${q.question.trim()} The handyman checks this on arrival.`,
    owners: questionOwners(q, words),
  }));
  return {
    ...draft,
    lines: draft.lines.map((line, index) => ({
      ...line,
      assumptions: [
        ...line.assumptions,
        ...assumed.filter((a) => !a.owners.length || a.owners.includes(index)).map((a) => a.note),
      ],
    })),
    openQuestions: draft.openQuestions.map((q) =>
      reopening.includes(q) ? { ...q, impact: 'medium' as const } : q,
    ),
  };
}

/**
 * A draft whose questions are about a detail the quote assumes rather than asks (the taxonomy's
 * `assume`, `assumedFields` in @handy-os/domain): such a question never goes back to the customer.
 * It stays on the draft for the handyman at medium impact, and the taxonomy's own statement
 * is attached to its owning line on a job list, only when that line is unambiguous. Deduplication
 * is per owning line: two window jobs each need their own assumption. For a single job, category
 * matching retains the fallback to all lines when none matches.
 */
export function settleAssumedQuestions<
  D extends {
    lines: ReadonlyArray<{ assumptions: string[]; category?: string | null; description?: string }>;
    openQuestions: DraftOpenQuestion[];
  },
>(draft: D, assumed: ReadonlyArray<GateFieldRule & { jobCategory?: string | null }>): D {
  const stated = assumed.filter((field) => !!field.assume);
  if (!stated.length) return draft;
  const lines = draft.lines.map((line) => ({ ...line, assumptions: [...line.assumptions] }));
  for (const field of stated) {
    if (field.questionJobs) {
      const owner = field.questionJobs.find((job) => field.key.endsWith(jobFieldKey('', job)));
      const own = owner
        ? lines.filter((line) => lineCovers({ title: line.description ?? '', detail: null }, owner))
        : [];
      if (own.length === 1 && !own[0]!.assumptions.includes(field.assume!))
        own[0]!.assumptions.push(field.assume!);
    } else {
      const own = lines.filter((line) => !!field.jobCategory && line.category === field.jobCategory);
      for (const line of own.length ? own : lines)
        if (!line.assumptions.includes(field.assume!)) line.assumptions.push(field.assume!);
    }
  }
  return {
    ...draft,
    lines,
    openQuestions: draft.openQuestions.map((q) =>
      GATE_TAXONOMY.reopenImpacts.includes(q.impact) && questionAbout(q, stated)
        ? { ...q, impact: 'medium' as const }
        : q,
    ),
  };
}

/** Copy selection runs after estimation. No directive can change work, assumptions, questions or money. */
export function presentQuoteDraft(draft: QuoteAgentDraft, input?: PresentationDirectives): QuoteAgentDraft {
  if (!input) return draft;
  const directives = PresentationDirectives.parse(input);
  const headline = {
    standard: draft.headline,
    scope_certainty: 'Your work, clearly set out',
    timing: 'Your work and timing options',
    inclusions: "What's included in your quote",
  }[directives.leadWith];
  return { ...draft, headline, presentation: directives };
}
