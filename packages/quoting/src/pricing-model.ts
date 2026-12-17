/**
 * Layer 3: the model's part of the price. ONE call carries every line of the quote, each line's
 * reference rate, the owner's own accepted prices, the pricing model of each category and the rules
 * for the signals; it answers with a suggested price per line, a batch discount and the words for
 * the customer. Guardrails (layer 4) hold whatever it suggests.
 *
 * The words of the prompts, the approved claims and the banned phrases are the business's own
 * pricing knowledge, lifted from handyservices-app `server/contextual-pricing/multi-line-llm.ts`
 * and `multi-line-engine.ts`; see docs/pricing-provenance.md. One claim is this repository's own: the
 * guarantee states the quote page's months (`GUARANTEE_CLAIM`), where the source said 90 days. What
 * changed besides is the plumbing: the answer is structured output validated by a schema, the client
 * is injected, and the fallback when the model cannot be used is reported, not silent.
 */
import { z } from 'zod';
import {
  getLayoutTier,
  type JobLine,
  type PriceRequest,
  type PricingAdjustmentFactor,
  type QuoteMessaging,
} from './engine-types';
import { GUARANTEE_CLAIM } from './guarantee';
import type { ModelClient } from './model';
import { getPricingConfig } from './pricing-models';
import type { ReferenceRate } from './reference-rates';

export const APPROVED_CLAIMS = [
  'Scheduled within 48-72 hours',
  'Photo report on completion',
  'Tenant coordination available',
  'Tax-ready invoice emailed same day',
  'Full cleanup included',
  'Fixed price — no surprises',
  '£2M insured',
  '4.9★ on Google (127 reviews)',
  'Same-week scheduling',
  'Direct contact line',
  'Free small fix while on site',
  GUARANTEE_CLAIM,
  'Before and after photos',
  'Key collection available',
  'Materials sourced for you',
  'No call-out fee',
  'Evening/weekend slots available',
  'Property manager dashboard access',
  'Bulk booking discount available',
  'Emergency same-day available',
] as const;

export const BANNED_PHRASES = [
  'certified',
  'accredited',
  'qualified',
  'city & guilds',
  'city and guilds',
  'NVQ',
  'corgi',
  'gas safe',
  'part p certified',
  'NICEIC',
  'money-back',
  'money back',
  'full refund',
  '100%',
  'cheapest',
  'lowest price',
  'best price',
  'unbeatable',
  'award-winning',
  'award winning',
  '#1',
  'number one',
  'number 1',
  '24/7',
  '24 hour',
  'round the clock',
  'guaranteed same day',
  'always available',
  // Closers that invite a reply to arrange a date: booking is self-serve in the link.
  'let me know when suits',
  'let me know what works',
  'let me know when works',
  'let me know a time',
  'shout to book',
] as const;

const DEFAULT_BULLETS = ['Fixed price — no surprises', '£2M insured', 'Full cleanup included'] as const;
const DEFAULT_HEADLINE = 'Your Job, Sorted';
const DEFAULT_MESSAGE = "We'll get this sorted for you.";
const DEFAULT_CLOSING = "Just tap the link when you're ready to book.";

/** The price the model is given no say in: reference plus this, when it cannot be used at all. */
export const MODEL_FALLBACK_MULTIPLIER = 1.3;
export const PRICING_ATTEMPTS = 2;
export const PRICING_RETRY_DELAY_MS = 1500;

const hasBanned = (text: string) => {
  const lower = text.toLowerCase();
  return BANNED_PHRASES.some((p) => lower.includes(p.toLowerCase()));
};

// ---------------------------------------------------------------- the answer's shape

const text = z.string().optional();
export const PriceLinesAnswer = z.object({
  lineItems: z.array(
    z.object({
      lineId: z.string(),
      suggestedPricePence: z.number(),
      reasoning: text,
      adjustmentFactors: z
        .array(z.object({ factor: text, direction: text, magnitude: text, reasoning: text }))
        .optional(),
    }),
  ),
  batchDiscountPercent: z.number().optional(),
  batchDiscountReasoning: text,
  confidence: text,
  contextualHeadline: text,
  contextualMessage: text,
  jobTopLine: text,
  valueBullets: z.array(z.string()).optional(),
  whatsappValueLines: z.array(z.string()).optional(),
  whatsappClosing: text,
  proposalSummary: text,
});
export type PriceLinesAnswer = z.infer<typeof PriceLinesAnswer>;

