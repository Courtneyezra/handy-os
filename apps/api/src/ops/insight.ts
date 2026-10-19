/**
 * The ops console (WP9): metrics, the eval view and the config viewers. All three only read.
 *
 *   GET /v1/ops/metrics   PRD.md section 10's metrics for the last closed week and the weeks before,
 *                         counted from the event record (views/ops-metrics.ts)
 *   GET /v1/ops/evals     the last nightly run per suite and the trend over ten runs (EVALS.md
 *                         section 6), from the source the host hands in or the environment names
 *   GET /v1/ops/config    the approved templates, and which package owns each config not on main yet
 */
import { evalRunsFromEnv, type EvalRunSource } from '@handy-os/evals';
import { reportFailure, type OpsEvalsView } from '@handy-os/contracts';
import { opsConfig } from '../views/ops-config';
import { opsMetrics } from '../views/ops-metrics';
import { opsRead, type OpsContext } from './serve';

/** The eval view, from a source or the reason there is none. A source that fails says so, in one line. */
export async function opsEvals(
  source: { source: EvalRunSource } | { reason: string },
): Promise<OpsEvalsView> {
  if (!('source' in source)) return { source: 'none', reason: source.reason, suites: [] };
  try {
    return { source: source.source.kind, reason: null, suites: await source.source.history() };
  } catch (error) {
    reportFailure({ route: 'opsEvals' }, error);
    return {
      source: source.source.kind,
      reason: 'The eval source could not be read just now; the reason is in the log.',
      suites: [],
    };
  }
}

export function mountInsight(ctx: OpsContext): void {
  const { evalRuns } = ctx.options;
  const runs =
    evalRuns === undefined
      ? evalRunsFromEnv()
      : evalRuns === null
        ? { reason: 'No eval source is configured for this host.' }
        : { source: evalRuns };
  opsRead(ctx, 'opsMetrics', ({ scope, now }) => opsMetrics(scope, now));
  opsRead(ctx, 'opsEvals', () => opsEvals(runs));
  opsRead(ctx, 'opsConfig', ({ scope }) => opsConfig(scope));
}
