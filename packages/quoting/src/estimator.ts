/**
 * The estimator: it measures a job and never prices it.
 *
 * For every line of a scoped job it judges the category, the time as a RANGE, the materials (items
 * of the price list and how many), the access and difficulty flags, and how sure it is. Its output
 * has no price field to fill, and its belt refuses a submission that carries one anyway.
 *
 * Time comes from history first: with three or more similar jobs on record the median and the
 * inter-quartile range are used and the model's own minutes are not. A line the model could not
 * measure is a `fallback` line, which the engine prices from the reference rate and flags.
 *
 * The model works through a runner that is handed in (the model layer's, or a test's). Nothing
 * here stores anything: the estimate is returned, and the one price writer stores what the engine
 * makes of it.
 *
 * Lifted from handyservices-app `server/comms-v2/ported/agents/estimator.ts`,
 * `server/estimator/quote-estimator.ts` and `ported/route-a.ts`; see docs/pricing-provenance.md.
 */
import { IMPORTED_FLAG } from '@handy-os/money';
import { z } from 'zod';
import {
  isJobCategory,
  subcategoriesFor,
  type EstimateConfidence,
  type JobCategory,
} from '@handy-os/contracts';
import type { SkuMaterial } from './engine-types';
import { OutputLimitError, type AgentRunner, type AgentTool } from './model';
import type { SkuLookup } from './sku';

export type EstimateTimeSource = 'history' | 'model' | 'fallback';

/** A service SKU chosen for a line: the catalogue prices it and sets its minutes. */
export interface LineSku {
  code: string;
  unitCount?: number;
  selectedTier?: string;
}

/** One line of the scoped job, as the desk hands it over. No figures. */
export interface IntakeLine {
  lineId: string;
  title: string;
  detail?: string | null;
  category?: string | null;
  /** The sub-categories of the category the intake filed the line to; empty is the whole category. */
  subcategories?: string[];
  /** How many identical items the customer asked for, where more than one. */
  quantity?: number;
  assumptions?: string[];
  /** What the line does not include, in the customer's or the intake's words. */
  notIncluded?: string[];
  /** The coverage belt added this line because the intake left the job out. */
  addedFromThread?: boolean;
  reviewNote?: string | null;
  sku?: LineSku;
}

export interface EstimateLine {
  lineId: string;
  title: string;
  category: JobCategory;
  /** What the intake filed it to inside the category; they carry to the stored line. */
  subcategories?: string[];
  minutesLow: number;
  minutesHigh: number;
  minutesPoint: number;
  materials: SkuMaterial[];
  /** Access and difficulty: 'ladder', 'no_parking', 'occupied', 'unknown_substrate'. */
  flags: string[];
  confidence: EstimateConfidence;
  reasoning: string;
  timeSource: EstimateTimeSource;
  /** What the estimator could not resolve for this line, for a person to source. */
  unresolved: string | null;
  procedure: string[];
  assumptions: string[];
  /** What the line does not include. Empty when the intake named nothing. */
  notIncluded: string[];
  /**
   * The model's own minutes for this line, kept even when history priced it, so a handyman's later
   * change of the priced time can calibrate the estimate. Null when the model gave no usable time.
   */
  modelMinutes: number | null;
  /** The coverage belt added this line from a job the intake left out. */
  addedFromThread: boolean;
  reviewNote?: string | null;
  sku?: LineSku;
}

/** The job's own time: ONE setup and ONE cleanup, never a buffer per line. */
export interface EstimateJob {
  setupMinutes: number;
  cleanupMinutes: number;
  accessNotes: string[];
}

export interface QuoteEstimate {
  status: 'complete' | 'failed';
  /** Why the estimator failed, when it did. The lines are then all fallback lines. */
  error?: string;
  lines: EstimateLine[];
  job: EstimateJob;
  /** The weakest line's: a quote is as sure as its least sure line. */
  confidence: EstimateConfidence | null;
  model: string | null;
}

export const HISTORY_MIN_SAMPLES = 3;
export const ESTIMATOR_MAX_TOKENS = 16_000;
export const ESTIMATOR_MAX_TURNS = 12;
export const ESTIMATOR_FAILED_PREFIX = 'estimator failed: ';