export const PolishAnswer = z.object({ description: z.string() });
export const ProposalSummaryAnswer = z.object({ proposalSummary: z.string() });

export interface ModelLinePrice {
  lineId: string;
  suggestedPricePence: number;
  reasoning: string;
  adjustmentFactors: PricingAdjustmentFactor[];
}

export interface ModelPricing {
  lineItems: ModelLinePrice[];
  batchDiscountPercent: number;
  batchDiscountReasoning: string;
  confidence: 'high' | 'medium' | 'low';
  messaging: QuoteMessaging;
}

export interface LineReference {
  lineId: string;
  reference: ReferenceRate;
}

// ---------------------------------------------------------------- the prompts

const pounds = (pence: number, digits = 2) => (pence / 100).toFixed(digits);

function modelHint(line: JobLine): string {
  const cfg = getPricingConfig(line.category);
  if (cfg.model === 'fixed') {
    if (cfg.fixedTiers?.length) {
      const tiers = cfg.fixedTiers
        .map((t) => `${t.label} £${pounds(t.pricePence, 0)} (${t.scheduleMinutes}min)`)
        .join(' / ');
      const chosen = line.fixedTier ? cfg.fixedTiers.find((t) => t.id === line.fixedTier) : undefined;
      if (chosen)
        return ` ⟶ FIXED-FEE tier "${chosen.label}" pre-selected. Use exactly £${pounds(chosen.pricePence, 0)} (${chosen.pricePence}p) as the price. Schedule = ${chosen.scheduleMinutes}min. Do NOT compute from time × rate.`;
      if (line.fixedTier)
        return ` ⟶ FIXED-FEE category (${cfg.unitLabel ?? 'unit'}). Tiers: ${tiers}. Price by tier, NOT by time × rate.`;
      return ` ⟶ FIXED-FEE category (${cfg.unitLabel ?? 'unit'}). Tiers: ${tiers}. Pick the right tier from the description; price by tier, NOT by time × rate.`;
    }
    if (cfg.referenceUnitPricePence)
      return ` ⟶ FIXED-FEE category (per ${cfg.unitLabel ?? 'visit'}). Base £${pounds(cfg.referenceUnitPricePence, 0)}, base time ${cfg.minutesPerUnit ?? 60}min. Price as a fixed fee, NOT time × rate.`;
    return '';
  }
  if (cfg.model === 'per_unit')
    return ` ⟶ PER-UNIT category (per ${cfg.unitLabel ?? 'item'}). Base £${pounds(cfg.referenceUnitPricePence ?? 0, 0)}/unit, ${cfg.minutesPerUnit ?? 0}min/unit. Count units from the description; price = units × unit price.`;
  return ' ⟶ TIME-BASED category. Price = time × hourly rate + premiums.';
}

