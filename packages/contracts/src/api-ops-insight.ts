/**
 * The ops console's read-only views: metrics, the eval view and the config viewers (WP9, PRD 28).
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { StateConfigEntry } from './lead-agent';
import { GATE_EVIDENCE_TYPES } from './gate-taxonomy';
import { JOB_CATEGORIES, OPEN_QUESTION_IMPACTS } from './vocabulary';

/** The metrics of PRD.md section 10, in its order. */
export const OPS_METRIC_KEYS = [
  'time_to_quote_sent',
  'callback_time',
  'gate_precision',
  'unedited_send_rate',
  'offer_acceptance',
  'quote_to_booking',
  'messages_per_case',
  'exceptions_per_week',
] as const;
export type OpsMetricKey = (typeof OPS_METRIC_KEYS)[number];

/** What a metric's value counts: working minutes (a median), a share of 0 to 1, a count, or a per-case mean. */
export const OPS_METRIC_UNITS = ['working_minutes', 'share', 'count', 'per_case'] as const;

const count = z.number().int().nonnegative();

/**
 * One metric over one closed week. `available: false` says the record cannot count it yet, and
 * `reason` says why; it is never guessed. A share carries the numerator and denominator it is.
 */
export const OpsMetric = z.object({
  key: z.enum(OPS_METRIC_KEYS),
  label: z.string(),
  unit: z.enum(OPS_METRIC_UNITS),
  available: z.boolean(),
  value: z.number().nullable(),
  numerator: count.nullable(),
  denominator: count.nullable(),
  /** The PRD's target for the first 90 days, as written there. */
  target: z.string(),
  /** A second reading where the PRD asks for one: the share of leads called back within 15 working minutes. */
  detail: z.string().nullable(),
  reason: z.string().nullable(),
});
export type OpsMetric = z.infer<typeof OpsMetric>;

const week = z.object({ from: z.iso.date(), to: z.iso.date() });

export const OpsMetricsView = z.object({
  /** The last Monday-to-Sunday week that has closed, in London. */
  week,
  metrics: z.array(OpsMetric),
  /** The same figures for the weeks before, oldest first, ending with `week`. */
  trend: z.array(week.extend({ values: z.record(z.enum(OPS_METRIC_KEYS), z.number().nullable()) })),
  /**
   * Jobs whose price waits unsent because no approved handyman covers them, now, counted by
   * sub-category and postcode district: where to recruit (HAO-876). A district, never an address.
   */
  nobodyCouldTake: z
    .array(
      z.object({
        subCategory: z.string(),
        area: z.string(),
        jobs: z.number().int().positive(),
        /** The jobs counted, each a link to its page. */
        jobIds: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  /**
   * The week's allocation measures under the strategy in force, each with the jobs counted
   * (HAO-876, Part 1). A week under one strategy is not comparable with a week under another.
   */
  allocation: z
    .object({
      strategy: z.string(),
      aimPence: z.number().optional(),
      recruiting: z
        .array(
          z.object({
            subCategory: z.string(),
            area: z.string(),
            jobs: count,
            jobIds: z.array(z.string()),
          }),
        )
        .optional(),
      measures: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          value: z.number().nullable(),
          unit: z.enum(['pence', 'days', 'jobs', 'minutes']),
          jobIds: z.array(z.string()),
          note: z.string().nullable().optional(),
        }),
      ),
    })
    .optional(),
  /**
   * The closed weeks' allocation, oldest first, each labelled with the strategy standing at its end
   * (HAO-876): a week under one strategy is not read against a week under another.
   */
  allocationTrend: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        strategy: z.string(),
        values: z.record(z.string(), z.number().nullable()),
      }),
    )
    .optional(),
});
export type OpsMetricsView = z.infer<typeof OpsMetricsView>;

const passTally = z.object({ cases: count, passed: count, passRate: z.number().min(0).max(1).nullable() });

/**
 * One nightly run of a suite. A case passes only when every one of its k trials passed (pass^k).
 * `reported` counts production fixtures only; invented and simulated ones are in `synthetic` and
 * never contribute to a reported pass rate (EVALS.md section 9).
 */
export const EvalRunView = z.object({
  runName: z.string(),
  ranAt: z.iso.datetime(),
  mode: z.string(),
  k: z.number().int().positive(),
  complete: z.boolean(),
  reported: passTally,
  synthetic: passTally,
});
export type EvalRunView = z.infer<typeof EvalRunView>;

export const EvalSuiteView = z.object({
  suite: z.string(),
  /** The newest live run, or null when the suite has none yet. */
  lastRun: EvalRunView.nullable(),
  latestLabelRun: EvalRunView.nullable(),
  /** Up to the last ten live runs, oldest first: the launch gate's signal. */
  trend: z.array(EvalRunView),
});
export type EvalSuiteView = z.infer<typeof EvalSuiteView>;

export const OPS_EVAL_SOURCES = ['langfuse', 'none'] as const;

export const OpsEvalsView = z.object({
  source: z.enum(OPS_EVAL_SOURCES),
  /** Why there is nothing to show, or why the source could not be read. */
  reason: z.string().nullable(),
  suites: z.array(EvalSuiteView),
});
export type OpsEvalsView = z.infer<typeof OpsEvalsView>;

