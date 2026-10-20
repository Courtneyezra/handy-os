/**
 * The quote agent (WP5, PRD requirements 13 and 14): one structured-generation step that drafts a
 * scoped job's quote for the handyman to approve. Its tools are read first, in the closed vocabulary
 * (`AGENT_TOOLS`): `rate_card`, `materials_catalogue`, `similar_past_quotes`, `prior_attempt` and
 * `suggest_slots` (after the call, for the draft's time on site). One call on `QUOTE_MODEL` returns the lines with their time, materials and
 * per-line confidence, the open questions with their impact, and a plain-English explanation.
 *
 * What the model never decides, because code does:
 *
 * - **A price.** The model is shown no money: catalogue items by name and unit, past quotes by their
 *   time and materials. The price is the rate card's arithmetic, written by the one price writer in
 *   `@handy-os/quoting`; `previewQuotePrice` here is the same arithmetic for the eval trial.
 * - **A catalogue item.** A material that is not in the catalogue the tool returned is taken off the
 *   line and becomes an open question; the model can also say no item matches. So the draft never
 *   carries an invented item (the quote suite's hard gate, EVALS.md section 5).
 * - **A date.** The Flex date options are `suggest_slots`'s days for each tier, copied as they came.
 *
 * A second attempt after the handyman's clarification reads `prior_attempt` and keeps a line's key
 * when it is the same piece of work, so the version it becomes carries a diff against the first.
 *
 * Proved by `quote-agent.test.ts`, the quote suite bound in `tools/evals/agents.ts`, and the journeys
 * `draft-quote-flex-dates-reach-handyman` and `handyman-clarifies-and-redraft` (packages/evals/v1).
 */
import {
  FLEX_TIERS,
  GATE_TAXONOMY,
  JOB_CATEGORIES,
  type JobCategory,
  OPEN_QUESTION_IMPACTS,
  type AgentTool,
  type FlexTier,
  type OpenQuestionImpact,
} from '@handy-os/contracts';
import { priceAtRateCard, type RateCard } from '@handy-os/domain';
import { z } from 'zod';
import { QUOTE_MODEL, type ModelClient } from '../models/clients';
import type { ModelCallRecord } from '@handy-os/desk';

// ---------------------------------------------------------------- what the tools answer

export interface RateCardView extends RateCard {
  /** Where the rates came from: the handyman's own card, or the business default. */
  ref: string;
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
  category?: JobCategory;
  assumptions?: string[];
  notIncluded?: string[];
  lineKey: string;
  description: string;
  hours: number;
  materials: Array<{ ref: string; quantity: number }>;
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

export interface QuoteAgentInput {
  /** The scoped brief: the category and the fields the gate passed on. */
  brief: Record<string, unknown>;
  /** The lines the intake named, where it ran; the agent may refine them. */
  intakeLines?: Array<{
    lineKey?: string;
    title: string;
    detail?: string | null;
    category?: string | null;
    assumptions?: string[];
    notIncluded?: string[];
  }>;
  /** What the photos and videos showed, in words. */
  mediaAnalysis?: string[];
  /** The handyman the draft is priced for and his days are read from. */
  handyman: string;
  /** Where the job is, as the tools read it (a postcode or an address line). */
  address: string | null;
  /** The tiers to offer; all three by default. */
  tiers?: readonly FlexTier[];
}

export interface DraftLine {
  category: JobCategory;
  notIncluded: string[];
  /** The line's identity across the quote's versions. */
  lineKey: string;
  description: string;
  hours: number;
  minutes: number;
  unit: 'hour';
  quantity: number;
  materials: Array<{ ref: string; quantity: number }>;
  confidence: number;
  assumptions: string[];
}

export interface DraftOpenQuestion {
  question: string;
  impact: OpenQuestionImpact;
  /** The brief field the answer would settle, where one would. A high-impact one reopens the gate (WP4). */
  field: string | null;
}

export interface QuoteAgentDraft {
  lines: DraftLine[];
  openQuestions: DraftOpenQuestion[];
  explanation: string;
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
      materials: z.array(z.object({ ref: z.string(), quantity: z.number() })),
      confidence: z.number(),
      assumptions: z.array(z.string()),
      /** One of the job categories; any other value falls back to the intake line's category, else other. */
      category: z.string().nullable(),
      not_included: z.array(z.string()),
    }),
  ),
  open_questions: z.array(
    z.object({
      question: z.string(),
      impact: z.enum(OPEN_QUESTION_IMPACTS),
      field: z.string().nullable(),
    }),
  ),
  /** A material the work needs that no catalogue item matches. Never invent a reference for it. */
  no_catalogue_match: z.array(z.object({ line: z.string(), material: z.string() })),
  explanation: z.string(),
});
export type QuoteAgentOutput = z.infer<typeof quoteAgentOutputSchema>;