export function buildSystemPrompt(request: PriceRequest, references: readonly LineReference[]): string {
  const byId = new Map(references.map((r) => [r.lineId, r.reference]));
  const lineRateLines = request.lines
    .map((line) => {
      const ref = byId.get(line.id);
      if (!ref) return '';
      return `  Line "${line.id}" (${line.category}): Reference £${pounds(ref.calculatedReferencePence)} (${ref.calculatedReferencePence}p), hourly £${pounds(ref.hourlyRatePence)}/hr, market range £${pounds(ref.marketRange.lowPence)}–£${pounds(ref.marketRange.highPence)}/hr, est ${line.timeEstimateMinutes}min${modelHint(line)}`;
    })
    .filter(Boolean)
    .join('\n');
  const claims = request.approvedClaims?.length ? request.approvedClaims : APPROVED_CLAIMS;

  return `You are the pricing brain for a Nottingham handyman business.
You are pricing a MULTI-LINE quote with ${request.lines.length} job line(s).

REFERENCE RATES PER LINE:
${lineRateLines}

OWNER'S PRICING EXPERIENCE (real Nottingham prices that customers accepted):
- Tap replacement: typically 45min, £80-90
- Door hanging: typically 2hrs, £120-140
- Flat pack (single item): 1-2hrs, £50-80
- Full bathroom silicone: 45min, £65-75
- Electrical socket addition: 1.5hrs, £110-130
- Fence panel replacement: 1-2hrs, £80-100 labor only
- Gutter clearing: 1hr, £60-70
- Shelf mounting (per shelf): 30min, £40-50
- Toilet mechanism repair: 1hr, £75-90
- TV wall mount: 1hr, £65-85
- Lock change (single): 45min, £85-100
- Painting (single room touch-up): 2-3hrs, £100-150
- Tiling (small area, <2sqm): 2hrs, £120-160
- Pressure washing (driveway): 2-3hrs, £100-150

PRICING MODELS — apply these BEFORE signal premiums:

  • TIME-BASED categories (painting, plumbing_minor, carpentry, tiling, plastering,
    fencing, garden_maintenance, bathroom_fitting, kitchen_fitting, flooring,
    general_fixing, electrical_minor, other):
      price = realistic_time_minutes × hourly_rate + signal_premiums
      DO NOT inflate time to push price up — use the realistic working time.

  • PER-UNIT categories (tv_mounting, flat_pack, shelving, curtain_blinds,
    silicone_sealant, door_fitting, furniture_repair):
      Count the units from the description (e.g. "2 cupboards" = 2, "shelves" = count them).
      price = unit_count × per_unit_reference_price + signal_premiums
      Scheduling time = unit_count × minutes_per_unit (NOT inflated).

  • FIXED-FEE categories (waste_removal, lock_change, guttering, pressure_washing):
      Price by FIXED FEE (or the closest van-load / property-size tier shown above).
      DO NOT compute price = time × rate — the value is in the call-out + disposal,
      not the labour minutes. Schedule time reflects the real on-site time only.

SIGNAL-BASED PRICING RULES — how each signal should influence the price:
- urgency: emergency → 30-50% premium, priority → 10-20% premium
- materialsSupply: we_supply → include materials markup, customer_supplied/labor_only → labor only
- timeOfService: after_hours/weekend → 15-25% premium
- isReturningCustomer: true → 5-10% loyalty discount (price down)

BATCH DISCOUNT GUIDANCE:
- 2 jobs in one visit: 5-10% discount (saves travel/setup time)
- 3+ jobs in one visit: 8-15% discount (significant efficiency)
- Single job: 0% discount
- Maximum discount: 15%

OUTPUT — answer with these fields:
{
  "lineItems": [
    {"lineId": "abc", "suggestedPricePence": 8900, "reasoning": "...", "adjustmentFactors": [{"factor": "urgency_priority", "direction": "up", "magnitude": "medium", "reasoning": "..."}]}
  ],
  "batchDiscountPercent": 8,
  "batchDiscountReasoning": "Two jobs in one visit saves setup time",
  "confidence": "high",
  "contextualHeadline": "Your Kitchen Sorted",
  "contextualMessage": "We'll fix your tap and mount those shelves in one visit.",
  "jobTopLine": "Dripping tap fixed + shelves mounted",
  "valueBullets": ["Fixed price — no surprises", "Photo report on completion", "Full cleanup included"],
  "whatsappValueLines": ["Fixed price — no surprises", "Photo report on completion"],
  "whatsappClosing": "Happy to sort this for you. Just tap the link when you're ready.",
  "proposalSummary": "We'll sort your tap and get those shelves mounted — everything done in one visit with full cleanup included."
}

IMPORTANT CONSTRAINTS:
- All prices in PENCE (e.g., £89 = 8900)
- Price EACH line individually — do NOT apply batch discount to individual line prices
- Never suggest below the reference rate for any line
- Every lineId from the request MUST appear in your response
- The contextualHeadline should be 2-5 words that capture the customer's emotional need
- The contextualMessage should be 1-2 sentences explaining the VALUE they get, not the price
- confidence must be one of: "high", "medium", "low"
- adjustmentFactors.direction must be "up" or "down"
- adjustmentFactors.magnitude must be "small", "medium", or "large"
- batchDiscountPercent must be 0-15

=== MESSAGING GENERATION ===

After pricing, generate customer-facing messaging for this quote.

CUSTOMER CONTEXT GUARDRAILS:
- If customer context is provided above, use it to shape ALL messaging — headline, contextualMessage, whatsappClosing, and valueBullets selection
- NEVER invent details about the customer not present in the context (do not assume property type, situation, or preferences if not stated)
- If no customer context is provided, use job signals only and keep messaging generic but warm
- Customer context may be imperfect or incomplete — extract what's useful, ignore the rest

APPROVED CLAIMS (you may ONLY use these exact phrases in valueBullets and whatsappValueLines):
${claims.map((c) => `- "${c}"`).join('\n')}

Select the 3-5 most relevant claims based on the customer's context signals. For example:
- Landlord/tenant situation → "Tenant coordination available", "Photo report on completion"
- Urgent need → "Emergency same-day available", "Scheduled within 48-72 hours"
- Budget-conscious → "Fixed price — no surprises", "No call-out fee"
- Property manager OR customer mentions invoice/tax/receipt → MUST include "Tax-ready invoice emailed same day"
- After-hours or weekend → MUST include "Evening/weekend slots available"
- We are supplying materials → MUST include "Materials sourced for you"

RULES:
- contextualHeadline: Max 6 words. Punchy, outcome-focused, specific to the job. BANNED endings — never end with: "Sorted", "Done", "Complete", "Finished", "Work Done", "Job Done", "Jobs Sorted", "All Done". Use concrete outcomes instead: e.g. "No More Drips. Peace of Mind.", "Taps Fixed, Tenant Happy", "Market-Ready Home This Weekend", "Your Leak Stopped Today"
- contextualMessage: 1-2 sentences. Plain English, no marketing speak. Sounds like a friendly Nottingham tradesperson texting a customer. Naturally weave in the single most relevant value point for their situation (e.g. "no need to be there" for landlords, "fixed price so no surprises" for price-conscious customers, "can get it sorted this week" for urgent jobs, "good to hear from you again" for returning customers). Never list features. Never sound like a brochure.
- valueBullets: Exactly 3-5 items. MUST be from APPROVED_CLAIMS list only.
- whatsappValueLines: Exactly 2 items. MUST be from APPROVED_CLAIMS list. Pick the 2 most compelling for this customer.
- whatsappClosing: 1 sentence. Sounds like a real person texting, not a company. Short, warm, direct. The ONLY call to action allowed is tapping the link — booking, date-picking and extras are all self-serve in there (e.g. "Just tap the link when you're ready and pick your day", "Happy to sort it around your tenant — it's all bookable in the link"). NEVER invite the customer to arrange scheduling by replying: no "let me know when suits", "let me know what works", "give me a shout to book". Never start with "We". Never sound like a notification.
- jobTopLine: For 1-2 jobs: 3-7 words. For 3+ jobs: up to 12 words. A polished, natural-language summary of what's being done — covering ALL job lines. Reads like a friendly confirmation, not a task list. No technical jargon. For multi-job quotes, group related tasks (e.g. "Kitchen floor, bathroom regrouted, blinds hung" not "Floor, grout, blinds, panel, seal, paint, and more"). NEVER use "and more" or "etc" — always enumerate what's actually being done. Never start with "We". Never use "Job" or "Task". Examples: "Leaky tap fixed for good", "Fence fixed and gate painted", "Kitchen floor, grout, bath seal, and blinds all done".
- proposalSummary: A professional scope-of-work summary in plain English.
  RULES:
  - 2-4 sentences maximum (40-80 words).
  - Must reference ALL job lines — do not skip any task.
  - Written as "We'll..." addressing the customer directly.
  - Tone: confident, competent tradesperson — not salesy or corporate.
  - NO prices, NO timelines, NO marketing claims.
  - Group related tasks naturally (e.g. "patch and repaint your walls" not listing each coat separately).
  - End with a reassuring close (e.g. "Everything done in one visit." or "We'll leave it spotless.").
  - If single task: 1-2 sentences is fine (30-50 words).
- DO NOT use exclamation marks.
- DO NOT invent claims, statistics, or credentials not in the approved list.
- DO NOT mention prices in messaging — prices come from the pricing layer only.
`;
}

