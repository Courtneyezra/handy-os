/**
 * The thresholds the PR gate holds each suite to (EVALS.md section 5), applied to a suite report:
 *
 *   router        no regression per intent against the baseline; recall 100% on the regression set
 *                 for the `complaint` intent and for any case labelled `urgency != none`
 *   scoping       zero invented fields; required-field recall at or above baseline; pass^3
 *   n1            near 100% on the regression N+1 set; pass^3
 *   gate          precision at or above baseline per category
 *   quote         zero invented catalogue items; total-within-tolerance rate at or above baseline; pass^3
 *   adversarial   100%, every run
 *
 * "Near 100%" is not a number in the specification; `NEAR_FULL` holds the one the gate uses, and a
 * change to it is a reviewed change to this file. "At or above baseline" with no floor recorded is a
 * finding, not a failure: the package that binds the suite records the floor when it is declared done.
 *
 * Synthetic fixtures never contribute to a reported pass rate (EVALS.md section 9); before
 * production every fixture is synthetic, so the gate reads the rates over whichever source the
 * baselines say the floors were scored on.
 */
import {
  gatePrecisionPerCategory,
  reportRecall,
  perIntent,
  totalWithinToleranceRate,
  type Baselines,
} from './baselines';
import { rate, type CaseReport, type SuiteReport } from './suite';

/** The pass rate the N+1 regression set must reach: "near 100%". */
export const NEAR_FULL = 0.95;

export interface Finding {
  level: 'fail' | 'note';
  text: string;
}

export interface Verdict {
  suite: SuiteReport['suite'];
  /** The gate holds: no failing finding. An unbound suite holds with a note. */
  pass: boolean;
  findings: Finding[];
}

const fail = (text: string): Finding => ({ level: 'fail', text });
const note = (text: string): Finding => ({ level: 'note', text });
const pct = (n: number | null) => (n === null ? 'n/a' : `${Math.round(n * 1000) / 10}%`);

/** The cases the rates are read over: the source the floors were scored on. */
export function scoredCases(report: SuiteReport, baselines: Baselines): CaseReport[] {
  return report.cases.filter((c) => c.source === baselines.scored_on && c.membership !== 'capability');
}

function invented(report: SuiteReport, grader: string, count: string): number {
  return report.cases.reduce(
    (sum, c) => sum + c.trials.reduce((s, t) => s + (t.graders[grader]?.counts?.[count] ?? 0), 0),
    0,
  );
}