export const QUOTE_AGENT_SYSTEM = [
  'You are the quote agent for a handyman business. You draft the quote for one scoped job; the assigned handyman approves or edits it before the customer sees it.',
  'You never set a price. You are shown no money, and you write none: no figures in pounds, no discounts, no dates. Prices and dates are worked out after you, by the business’s own rules.',
  'lines: one per kind of work the brief supports. Two different jobs are two lines even on one visit (fence panels and a fence post; patching a wall and repainting it). Write each description as a handyman writes a quote line: a verb, how many, and the thing, in at most eight words ("Replace two fence panels", "Replace kitchen mixer tap"). Name the work by what is fitted, as the catalogue names it ("Replace one concrete fence post"), not by what is wrong with the old one; a repaint of a repaired patch is "Repaint patched area to match". When a new part is fitted the verb is Replace, not Repair. When the customer supplies the item, the description says so ("Fit three customer-supplied shelves"). No sizes, brands or method in the description; they belong in assumptions.',
  'hours: time on site for that line, in quarter hours, as an experienced handyman would quote it, setting up and clearing away included; touching up a small repaired area is about an hour. When a similar past quote has a line for the same work, use its description and its time unless the brief says the job is bigger or smaller.',
  'materials: only items from the catalogue given, by their exact ref, with a whole-number quantity (two panels is quantity 2). Size materials to the job: a small repair takes filler or an offcut from the van, not a new sheet or board, unless the brief says a large area is damaged. A repaint line includes the paint for it from the catalogue (the matching emulsion), and a repair line its filler. Leave a material off when the customer supplies it. If the work needs a material and no catalogue item matches it, put it in no_catalogue_match and do not invent a ref. Never write a ref that is not in the catalogue.',
  'confidence: 0 to 1 for each line, how sure you are of its time and materials from what the brief and photos show.',
  'open_questions: what the handyman must check before he can stand behind the quote and the brief does not say, each with its impact (high: it could change the lines or the time a lot; medium: a material or some time; low: wording) and the brief field it settles, or null. Ask about the hidden thing the work depends on: for plumbing, whether there is a working isolation valve; for repainting, which colour and finish the existing paint is (always ask this when a line repaints); for anything fixed to a wall, what the wall is made of when the brief does not say. Each question asks one thing in one short sentence, as a handyman would text it ("Is there an isolation valve under the sink?", "What colour and finish is the existing paint?"). Ask nothing the brief already answers, and at most three.',
  'When a prior attempt and the handyman’s clarification are given, redraft from them: keep a line’s line_key when it is the same piece of work, use null for new work, and drop a line the clarification rules out.',
  'explanation: two or three plain-English sentences for the customer saying what the work is and what is assumed. No prices, no dates, no promises.',
  'Keep the line_key of the scoped intake line when refining that work, just as for prior attempts. Return its category and carry its supported assumptions and notIncluded into assumptions and not_included. New work has its own category.',
  `category: one of ${JSON.stringify(JOB_CATEGORIES)}, or null if unsure.`,
  'Reply with the JSON object only.',
].join('\n');

const clamp = (s: string, n: number): string => {
  const t = s.trim();
  return t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`;
};

/** Hours to the quarter, never below a quarter. */
const quarterHours = (hours: number): number => Math.max(0.25, Math.round(hours * 4) / 4);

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
    `Catalogue (ref | name | unit):\n${catalogue.map((c) => `${c.ref} | ${c.name} | ${c.unit}`).join('\n') || '(empty)'}`,
    `Similar past quotes:\n${
      past
        .map(
          (q) =>
            `${q.category}: ${q.lines.map((l) => `${l.description}, ${l.hours}h, ${l.materials.join(' + ') || 'no materials'}`).join('; ')}`,
        )
        .join('\n') || '(none)'
    }`,
  ];
  if (prior) {
    parts.push(
      `Prior attempt (version ${prior.versionNo}):\n${prior.lines.map((l) => JSON.stringify(l)).join('\n')}`,
    );
    if (prior.openQuestions.length)
      parts.push(`Its open questions:\n${prior.openQuestions.map((q) => `- ${q.question}`).join('\n')}`);
    if (prior.clarification) parts.push(`The handyman's clarification:\n${prior.clarification}`);
  }
  return parts.join('\n\n');
}