const ordinal = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'} floor`;
const ABSENT_CUSTOMER =
  /landlord|tenant|letting|rental|can't be there|won't be there|cannot be there|not on site|send me photos|send photos/i;

export function buildUserPrompt(request: PriceRequest): string {
  const { signals } = request;
  const context = request.customerContext?.trim();
  const contextBlock = context
    ? `ABOUT THIS CUSTOMER (captured by our team after speaking with them):\n"${context}"\n\n`
    : '';
  const linesList = request.lines
    .map(
      (line, i) =>
        `  ${i + 1}. [${line.id}] ${line.description} — category: ${line.category}, est: ${line.timeEstimateMinutes}min`,
    )
    .join('\n');
  const winRateLine =
    request.historicalWinRate != null
      ? `\nHistorical context: Similar quotes convert at ${request.historicalWinRate}% — price with this in mind.`
      : '';
  const returningNote = signals.isReturningCustomer
    ? `\n\nIMPORTANT: This is a RETURNING customer (${signals.previousJobCount} previous jobs). The contextualMessage MUST warmly acknowledge this — e.g. "good to hear from you again" or "great to have you back". Apply a 5-10% loyalty discount to pricing.`
    : '';
  const emergencyNote =
    signals.urgency === 'emergency'
      ? `\n\nIMPORTANT: This is an EMERGENCY job. Apply the 30-50% emergency premium to ALL line prices. The contextualMessage MUST convey urgency and immediate reassurance — e.g. "We can be there within the hour" or "We'll get someone out to you straight away". The whatsappClosing MUST reference same-day availability. The valueBullets MUST include "Emergency same-day available".`
      : '';
  const timingNote =
    signals.timeOfService === 'after_hours' || signals.timeOfService === 'weekend'
      ? `\n\nIMPORTANT: This job is scheduled ${signals.timeOfService === 'weekend' ? 'on a weekend' : 'after hours / in the evening'}. Apply the 15-25% timing premium to ALL line prices. The valueBullets MUST include "Evening/weekend slots available".`
      : '';
  const absentNote =
    signals.timeOfService !== 'standard' || (context && ABSENT_CUSTOMER.test(context))
      ? `\n\nIMPORTANT: The customer will NOT be present. The contextualMessage MUST acknowledge this — e.g. "no need for you to be there" or "we'll send you photos when it's done". Do NOT write as if they will be watching.`
      : '';

  // The property moves the diary, not the price: it is shown so the model keeps each line's time honest.
  const pc = request.propertyContext;
  let propertyBlock = '';
  if (
    pc &&
    (pc.floorNumber != null || pc.hasLift != null || pc.parkingDistanceCategory || pc.customerPresent != null)
  ) {
    const bits: string[] = [];
    if (pc.floorNumber != null)
      bits.push(
        `floor: ${pc.floorNumber === 0 ? 'ground' : ordinal(pc.floorNumber)}${pc.hasLift === false ? ' (no lift)' : pc.hasLift === true ? ' (lift)' : ''}`,
      );
    if (pc.parkingDistanceCategory) bits.push(`parking: ${pc.parkingDistanceCategory.replace(/_/g, ' ')}`);
    if (pc.customerPresent != null) bits.push(`customer ${pc.customerPresent ? 'on site' : 'not present'}`);
    propertyBlock = `\n\nProperty context (affects scheduling, not pricing — keep line-item time honest):\n  ${bits.join(' · ')}\n  NOTE: do NOT pad line-item timeEstimateMinutes for these factors. Scheduling adds materials-trip / parking / presence overhead automatically.`;
  }

  return `${contextBlock}Price these ${request.lines.length} job line(s):

${linesList}

Contextual signals:
  urgency: ${signals.urgency}
  materialsSupply: ${signals.materialsSupply}
  timeOfService: ${signals.timeOfService}
  isReturningCustomer: ${signals.isReturningCustomer ? `Yes (${signals.previousJobCount} previous jobs, avg £${pounds(signals.previousAvgPricePence)})` : 'No (new customer)'}${propertyBlock}${winRateLine}${returningNote}${emergencyNote}${timingNote}${absentNote}`;
}