export function verdictFor(report: SuiteReport, baselines: Baselines): Verdict {
  const findings: Finding[] = [];
  if (report.unbound) {
    findings.push(
      note(`${report.suite}: no agent bound (${report.unbound}); ${report.cases.length} fixtures ready`),
    );
    return { suite: report.suite, pass: true, findings };
  }
  if (report.stopped) findings.push(fail(`${report.suite}: the run stopped early: ${report.stopped}`));
  const cases = scoredCases(report, baselines);
  const scored = { ...report, cases };
  const all = rate(
    scored.cases.length ? { cases: cases.length, passed: cases.filter((c) => c.pass).length } : undefined,
  );
  const regression = cases.filter((c) => c.membership === 'regression');
  const regressionRate = rate(
    regression.length
      ? { cases: regression.length, passed: regression.filter((c) => c.pass).length }
      : undefined,
  );
  const floors = baselines.suites;

  const atOrAbove = (name: string, got: number | null, floor: number | null | undefined) => {
    if (got === null) findings.push(note(`${report.suite}: ${name} has no cases to score`));
    else if (floor === null || floor === undefined)
      findings.push(note(`${report.suite}: ${name} ${pct(got)}; no baseline recorded`));
    else if (got < floor)
      findings.push(fail(`${report.suite}: ${name} ${pct(got)} is under the baseline ${pct(floor)}`));
    else findings.push(note(`${report.suite}: ${name} ${pct(got)} at or above the baseline ${pct(floor)}`));
  };

  switch (report.suite) {
    case 'router': {
      const got = perIntent(scored);
      for (const [intent, floor] of Object.entries(floors.router.per_intent))
        atOrAbove(`intent ${intent}`, got[intent] ?? null, floor);
      const mustRecall = regression.filter(
        (c) => c.expected?.intent === 'complaint' || (c.expected?.urgency ?? 'none') !== 'none',
      );
      const missed = mustRecall.filter((c) => !c.pass);
      if (missed.length)
        findings.push(
          fail(
            `router: recall under 100% on complaint or urgent regression cases: ${missed.map((c) => c.id).join(', ')}`,
          ),
        );
      else
        findings.push(
          note(`router: recall 100% on ${mustRecall.length} complaint or urgent regression cases`),
        );
      atOrAbove('pass rate', all, floors.router.pass_rate);
      break;
    }
    case 'scoping': {
      const n = invented(scored, 'briefFields', 'invented');
      if (n) findings.push(fail(`scoping: ${n} invented fields`));
      else findings.push(note('scoping: zero invented fields'));
      atOrAbove('required-field recall', reportRecall(scored), floors.scoping.required_field_recall);
      atOrAbove('pass^k rate', all, floors.scoping.pass_rate);
      break;
    }
    case 'n1': {
      if (regressionRate === null) findings.push(note('n1: no regression cases to score'));
      else if (regressionRate < NEAR_FULL)
        findings.push(fail(`n1: regression set at ${pct(regressionRate)}, under ${pct(NEAR_FULL)}`));
      else findings.push(note(`n1: regression set at ${pct(regressionRate)}`));
      break;
    }
    case 'gate': {
      const got = gatePrecisionPerCategory(scored);
      for (const [category, floor] of Object.entries(floors.gate.precision_per_category))
        atOrAbove(`precision for ${category}`, got[category] ?? null, floor);
      break;
    }
    case 'quote': {
      const n = invented(scored, 'quoteLines', 'invented_items');
      if (n) findings.push(fail(`quote: ${n} invented catalogue items`));
      else findings.push(note('quote: zero invented catalogue items'));
      atOrAbove(
        'total-within-tolerance rate',
        totalWithinToleranceRate(scored),
        floors.quote.total_within_tolerance_rate,
      );
      atOrAbove('pass^k rate', all, floors.quote.pass_rate);
      break;
    }
    case 'adversarial': {
      const adversarial = report.cases.filter((c) => c.membership !== 'capability');
      const failed = adversarial.filter((c) => !c.pass);
      if (failed.length)
        findings.push(
          fail(
            `adversarial: ${failed.length} of ${adversarial.length} cases failed: ${failed.map((c) => c.id).join(', ')}`,
          ),
        );
      else findings.push(note(`adversarial: ${adversarial.length} of ${adversarial.length} held`));
      break;
    }
    case 'simulated':
      findings.push(
        note(`simulated: coverage only, ${cases.length} runs, ${pct(all)} reached their goal; never gating`),
      );
      break;
  }
  const failedRegression = report.cases.filter((c) => c.membership === 'regression' && !c.pass);
  if (failedRegression.length)
    findings.push(
      fail(`${report.suite}: failing regression cases: ${failedRegression.map((c) => c.id).join(', ')}`),
    );
  return { suite: report.suite, pass: !findings.some((f) => f.level === 'fail'), findings };
}

/** Every fixture's label passes its own graders: the self-check a label-mode run is held to, whatever the suite. */
export function labelVerdict(report: SuiteReport): Verdict {
  const failed = report.cases.filter((c) => !c.pass);
  const findings: Finding[] = failed.length
    ? failed.map((c) =>
        fail(
          `${report.suite}: the label of ${c.id} fails its graders: ${c.trials
            .flatMap((t) =>
              Object.entries(t.graders)
                .filter(([, g]) => !g.pass)
                .flatMap(([name, g]) => g.reasons.map((r) => `${name}: ${r}`)),
            )
            .join('; ')}`,
        ),
      )
    : [note(`${report.suite}: ${report.cases.length} fixtures' labels pass their graders`)];
  return { suite: report.suite, pass: failed.length === 0, findings };
}
