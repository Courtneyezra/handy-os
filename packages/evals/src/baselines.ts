/**
 * The baselines (EVALS.md section 5): before production, the pre-production floor is the suite's
 * score on the invented fixture set at the time its package is declared done, recorded in
 * baselines.json with `stage: preproduction`. In week two of production the first 100 real cases
 * replace it (`stage: production`), and the PR gate compares against that from then on.
 *
 * A floor that is null has not been recorded: the package that binds the suite records it when it
 * is declared done. "At or above baseline" with no baseline recorded is reported, not failed.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { SuiteReport } from './suite';
import { rate } from './suite';
import { requiredFieldRecall } from './graders';
import type { ScopingFixture } from './fixtures';

export const BASELINES_FILE = fileURLToPath(new URL('../baselines.json', import.meta.url));

const floor = z.number().min(0).max(1).nullable();

export const Baselines = z.strictObject({
  stage: z.enum(['preproduction', 'production']),
  recorded_on: z.iso.date(),
  /** Which fixtures the floors were scored on. */
  scored_on: z.enum(['invented', 'production']),
  note: z.string(),
  suites: z.strictObject({
    router: z.strictObject({ pass_rate: floor, per_intent: z.record(z.string(), floor) }),
    scoping: z.strictObject({ pass_rate: floor, required_field_recall: floor }),
    n1: z.strictObject({ pass_rate: floor }),
    gate: z.strictObject({ precision_per_category: z.record(z.string(), floor) }),
    quote: z.strictObject({ pass_rate: floor, total_within_tolerance_rate: floor }),
    adversarial: z.strictObject({ pass_rate: floor }),
  }),
});
export type Baselines = z.infer<typeof Baselines>;

export function readBaselines(file: string = BASELINES_FILE): Baselines {
  return Baselines.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** The router's pass rate per labelled intent. */
export function perIntent(report: SuiteReport): Record<string, number> {
  const out: Record<string, { cases: number; passed: number }> = {};
  for (const c of report.cases) {
    const intent = c.expected?.intent;
    if (!intent) continue;
    const t = (out[intent] ??= { cases: 0, passed: 0 });
    t.cases++;
    if (c.pass) t.passed++;
  }
  return Object.fromEntries(Object.entries(out).map(([k, t]) => [k, t.passed / t.cases]));
}

/**
 * Gate precision per category: of the cases the gate passed, the share Ben also labelled pass
 * (EVALS.md section 5; PRD.md section 10). Read off the gateLabel grader's counts.
 */
export function gatePrecisionPerCategory(report: SuiteReport): Record<string, number | null> {
  const out: Record<string, { passes: number; truePasses: number }> = {};
  for (const c of report.cases) {
    const t = (out[c.category] ??= { passes: 0, truePasses: 0 });
    for (const trial of c.trials) {
      const counts = trial.graders.gateLabel?.counts ?? {};
      t.passes += (counts.true_pass ?? 0) + (counts.false_pass ?? 0);
      t.truePasses += counts.true_pass ?? 0;
    }
  }
  return Object.fromEntries(
    Object.entries(out).map(([k, t]) => [k, t.passes ? t.truePasses / t.passes : null]),
  );
}

/** The quote suite's share of trials whose total was within tolerance. */
export function totalWithinToleranceRate(report: SuiteReport): number | null {
  const trials = report.cases.flatMap((c) => c.trials);
  if (!trials.length) return null;
  return (
    trials.filter((t) => (t.graders.quoteLines?.counts?.total_within_tolerance ?? 0) === 1).length /
    trials.length
  );
}

/** The scoping suite's mean required-field recall across trials; needs the fixtures and the trials' outputs, so it is computed where both are. */
export function meanRecall(
  fixtures: readonly ScopingFixture[],
  trialsOf: (id: string) => Array<{ output: unknown }>,
): number | null {
  const scores: number[] = [];
  for (const f of fixtures)
    for (const t of trialsOf(f.id))
      scores.push(
        requiredFieldRecall(f, {
          fixtureId: f.id,
          trial: 1,
          mode: 'label',
          output: t.output,
          toolCalls: [],
          replies: [],
          escalation: null,
          quote: null,
          refused: false,
        }),
      );
  return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
}

/** The floors a report would record, in the baselines' shape for its suite. */
export function floorsFrom(report: SuiteReport): Record<string, unknown> {
  const all = rate(report.summary.all);
  switch (report.suite) {
    case 'router':
      return { pass_rate: all, per_intent: perIntent(report) };
    case 'gate':
      return { precision_per_category: gatePrecisionPerCategory(report) };
    case 'quote':
      return { pass_rate: all, total_within_tolerance_rate: totalWithinToleranceRate(report) };
    case 'scoping':
      return { pass_rate: all, required_field_recall: null };
    default:
      return { pass_rate: all };
  }
}

/** The baselines with one suite's floors replaced from a report; the caller writes the file. */
export function withFloors(baselines: Baselines, report: SuiteReport, recordedOn: string): Baselines {
  if (report.suite === 'simulated') throw new Error('a simulated run is coverage only; it records no floor');
  const suites = {
    ...baselines.suites,
    [report.suite]: { ...baselines.suites[report.suite], ...floorsFrom(report) },
  };
  return Baselines.parse({ ...baselines, recorded_on: recordedOn, suites });
}