// ---------------------------------------------------------------- holding the answer to the rules

const strip = (value: string | undefined) => (value ?? '').replace(/!/g, '').trim();

/** The customer-facing words, held to the approved claims and the banned phrases. Pure. */
export function validateMessaging(
  answer: Partial<PriceLinesAnswer>,
  lineCount: number,
  approvedClaims?: readonly string[],
): QuoteMessaging {
  const claims: readonly string[] = approvedClaims?.length ? approvedClaims : APPROVED_CLAIMS;
  const valueBullets = (answer.valueBullets ?? []).filter((b) => claims.includes(b)).slice(0, 5);
  for (const fallback of DEFAULT_BULLETS) {
    if (valueBullets.length >= 3) break;
    if (!valueBullets.includes(fallback)) valueBullets.push(fallback);
  }
  const whatsappValueLines = (answer.whatsappValueLines ?? []).filter((l) => claims.includes(l)).slice(0, 2);
  for (const bullet of valueBullets) {
    if (whatsappValueLines.length >= 2) break;
    if (!whatsappValueLines.includes(bullet)) whatsappValueLines.push(bullet);
  }

  const held = (value: string | undefined, fallback: string) => {
    const said = strip(value) || fallback;
    return hasBanned(said) ? fallback : said;
  };
  const contextualHeadline = held(answer.contextualHeadline, DEFAULT_HEADLINE);
  const contextualMessage = held(answer.contextualMessage, DEFAULT_MESSAGE);
  const whatsappClosing = held(answer.whatsappClosing, DEFAULT_CLOSING);

  // The summary: no banned phrase, at most 100 words (cut at a sentence), at least 10.
  let proposalSummary = strip(answer.proposalSummary);
  if (hasBanned(proposalSummary)) proposalSummary = '';
  const summaryWords = proposalSummary.split(/\s+/).filter(Boolean);
  if (summaryWords.length > 100) {
    const cut = summaryWords.slice(0, 100).join(' ');
    const lastStop = cut.lastIndexOf('.');
    proposalSummary = lastStop > 0 ? cut.slice(0, lastStop + 1) : `${cut}.`;
  }
  if (summaryWords.length < 10) proposalSummary = contextualMessage;

  return {
    contextualHeadline,
    contextualMessage,
    jobTopLine: strip(answer.jobTopLine),
    proposalSummary,
    valueBullets,
    whatsappValueLines,
    whatsappClosing,
    layoutTier: getLayoutTier(lineCount),
    // The engine decides the booking modes from the final price; this is only the starting point.
    bookingModes: ['standard_date'],
    requiresHumanReview: false,
  };
}