export const ESTIMATOR_SYSTEM = `You are the quote estimator. Given job lines from the intake, you research what each line requires:

1. MATERIALS — search the price list (search_price_list). A material is an item of the price list and a quantity: give its skuCode and quantity, never a price. If the price list does not have what the line needs, say what is missing in unresolved — do not guess.

2. TIME — give the realistic working time in minutes with a [min, max] range and a confidence level. Never pad time "just in case".

3. PROCEDURE — write 3-6 clear steps a contractor follows. Format: "Verb phrase — detail". Example: "Isolate water — turn off stopcock under sink".

4. ASSUMPTIONS — caveats that could change the job (access, condition, existing fittings).

Rules:
- You measure, the pricing engine prices. Never state a £ figure of any kind.
- One search_price_list call per distinct material (batch where sensible).
- If a line is work we do not take on (gas work), skip it with a note in unresolved.`;

export const COMPACT = {
  procedureSteps: 4,
  materialsPerLine: 8,
  assumptionsPerLine: 4,
  reasoningChars: 200,
} as const;

export const COMPACT_RULES = `OUTPUT BUDGET. Keep submit_build compact or it will be cut off:
- procedure: at most ${COMPACT.procedureSteps} steps per line, ONE short sentence each (no prose)
- materials: at most ${COMPACT.materialsPerLine} per line, skuCode and quantity only
- time.note (your reasoning): at most ${COMPACT.reasoningChars} characters per line
- assumptions: at most ${COMPACT.assumptionsPerLine} short items per line
- flags: short tokens ("ladder", "no_parking", "occupied", "unknown_substrate")
Research briefly, then submit_build ONCE. Never a price.`;

export const RETRY_GOAL_SUFFIX =
  'Your previous attempt was cut off by the output limit. Do NOT research any further. Call submit_build NOW with what you already have, compactly: at most 4 one-sentence procedure steps, at most 8 materials and 4 assumptions per line, reasoning under 200 characters. Never a price.';

// ---------------------------------------------------------------- the belt (pure parts)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A string cut at its first sentence end, or at `max` characters. */
export function firstSentence(text: string, max: number = COMPACT.reasoningChars): string {
  const tidy = text.replace(/\s+/g, ' ').trim();
  const match = /^(.+?[.!?])(\s|$)/.exec(tidy);
  return (match?.[1] ?? tidy).slice(0, max);
}

/** The compact shape of a submission, whatever the model sent. It never adds a field. */
export function compactBuildInput(input: unknown): unknown {
  if (!isRecord(input) || !Array.isArray(input.lines)) return input;
  const strings = (value: unknown, limit: number) =>
    Array.isArray(value)
      ? value
          .slice(0, limit)
          .map((s) => firstSentence(String(s), 160))
          .filter(Boolean)
      : [];
  return {
    ...input,
    lines: input.lines.map((line: unknown) => {
      if (!isRecord(line)) return line;
      return {
        ...line,
        procedure: strings(line.procedure, COMPACT.procedureSteps),
        materials: Array.isArray(line.materials) ? line.materials.slice(0, COMPACT.materialsPerLine) : [],
        assumptions: strings(line.assumptions, COMPACT.assumptionsPerLine),
        ...(isRecord(line.time) && typeof line.time.note === 'string'
          ? { time: { ...line.time, note: line.time.note.slice(0, COMPACT.reasoningChars) } }
          : {}),
        ...(typeof line.unresolved === 'string'
          ? { unresolved: line.unresolved.slice(0, COMPACT.reasoningChars) }
          : {}),
      };
    }),
    ...(Array.isArray(input.quoteNotes) ? { quoteNotes: strings(input.quoteNotes, 4) } : {}),
  };
}

/** Keys that would be a price, a cost or a total. Nothing a person or a model submits may carry one. */
const PRICE_KEY =
  /^(price|prices|pricing|cost|costs|total|totals|charge|charges|amount|fee|fees|labour|labor|quotePrice|quoteTotal|pricePerLine|linePrice)$|pence$|(^|_)(price|total|cost)(_|$)|(Price|Total|Cost|Charge|Amount)$/i;

