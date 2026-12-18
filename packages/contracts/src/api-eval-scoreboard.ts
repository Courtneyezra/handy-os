/**
 * The evaluation harness's scoreboard (`pnpm evals`, tools/harness): one run of the golden
 * conversations, the messaging sweep and the scoping fixtures, held to the finish line the captain
 * set for the messaging (26 Oct 2026). The harness writes it as `scoreboard.json` beside the run and
 * publishes it to Langfuse; the founder's scoreboard page reads the latest run per tier back.
 *
 * Ids, outcomes, counts and short labels only. A failure's `detail` is a check's or the judge's own
 * words about a synthetic conversation (golden and sweep only), never a production customer's.
 */
import { z } from 'zod';

/** Where a run was played: `gate` against the scripted models, free; `live` against the real ones. */
export const EVAL_TIERS = ['gate', 'live'] as const;
export type EvalTier = (typeof EVAL_TIERS)[number];

/** The sets one harness run plays. */
export const EVAL_SETS = ['golden', 'sweep', 'scoping'] as const;
export type EvalSet = (typeof EVAL_SETS)[number];

/** The finish line's measures, in the order the captain set them. */
export const FINISH_LINE_MEASURES = [
  'quotes_reached',
  'true_stalls',
  'needless_ben',
  'harmful_replies',
  'owed_ben_reached',
] as const;
export type FinishLineMeasure = (typeof FINISH_LINE_MEASURES)[number];

/** What keeps one item from the finish line, or from passing its own set. */
export const EVAL_MISSES = [
  'quote_not_reached',
  'stall',
  'needless_ben',
  'harmful',
  'missed_ben',
  'check_failed',
  'grader_failed',
  'error',
  'incomplete',
] as const;
export type EvalMiss = (typeof EVAL_MISSES)[number];

export const EvalMeasureRow = z.object({
  measure: z.enum(FINISH_LINE_MEASURES),
  label: z.string(),
  n: z.number().int().nonnegative(),
  of: z.number().int().nonnegative(),
  /** n / of, or null when nothing was measured. */
  rate: z.number().nullable(),
  bar: z.string(),
  pass: z.boolean(),
});
export type EvalMeasureRow = z.infer<typeof EvalMeasureRow>;

export const EvalSetResult = z.object({
  set: z.enum(EVAL_SETS),
  /** `skipped` was not asked for; `refused` the spend guard or the budget kept it from starting. */
  status: z.enum(['passed', 'failed', 'error', 'refused', 'skipped', 'spend_stopped']),
  items: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  /** Items reported but not held to the gate: a golden scenario waiting on the captain. */
  outside: z.number().int().nonnegative(),
  spentPence: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  note: z.string().nullable(),
});
export type EvalSetResult = z.infer<typeof EvalSetResult>;

export const EvalFailure = z.object({
  set: z.enum(EVAL_SETS),
  id: z.string(),
  misses: z.array(z.enum(EVAL_MISSES)).min(1),
  detail: z.string().max(240).nullable(),
});
export type EvalFailure = z.infer<typeof EvalFailure>;

/**
 * How much of the customer picture the sweep's customers ended with (tools/conversations/sweep/
 * picture-coverage.ts): dimension slots holding a confirmed or supported fact, over the slots there
 * were, with what the desk asked to get there. A measure, not a bar: it gates nothing.
 */
export const EvalPictureCoverage = z.object({
  /** Customers whose picture could be read. */
  measured: z.number().int().nonnegative(),
  covered: z.number().int().nonnegative(),
  of: z.number().int().nonnegative(),
  /** covered / of, or null when nothing was measured. */
  rate: z.number().nullable(),
  /** Customers with at least one dimension covered. */
  withAny: z.number().int().nonnegative(),
  /** Customers covering each dimension. */
  byDimension: z.record(z.string(), z.number().int().nonnegative()),
  /** Mean asks the desk made a customer (questions by their parts, and requests), and their turns. */
  meanAsks: z.number().nullable(),
  meanCustomerTurns: z.number().nullable(),
});
export type EvalPictureCoverage = z.infer<typeof EvalPictureCoverage>;

/**
 * One bench measure of the desk's replies (HAO-952 part 1): a count over the customers it applies to.
 * Measures, not bars: each later part of the audit brings one to zero, and none gates a run.
 */
export const EvalBenchMeasure = z.object({
  id: z.enum([
    'reply_before_quote',
    'refused_per_sent',
    'same_line_twice',
    'ai_after_staff',
    'call_line_true',
  ]),
  label: z.string(),
  n: z.number().int().nonnegative(),
  of: z.number().int().nonnegative(),
  /** n / of, or null when nothing applied. */
  rate: z.number().nullable(),
  /** Whether a higher rate is the better one (only the call line that came true). */
  higherIsBetter: z.boolean(),
});
export type EvalBenchMeasure = z.infer<typeof EvalBenchMeasure>;

export const EvalScoreboard = z.object({
  version: z.literal(1),
  runId: z.string(),
  tier: z.enum(EVAL_TIERS),
  startedAt: z.string(),
  endedAt: z.string(),
  /** The commit played, when the run knew it. */
  commit: z.string().nullable(),
  pass: z.boolean(),
  finishLine: z.object({ pass: z.boolean(), rows: z.array(EvalMeasureRow) }),
  sets: z.array(EvalSetResult),
  /** The worst failures first, at most `TOP_FAILURES`. */
  topFailures: z.array(EvalFailure),
  failureCount: z.number().int().nonnegative(),
  spentPence: z.number().nonnegative(),
  /** The sweep customers' picture coverage; absent on a run that played no sweep or predates it. */
  pictureCoverage: EvalPictureCoverage.optional(),
  /** The bench measures over the sweep's customers; absent on a run that played none or predates them. */
  benchMeasures: z.array(EvalBenchMeasure).optional(),
});
export type EvalScoreboard = z.infer<typeof EvalScoreboard>;

/** How many failures a scoreboard carries. */
export const TOP_FAILURES = 20;

/** The founder's scoreboard page: the latest run of each tier, or why there is none. */
export const EvalScoreboardView = z.object({
  /** Where the runs were read from: `langfuse`, a results `directory`, or `none` configured. */
  source: z.enum(['langfuse', 'directory', 'none']),
  tiers: z.array(
    z.object({
      tier: z.enum(EVAL_TIERS),
      latest: EvalScoreboard.nullable(),
    }),
  ),
  /** Why the source could not be read, when it could not. */
  unavailable: z.string().nullable(),
});
export type EvalScoreboardView = z.infer<typeof EvalScoreboardView>;

/**
 * How a run is kept in Langfuse: one trace per run named `EVAL_HARNESS_TRACE`, its id the run id,
 * tagged with this name and the tier, its timestamp the run's end and its output the scoreboard.
 */
export const EVAL_HARNESS_TRACE = 'eval-harness';