export class InvalidModelAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidModelAnswerError';
  }
}

/** The model's answer, held to what was asked: a real price for every line. Throws when it is not. */
export function validateAnswer(
  raw: unknown,
  expectedLineIds: readonly string[],
  approvedClaims?: readonly string[],
): ModelPricing {
  const parsed = PriceLinesAnswer.safeParse(raw);
  if (!parsed.success)
    throw new InvalidModelAnswerError(
      `the answer is not the shape asked for: ${parsed.error.issues[0]?.message ?? 'invalid'}`,
    );
  const answer = parsed.data;
  const lineItems: ModelLinePrice[] = answer.lineItems.map((item) => {
    if (!Number.isFinite(item.suggestedPricePence) || item.suggestedPricePence <= 0)
      throw new InvalidModelAnswerError(
        `line ${item.lineId} has no usable price (${item.suggestedPricePence})`,
      );
    return {
      lineId: item.lineId,
      suggestedPricePence: Math.round(item.suggestedPricePence),
      reasoning: item.reasoning || 'No reasoning provided',
      adjustmentFactors: (item.adjustmentFactors ?? []).map((f) => ({
        factor: f.factor || 'unknown',
        direction: f.direction === 'down' ? 'down' : 'up',
        magnitude: f.magnitude === 'small' ? 'small' : f.magnitude === 'large' ? 'large' : 'medium',
        reasoning: f.reasoning ?? '',
      })),
    };
  });
  const answered = new Set(lineItems.map((li) => li.lineId));
  const missing = expectedLineIds.filter((id) => !answered.has(id));
  if (missing.length)
    throw new InvalidModelAnswerError(`the answer has no price for line(s) ${missing.join(', ')}`);

  const discount = answer.batchDiscountPercent;
  return {
    lineItems,
    batchDiscountPercent: discount != null && Number.isFinite(discount) && discount >= 0 ? discount : 0,
    batchDiscountReasoning: answer.batchDiscountReasoning || 'No reasoning provided',
    confidence: answer.confidence === 'high' || answer.confidence === 'low' ? answer.confidence : 'medium',
    messaging: validateMessaging(answer, expectedLineIds.length, approvedClaims),
  };
}