/** The model's answer made safe: every ref checked against the catalogue, every key against the prior attempt. */
export function settleDraft(
  output: QuoteAgentOutput,
  catalogue: readonly CatalogueItem[],
  prior: PriorAttempt | null,
  intakeLines: QuoteAgentInput['intakeLines'] = [],
): Pick<QuoteAgentDraft, 'lines' | 'openQuestions' | 'explanation' | 'removedItems'> {
  const known = new Set(catalogue.map((c) => c.ref));
  const sourceLines = new Map<
    string,
    { category?: string | null; assumptions?: string[]; notIncluded?: string[] }
  >([
    ...intakeLines.map((l, i) => [l.lineKey ?? `intake-${i + 1}`, l] as const),
    ...(prior?.lines.map((l) => [l.lineKey, l] as const) ?? []),
  ]);
  const priorKeys = new Set(sourceLines.keys());
  const used = new Set<string>();
  const removedItems: string[] = [];
  const openQuestions: DraftOpenQuestion[] = output.open_questions.map((q) => ({
    question: clamp(q.question, 200),
    impact: q.impact,
    field: q.field ? clamp(q.field, 60) : null,
  }));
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
    const revising = prior?.lines.some((l) => l.lineKey === lineKey);
    const description = clamp(line.description, 120);
    const materials: DraftLine['materials'] = [];
    for (const m of line.materials) {
      if (!known.has(m.ref)) {
        removedItems.push(m.ref);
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
      else materials.push({ ref: m.ref, quantity });
    }
    const hours = quarterHours(line.hours);
    return {
      lineKey,
      description,
      hours,
      minutes: Math.round(hours * 60),
      unit: 'hour',
      quantity: hours,
      materials,
      confidence: Math.min(1, Math.max(0, line.confidence)),
      category: JOB_CATEGORIES.includes(source?.category as JobCategory)
        ? (source!.category as JobCategory)
        : JOB_CATEGORIES.includes(line.category as JobCategory)
          ? (line.category as JobCategory)
          : 'other',
      assumptions: [...new Set([...(!revising ? (source?.assumptions ?? []) : []), ...line.assumptions])],
      notIncluded: [...new Set([...(!revising ? (source?.notIncluded ?? []) : []), ...line.not_included])],
    };
  });
  for (const gap of output.no_catalogue_match) {
    openQuestions.push({
      question: clamp(
        `No catalogue item matches ${gap.material} for "${gap.line}": which item should it be?`,
        200,
      ),
      impact: 'medium',
      field: null,
    });
  }
  return { lines, openQuestions, explanation: clamp(output.explanation, 600), removedItems };
}

/**
 * Draft the quote: read the tools, make the one call, settle the answer. Never throws for the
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
    const catalogue = await call('materials_catalogue', { category }, () =>
      tools.materials_catalogue(category),
    );
    const past = await call('similar_past_quotes', { category }, () => tools.similar_past_quotes(category));
    const prior = await call('prior_attempt', {}, () => tools.prior_attempt());

    const res = await client.structured({
      role: 'specialist',
      model: QUOTE_MODEL,
      effort: 'medium',
      system: QUOTE_AGENT_SYSTEM,
      user: userPrompt(input, catalogue, past, prior),
      schema: quoteAgentOutputSchema,
      maxTokens: 2000,
    });
    if (!res.output)
      return {
        draft: null,
        toolCalls,
        record: res.record,
        error: res.error ?? (res.refused ? 'the model declined' : 'no draft came back'),
      };
    if (!res.output.lines.length)
      return { draft: null, toolCalls, record: res.record, error: 'the draft has no lines' };
    const settled = settleDraft(res.output, catalogue, prior, input.intakeLines);
    // The days come after the time is known: each tier's days for the whole job's time on site.
    const minutes = settled.lines.reduce((sum, line) => sum + line.minutes, 0);
    const flexDates: QuoteAgentDraft['flexDates'] = {};
    for (const tier of input.tiers ?? FLEX_TIERS) {
      const slots = await call(
        'suggest_slots',
        { handyman: input.handyman, address: input.address, tier, minutes },
        () => tools.suggest_slots(input.handyman, input.address, tier, minutes),
      );
      flexDates[tier] = slots.days.map((d) => ({ ...d }));
    }
    return {
      draft: { ...settled, flexDates, rateCard, catalogue },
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
 * The draft at its rate card, as the price writer will price it: the same arithmetic
 * (`priceAtRateCard` in @handy-os/domain). For the eval trial and the handyman's preview; nothing
 * here stores a price.
 */
export function previewQuotePrice(draft: QuoteAgentDraft) {
  const cost = new Map(draft.catalogue.map((c) => [c.ref, c.unitCostPence]));
  return priceAtRateCard(
    draft.lines.map((line) => ({
      key: line.lineKey,
      minutes: line.minutes,
      materials: line.materials.map((m) => ({
        ref: m.ref,
        quantity: m.quantity,
        unitCostPence: cost.get(m.ref) ?? 0,
      })),
    })),
    draft.rateCard,
  );
}

/**
 * Whether the draft's open questions reopen the gate (WP4): any at an impact the taxonomy names
 * (`reopen_impacts`). Which fields they put back is the gate's to say (`reopenGate` in @handy-os/domain).
 */
export function reopensGate(draft: Pick<QuoteAgentDraft, 'openQuestions'>): boolean {
  return draft.openQuestions.some((q) => GATE_TAXONOMY.reopenImpacts.includes(q.impact));
}