/** Every path in `input` whose key names a price. Pure. */
export function findPriceFields(input: unknown, path = ''): string[] {
  if (Array.isArray(input)) return input.flatMap((value, i) => findPriceFields(value, `${path}[${i}]`));
  if (!isRecord(input)) return [];
  const out: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    const at = path ? `${path}.${key}` : key;
    if (PRICE_KEY.test(key)) out.push(at);
    out.push(...findPriceFields(value, at));
  }
  return out;
}

/** Bare money in free text ("about £180", "40 quid"). Pure. */
export function findMoneyInText(input: unknown, path = ''): string[] {
  if (typeof input === 'string') return /£\s?\d|\b\d{1,5}\s?(quid|pounds|gbp)\b/i.test(input) ? [path] : [];
  if (Array.isArray(input)) return input.flatMap((value, i) => findMoneyInText(value, `${path}[${i}]`));
  if (!isRecord(input)) return [];
  return Object.entries(input).flatMap(([key, value]) =>
    findMoneyInText(value, path ? `${path}.${key}` : key),
  );
}

const BuildLine = z.object({
  lineIndex: z.number().int().min(0),
  category: z.string().optional(),
  time: z
    .object({
      minutes: z.number().positive().max(6_000),
      confidence: z.string().optional(),
      rangeMinutes: z.array(z.number().positive()).length(2).optional(),
      note: z.string().optional(),
    })
    .optional(),
  materials: z
    .array(z.object({ skuCode: z.string().min(1), quantity: z.number().int().min(1).max(500) }))
    .optional(),
  assumptions: z.array(z.string()).optional(),
  procedure: z.array(z.string()).optional(),
  unresolved: z.string().optional(),
  flags: z.array(z.string()).optional(),
});
export const EstimatorBuild = z.object({
  lines: z.array(BuildLine).min(1),
  quoteNotes: z.array(z.string()).optional(),
});
export type EstimatorBuild = z.infer<typeof EstimatorBuild>;

const SearchInput = z.object({ query: z.string().min(2) });

/**
 * The estimator's tools: a search of the price list, and a `submit_build` that refuses any price,
 * any material that is not on the price list, and anything that is not the shape asked for. A
 * refusal is a readable message the model can act on; the last accepted build is what is folded.
 */
export function buildEstimatorBelt(skuLookup: SkuLookup): {
  tools: AgentTool[];
  getBuild: () => EstimatorBuild | null;
} {
  let accepted: EstimatorBuild | null = null;
  const tools: AgentTool[] = [
    {
      name: 'search_price_list',
      description:
        'Search the price list for a material by what it is. Returns matching items with their skuCode. Only items of the price list can be put on a line.',
      inputSchema: SearchInput,
      run: async (raw) => {
        const { query } = SearchInput.parse(raw);
        const found = await skuLookup.searchMaterials(query);
        // No cost is returned: the estimator has no use for one and cannot then repeat one.
        return found.map((m) => ({ skuCode: m.code, name: m.name, category: m.category, unit: m.unitLabel }));
      },
    },
    {
      name: 'submit_build',
      description: `Submit the estimate for every line, once. NEVER include a price, cost, total or charge of any kind: only time (minutes, range, confidence, basis), materials (skuCode and quantity), procedure, assumptions and flags. A submission carrying a price is refused. Keep it COMPACT: at most ${COMPACT.procedureSteps} one-sentence procedure steps, ${COMPACT.materialsPerLine} materials and ${COMPACT.assumptionsPerLine} assumptions per line, time.note under ${COMPACT.reasoningChars} characters.`,
      inputSchema: EstimatorBuild,
      run: async (raw) => {
        const input = compactBuildInput(raw);
        const priced = [...findPriceFields(input), ...findMoneyInText(input)];
        if (priced.length) {
          throw new Error(
            `Refused: the estimator never outputs a price. Remove ${priced.slice(0, 6).join(', ')} and resubmit with time, materials (skuCode and quantity only), procedure, assumptions and flags.`,
          );
        }
        const parsed = EstimatorBuild.safeParse(input);
        if (!parsed.success) {
          const where = parsed.error.issues
            .slice(0, 6)
            .map((i) => `${i.path.join('.') || 'build'}: ${i.message}`)
            .join('; ');
          throw new Error(`Refused: the build is not the shape asked for (${where}).`);
        }
        const unknown: string[] = [];
        for (const line of parsed.data.lines)
          for (const material of line.materials ?? [])
            if (!(await skuLookup.material(material.skuCode))) unknown.push(material.skuCode);
        if (unknown.length) {
          throw new Error(
            `Refused: ${[...new Set(unknown)].join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not on the price list. Use search_price_list to find the item's skuCode, or say what is missing in that line's unresolved.`,
          );
        }
        accepted = parsed.data;
        return { accepted: true, lines: parsed.data.lines.length };
      },
    },
  ];
  return { tools, getBuild: () => accepted };
}