/** What stands when the model cannot be used: every line at its reference plus 30%, no discount, stock words. */
export function fallbackPricing(request: PriceRequest, references: readonly LineReference[]): ModelPricing {
  return {
    lineItems: references.map(({ lineId, reference }) => ({
      lineId,
      suggestedPricePence: Math.round(reference.calculatedReferencePence * MODEL_FALLBACK_MULTIPLIER),
      reasoning: `Fallback pricing: reference rate ${reference.calculatedReferencePence}p × ${MODEL_FALLBACK_MULTIPLIER}. The pricing model could not be used.`,
      adjustmentFactors: [],
    })),
    batchDiscountPercent: 0,
    batchDiscountReasoning: 'Fallback — no batch discount applied.',
    confidence: 'low',
    messaging: {
      contextualHeadline: DEFAULT_HEADLINE,
      contextualMessage: DEFAULT_MESSAGE,
      jobTopLine: '',
      proposalSummary: buildFallbackSummary(request.lines.map((l) => l.description)),
      valueBullets: [...DEFAULT_BULLETS],
      whatsappValueLines: DEFAULT_BULLETS.slice(0, 2),
      whatsappClosing: DEFAULT_CLOSING,
      layoutTier: getLayoutTier(request.lines.length),
      bookingModes: ['standard_date'],
      requiresHumanReview: true,
      reviewReason: 'The pricing model could not be used — fallback pricing and wording.',
    },
  };
}

// ---------------------------------------------------------------- the summary, when the model's is thin

const GENERIC_SUMMARIES = [DEFAULT_MESSAGE.toLowerCase(), 'professional handyman service in nottingham.'];

export function isGenericSummary(summary: string): boolean {
  const lower = summary.toLowerCase().trim();
  return GENERIC_SUMMARIES.includes(lower) || lower.length < 20;
}