export const OPS_CONFIG_SECTIONS = [
  'templates',
  'discount_tiers',
  'taxonomy',
  'facts',
  'state_config',
] as const;
export type OpsConfigSectionKey = (typeof OPS_CONFIG_SECTIONS)[number];

/** An approved template as the gate resolves it for this business: copy, slots and the ContentSid. */
export const OpsTemplate = z.object({
  purpose: z.string(),
  category: z.enum(['utility', 'marketing']),
  body: z.string(),
  /** What each numbered slot is filled with, in slot order. */
  slots: z.array(z.string()),
  contentSid: z.string().nullable(),
  /** The business's settings name a ContentSid of their own for it. */
  overridden: z.boolean(),
});
export type OpsTemplate = z.infer<typeof OpsTemplate>;

/**
 * One config file or setting, read only. A section whose source is not on main yet says which work
 * package owns it, and shows nothing in its place.
 */
export const OpsConfigSection = z.object({
  key: z.enum(OPS_CONFIG_SECTIONS),
  title: z.string(),
  owner: z.string(),
  available: z.boolean(),
  reason: z.string().nullable(),
  /** Where the data lives in the repository or the settings. */
  source: z.string().nullable(),
  stateConfig: z.array(StateConfigEntry).optional(),
  taxonomy: z
    .object({
      version: z.number().int().positive(),
      status: z.enum(['draft', 'confirmed']),
      note: z.string(),
      questionBudget: z.number().int().positive(),
      reopenImpacts: z.array(z.enum(OPEN_QUESTION_IMPACTS)),
      reopenMinConfidence: z.number().min(0).max(1),
      minorEditMaxTotalChange: z.number().min(0).max(1),
      /** The words that say a home is a new build, and the words that say it is not (taxonomy version 11). */
      newBuild: z.object({ said: z.string(), denied: z.string() }),
      /** What only a trade can judge, and what the quote says instead of asking (taxonomy version 11). */
      tradeDetails: z.array(z.object({ askMatch: z.string(), assume: z.string() })),
      categories: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          jobCategory: z.enum(JOB_CATEGORIES),
          /** How a job on an odd_jobs list is read as this kind of work, and what it then needs. */
          jobMatch: z.string().optional(),
          listFields: z.array(z.string()).optional(),
          scopeEachJob: z.boolean().optional(),
          otherJobFields: z.array(z.string()).optional(),
          fields: z.array(
            z.object({
              key: z.string(),
              label: z.string(),
              evidence: z.enum(GATE_EVIDENCE_TYPES),
              minConfidence: z.number().min(0).max(1),
              values: z.array(z.string()).optional(),
              /** A hidden price detail: asked once, never holding the quote (taxonomy version 7). */
              optional: z.boolean().optional(),
              askMatch: z.string().optional(),
              whenJob: z.string().optional(),
              /** What the quote assumes instead of asking (taxonomy version 8), and the words that make it a question. */
              assume: z.string().optional(),
              askWhenSaid: z.string().optional(),
              /** Other words for one of `values`, and what a new build assumes instead of asking (version 11). */
              valueAliases: z.record(z.string(), z.string()).optional(),
              newBuild: z.object({ value: z.string(), assume: z.string(), askMatch: z.string() }).optional(),
            }),
          ),
        }),
      ),
    })
    .optional(),
  templates: z.array(OpsTemplate).optional(),
  discountTiers: z
    .object({
      roundToWholePounds: z.boolean(),
      tiers: z.array(
        z.object({
          tier: z.enum(['pick_a_day', 'flex', 'relax', 'priority']),
          label: z.string(),
          summary: z.string(),
          discountBps: z.number().int().min(0).max(10000),
          windowDays: z.number().int().positive(),
          horizonDays: z.number().int().positive(),
          chooser: z.enum(['exact_date', 'up_to_dates', 'business_picks']),
          maxDates: z.number().int().positive(),
          confirmNoticeHours: z.number().int().nonnegative(),
          popular: z.boolean(),
          premium: z
            .object({ labourBps: z.number().int(), minPence: z.number().int(), maxPence: z.number().int() })
            .optional(),
          /** Pick a Day's published route bands: what a date adds by what it costs his route. */
          routeBands: z
            .object({
              nearbyMaxAddedMinutes: z.number().int(),
              nearbyPence: z.number().int(),
              workedPence: z.number().int(),
              newDayPence: z.number().int(),
              farRoundTripMinutes: z.number().int(),
              farNewDayPence: z.number().int(),
              weekendPence: z.number().int().optional(),
              eveningPence: z.number().int().optional(),
            })
            .optional(),
        }),
      ),
    })
    .optional(),
});
export type OpsConfigSection = z.infer<typeof OpsConfigSection>;

export const OpsConfigView = z.object({ sections: z.array(OpsConfigSection) });
export type OpsConfigView = z.infer<typeof OpsConfigView>;

export const OPS_INSIGHT_ROUTES = {
  opsMetrics: { path: '/v1/ops/metrics', anyOf: ['desk.view_all'], response: OpsMetricsView },
  opsEvals: { path: '/v1/ops/evals', anyOf: ['desk.view_all'], response: OpsEvalsView },
  opsConfig: { path: '/v1/ops/config', anyOf: ['desk.view_all'], response: OpsConfigView },
} as const satisfies Record<string, ApiRoute>;