// ---------------------------------------------------------------- folding the build into an estimate

export interface HistoryRange {
  median: number;
  q1: number;
  q3: number;
  n: number;
}

/** The median and inter-quartile range of earlier jobs' minutes. Null with fewer than three. Pure. */
export function historyRange(samples: readonly number[]): HistoryRange | null {
  const xs = samples.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (xs.length < HISTORY_MIN_SAMPLES) return null;
  const quantile = (p: number) => {
    const i = (xs.length - 1) * p;
    const low = xs[Math.floor(i)] ?? 0;
    const high = xs[Math.ceil(i)] ?? low;
    return Math.round(low + (high - low) * (i - Math.floor(i)));
  };
  return { median: quantile(0.5), q1: quantile(0.25), q3: quantile(0.75), n: xs.length };
}

const STOP_WORDS = new Set(
  'the and for with from into onto a an of to in on at is it new old fit fix replace install'.split(' '),
);

/** The words of a line worth matching in history. Pure. */
export function keywordsFor(title: string, detail?: string | null): string[] {
  const all = `${title} ${detail ?? ''}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return [...new Set(all)].slice(0, 6);
}

export const toJobCategory = (raw: string | null | undefined): JobCategory =>
  isJobCategory(raw) ? raw : 'other';

const isConfidence = (value: unknown): value is EstimateConfidence =>
  value === 'high' || value === 'medium' || value === 'low';

/**
 * The model's build and the history samples, as estimate lines. History wins with three or more
 * samples; the model's range otherwise; a line the model did not return is a fallback line. Pure.
 */
export function foldEstimateLines(
  intakeLines: readonly IntakeLine[],
  build: EstimatorBuild | null,
  history: ReadonlyArray<HistoryRange | null>,
): EstimateLine[] {
  return intakeLines.map((intake, i) => {
    const built = build?.lines.find((l) => l.lineIndex === i) ?? null;
    const past = history[i] ?? null;
    const rawModel = Math.round(built?.time?.minutes ?? 0);
    const base = {
      lineId: intake.lineId,
      title: intake.title,
      category: toJobCategory(built?.category ?? intake.category),
      subcategories: subcategoriesFor(
        toJobCategory(built?.category ?? intake.category),
        intake.subcategories,
      ),
      materials: (built?.materials ?? []).map((m) => ({ skuCode: m.skuCode, quantity: m.quantity })),
      flags: (built?.flags ?? []).filter((flag) => flag !== IMPORTED_FLAG),
      procedure: built?.procedure ?? [],
      assumptions: [...(intake.assumptions ?? []), ...(built?.assumptions ?? [])],
      notIncluded: [...(intake.notIncluded ?? [])],
      // The minutes the model gave, kept beside whichever source priced the line.
      modelMinutes: rawModel > 0 ? rawModel : null,
      addedFromThread: intake.addedFromThread === true,
      ...(intake.reviewNote ? { reviewNote: intake.reviewNote } : {}),
      unresolved: built?.unresolved ?? null,
      ...(intake.sku ? { sku: intake.sku } : {}),
    };
    const note = built?.time?.note;
    if (past) {
      return {
        ...base,
        minutesLow: past.q1,
        minutesHigh: past.q3,
        minutesPoint: past.median,
        confidence: past.n >= 6 ? 'high' : 'medium',
        reasoning: `${past.n} similar jobs in the last 12 months: median ${past.median} min (IQR ${past.q1}–${past.q3})${note ? `; model: ${note}` : ''}`,
        timeSource: 'history',
      };
    }
    const minutes = Math.round(built?.time?.minutes ?? 0);
    if (minutes > 0) {
      const range = built?.time?.rangeMinutes;
      const low = range?.[0] != null ? Math.min(range[0], minutes) : Math.round(minutes * 0.8);
      const high = range?.[1] != null ? Math.max(range[1], minutes) : Math.round(minutes * 1.3);
      return {
        ...base,
        minutesLow: Math.max(1, Math.round(low)),
        minutesHigh: Math.max(minutes, Math.round(high)),
        minutesPoint: minutes,
        confidence: isConfidence(built?.time?.confidence) ? built.time.confidence : 'low',
        reasoning: note || 'model estimate (fewer than 3 similar jobs in history)',
        timeSource: 'model',
      };
    }
    return {
      ...base,
      minutesLow: 0,
      minutesHigh: 0,
      minutesPoint: 0,
      confidence: 'low',
      reasoning: built
        ? 'the estimator gave no usable time for this line'
        : 'the estimator returned no line for this intake line',
      timeSource: 'fallback',
    };
  });
}

const ACCESS_FLAG = /access|parking|ladder|stairs|occupied|lift/i;

/** The job-level allowances: ONE setup and ONE cleanup, and what was said about access. Pure. */
export function jobAllowance(
  build: Pick<EstimatorBuild, 'quoteNotes'> | null,
  flags: readonly string[],
  allowance: { setupMinutes: number; cleanupMinutes: number },
): EstimateJob {
  return {
    setupMinutes: allowance.setupMinutes,
    cleanupMinutes: allowance.cleanupMinutes,
    accessNotes: [...new Set([...(build?.quoteNotes ?? []), ...flags.filter((f) => ACCESS_FLAG.test(f))])],
  };
}

/** The estimate's overall confidence: the weakest line. */
export function overallConfidence(lines: readonly EstimateLine[]): EstimateConfidence | null {
  if (!lines.length) return null;
  const rank: Record<EstimateConfidence, number> = { low: 0, medium: 1, high: 2 };
  return lines.reduce<EstimateConfidence>(
    (acc, l) => (rank[l.confidence] < rank[acc] ? l.confidence : acc),
    'high',
  );
}

/**
 * The estimate that stands when the estimator failed: every intake line as a fallback line (no
 * minutes, no materials, low confidence, the failure as its reasoning), so the engine prices each
 * from the reference rate and flags it, and there is always a draft for a person to look at. Pure.
 */
export function fallbackEstimate(intakeLines: readonly IntakeLine[], error: string): QuoteEstimate {
  return {
    status: 'failed',
    error,
    lines: intakeLines.map((l) => ({
      lineId: l.lineId,
      title: l.title,
      category: toJobCategory(l.category),
      subcategories: subcategoriesFor(toJobCategory(l.category), l.subcategories),
      minutesLow: 0,
      minutesHigh: 0,
      minutesPoint: 0,
      materials: [],
      flags: [],
      confidence: 'low',
      reasoning: `${ESTIMATOR_FAILED_PREFIX}${error}`.slice(0, 400),
      timeSource: 'fallback',
      unresolved: null,
      procedure: [],
      assumptions: l.assumptions ?? [],
      notIncluded: [...(l.notIncluded ?? [])],
      modelMinutes: null,
      addedFromThread: l.addedFromThread === true,
      ...(l.reviewNote ? { reviewNote: l.reviewNote } : {}),
      ...(l.sku ? { sku: l.sku } : {}),
    })),
    job: { setupMinutes: 0, cleanupMinutes: 0, accessNotes: [] },
    confidence: 'low',
    model: null,
  };
}

// ---------------------------------------------------------------- running it

export interface EstimateDeps {
  runner: AgentRunner;
  skuLookup: SkuLookup;
  /** The job's one setup and one cleanup allowance (the pricing settings'). */
  allowance: { setupMinutes: number; cleanupMinutes: number };
  /** Minutes earlier jobs of this kind took. Absent, or fewer than three, and the model's minutes are used. */
  history?: (category: JobCategory, keywords: string[]) => Promise<number[]>;
}

export class EmptyIntakeError extends Error {
  constructor() {
    super('there are no lines to estimate');
    this.name = 'EmptyIntakeError';
  }
}

const isOutputLimit = (error: unknown) =>
  error instanceof OutputLimitError ||
  /max_tokens/i.test(error instanceof Error ? error.message : String(error));

/**
 * Estimate a scoped job. Never prices. One retry when the model runs out of output, with a goal
 * that tells it to submit what it has. Throws when the estimator fails; `estimateOrFallback` is the
 * version that always returns something to price.
 */
export async function runEstimate(
  intakeLines: readonly IntakeLine[],
  deps: EstimateDeps,
): Promise<QuoteEstimate> {
  if (!intakeLines.length) throw new EmptyIntakeError();
  const history = await Promise.all(
    intakeLines.map(async (line) => {
      if (!deps.history) return null;
      try {
        return historyRange(
          await deps.history(toJobCategory(line.category), keywordsFor(line.title, line.detail)),
        );
      } catch {
        return null;
      }
    }),
  );
  const linesText = intakeLines.map(
    (l, i) =>
      `${i + 1}. ${l.title}${l.detail ? ` — ${l.detail}` : ''}${l.category ? ` [${l.category}]` : ''}${l.assumptions?.length ? `; explicit scoping assumptions: ${l.assumptions.join('; ')}` : ''}`,
  );
  const goal = [
    'Estimate the following job lines. Time: minutes with a [min, max] range and a confidence; materials from the price list (skuCode and quantity); a procedure; assumptions; and `flags` per line for access or difficulty (e.g. "ladder", "no_parking", "occupied", "unknown_substrate"). Never a price.',
    '',
    ...linesText,
    '',
    'Line indexes in submit_build start at 0. Then call submit_build once, compactly.',
  ].join('\n');
  const attempt = async (attemptGoal: string) => {
    const belt = buildEstimatorBelt(deps.skuLookup);
    const result = await deps.runner.run({
      name: 'quote-estimator',
      system: `${ESTIMATOR_SYSTEM}\n\n${COMPACT_RULES}`,
      goal: attemptGoal,
      tools: belt.tools,
      maxTurns: ESTIMATOR_MAX_TURNS,
      maxTokens: ESTIMATOR_MAX_TOKENS,
    });
    return { build: belt.getBuild(), model: result.model ?? null };
  };

  let done: Awaited<ReturnType<typeof attempt>>;
  try {
    done = await attempt(goal);
  } catch (first) {
    if (!isOutputLimit(first)) throw first;
    // A fresh belt: the attempt that was cut off accepted nothing.
    done = await attempt([...linesText, '', RETRY_GOAL_SUFFIX].join('\n'));
  }
  const lines = foldEstimateLines(intakeLines, done.build, history);
  return {
    status: 'complete',
    lines,
    job: jobAllowance(
      done.build,
      lines.flatMap((l) => l.flags),
      deps.allowance,
    ),
    confidence: overallConfidence(lines),
    model: done.model,
  };
}

/**
 * Estimate a scoped job, and when the estimator fails for any reason (out of output after the
 * retry, a timeout, the model down) return the fallback estimate with the failure on it instead.
 */
export async function estimateOrFallback(
  intakeLines: readonly IntakeLine[],
  deps: EstimateDeps,
): Promise<QuoteEstimate> {
  if (!intakeLines.length) throw new EmptyIntakeError();
  try {
    return await runEstimate(intakeLines, deps);
  } catch (error) {
    return fallbackEstimate(
      intakeLines,
      (error instanceof Error ? error.message : String(error)).slice(0, 300),
    );
  }
}