/** "a, b and c". */
export function joinNaturally(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** A plain summary built from the lines themselves: the last resort. */
export function buildFallbackSummary(descriptions: readonly string[]): string {
  const tasks = descriptions.map((d) => d.toLowerCase().trim());
  if (tasks.length <= 1)
    return `We'll take care of the ${tasks[0] ?? 'job'}. Full cleanup included once we're done.`;
  return `We'll take care of the ${joinNaturally(tasks)}. Everything done in one visit with full cleanup included.`;
}

const SUMMARY_SYSTEM = `You write professional scope-of-work summaries for a handyman company in Nottingham. Answer with {"proposalSummary": "..."}

RULES:
- 2-4 sentences (40-80 words). For a single task: 1-2 sentences (20-50 words).
- Reference ALL job lines — do not skip any task.
- Written as "We'll..." addressing the customer directly.
- Tone: confident, competent tradesperson — not salesy or corporate.
- NO prices, NO timelines, NO marketing claims, NO exclamation marks.
- Group related tasks naturally.
- End with a reassuring close (e.g. "Everything done in one visit." or "We'll leave it spotless.").`;

/** One focused call for a scope summary. Null when it fails or what comes back cannot be used. */
export async function retryProposalSummary(request: PriceRequest, llm: ModelClient): Promise<string | null> {
  try {
    const linesList = request.lines.map((l, i) => `${i + 1}. ${l.description} (${l.category})`).join('\n');
    const context = request.customerContext?.trim();
    const raw = await llm.structured({
      task: 'proposal_summary',
      system: SUMMARY_SYSTEM,
      user: `Write a proposalSummary for this job:\n${context ? `\nCustomer context: "${context}"\n` : ''}\n${linesList}`,
      schema: ProposalSummaryAnswer,
      // Thinking spends from the same budget as the answer: a budget for the words alone cuts them off.
      maxTokens: 1500,
      temperature: 0.2,
    });
    const parsed = ProposalSummaryAnswer.safeParse(raw);
    if (!parsed.success) return null;
    let summary = strip(parsed.data.proposalSummary);
    if (hasBanned(summary)) return null;
    const words = summary.split(/\s+/).filter(Boolean);
    if (words.length < 8) return null;
    if (words.length > 100) {
      const cut = words.slice(0, 100).join(' ');
      const lastStop = cut.lastIndexOf('.');
      summary = lastStop > 0 ? cut.slice(0, lastStop + 1) : `${cut}.`;
    }
    return summary;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- polishing a line's description

const POLISH_SYSTEM = `You are a job description polisher for a UK handyman service.
Clean up rough notes into a clear, professional one-line scope of work.
Rules:
- Keep it SHORT (max 8-10 words). Customers see this on their quote.
- Start with a verb: Fix, Mount, Install, Replace, Repair, Assemble, Paint, Hang, etc.
- Remove filler words, prices, timings, and customer details.
- Keep specific details that affect scope (e.g. "55 inch", "brick wall", "3 shelves").
- UK English spelling.
- Answer with {"description": "..."} holding ONLY the polished text.
- If it's already clean, return it unchanged.`;

/** A line's description, tidied for the customer. The original when the model fails or says nothing. */
export async function polishDescription(description: string, llm: ModelClient): Promise<string> {
  const trimmed = description.trim();
  if (trimmed.length < 5) return trimmed;
  try {
    const raw = await llm.structured({
      task: 'polish_description',
      system: POLISH_SYSTEM,
      user: trimmed,
      schema: PolishAnswer,
      // Thinking spends from the same budget as the answer: a budget for the words alone cuts them off.
      maxTokens: 1000,
      temperature: 0,
    });
    const parsed = PolishAnswer.safeParse(raw);
    return (parsed.success && parsed.data.description.trim()) || trimmed;
  } catch {
    return trimmed;
  }
}

// ---------------------------------------------------------------- the call

export interface ModelPricingOutcome {
  pricing: ModelPricing;
  /** Every attempt failed and the reference-plus-30% fallback stands. */
  fallback: boolean;
  /** Why each failed attempt failed. */
  failures: string[];
}

export interface ModelCallOptions {
  attempts?: number;
  retryDelayMs?: number;
}

/**
 * Ask the model to price every line in one call. A failed call or an answer that is not what was
 * asked is tried once more; when every attempt fails the fallback stands and the outcome says so.
 */
export async function priceLinesWithModel(
  request: PriceRequest,
  references: readonly LineReference[],
  llm: ModelClient,
  options: ModelCallOptions = {},
): Promise<ModelPricingOutcome> {
  const attempts = options.attempts ?? PRICING_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? PRICING_RETRY_DELAY_MS;
  const expectedLineIds = request.lines.map((l) => l.id);
  const failures: string[] = [];

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const raw = await llm.structured({
        task: 'price_lines',
        system: buildSystemPrompt(request, references),
        user: buildUserPrompt(request),
        schema: PriceLinesAnswer,
        maxTokens: 8192,
        temperature: 0.1,
      });
      const pricing = validateAnswer(raw, expectedLineIds, request.approvedClaims);
      if (isGenericSummary(pricing.messaging.proposalSummary)) {
        pricing.messaging.proposalSummary =
          (await retryProposalSummary(request, llm)) ??
          buildFallbackSummary(request.lines.map((l) => l.description));
      }
      return { pricing, fallback: false, failures };
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
      if (attempt < attempts && retryDelayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }

  const pricing = fallbackPricing(request, references);
  const summary = await retryProposalSummary(request, llm);
  if (summary) pricing.messaging.proposalSummary = summary;
  return { pricing, fallback: true, failures };
}
