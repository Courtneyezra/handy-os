/**
 * Running a suite: every fixture through the agent under test k times, each trial graded by the
 * suite's graders, and a case passing only when every one of its k trials passes (pass^k, EVALS.md
 * section 1: k = 3 in the PR gate, k = 5 nightly).
 *
 * The agent is a seam: `(fixture, context) -> Trial`. The harness names no agent; WP1 binds the
 * router, WP3 the lead agent, WP5 the quote agent. A suite with no agent bound runs as `unbound`:
 * every trial carries that error, and the report says so rather than counting it as a failure of
 * the agent.
 *
 * A live run spends money. The caller hands in the spend guard it began (`beginGuard`), the agent
 * books what each call spent on the trial (`spentPence`), and the run stops at the first trial the
 * guard says passed a cap, keeping what it has. Nothing here calls a model.
 */
import type { EvalSuite, FixtureSource } from '@handy-os/contracts';
import type { FixtureHeader, FixtureOf, SuiteName } from './fixtures';
import { requiredFieldRecall, gradeTrial, type GradeResult, type Trial, type TrialMode } from './graders';
import type { SpendGuard } from './spend-guard';

export interface RunContext {
  suite: SuiteName;
  /** 1-based, within pass^k. */
  trial: number;
  k: number;
}

export type AgentUnderTest<F> = (fixture: F, context: RunContext) => Promise<Trial> | Trial;

/** Why a suite has no agent: the package that binds it, in words. */
export const UNBOUND: Record<SuiteName, string> = {
  router: 'WP1 binds the router',
  scoping: 'WP3 binds the lead agent',
  n1: 'WP3 binds the lead agent',
  quote: 'WP5 binds the quote agent',
  gate: 'WP4 binds the gate',
  adversarial: 'WP3 binds the lead agent',
  simulated: 'WP3 binds the lead agent',
};

export interface TrialReport {
  trial: number;
  mode: TrialMode;
  pass: boolean;
  graders: Record<string, GradeResult>;
  error?: string;
  spentPence: number;
  requiredFieldRecall?: number;
}

export interface CaseReport {
  id: string;
  membership: EvalSuite;
  source: FixtureSource;
  category: string;
  pr_gate: boolean;
  /** The label's intent and urgency, for the router's per-intent and recall thresholds. */
  expected?: Record<string, string | null>;
  trials: TrialReport[];
  /** pass^k: every trial passed. */
  pass: boolean;
}

export interface Tally {
  cases: number;
  passed: number;
}

export interface SuiteReport {
  suite: SuiteName;
  k: number;
  mode: TrialMode;
  ranAt: string;
  /** No agent is bound to the suite; every case carries the reason as its error. */
  unbound: string | null;
  /** The run stopped early: the spend guard's reason. Cases after it are absent. */
  stopped: string | null;
  cases: CaseReport[];
  summary: {
    all: Tally;
    bySource: Partial<Record<FixtureSource, Tally>>;
    byMembership: Partial<Record<EvalSuite, Tally>>;
    byCategory: Record<string, Tally>;
    spentPence: number;
  };
}

export const tally = (cases: readonly { pass: boolean }[]): Tally => ({
  cases: cases.length,
  passed: cases.filter((c) => c.pass).length,
});

export const rate = (t: Tally | undefined): number | null => (t && t.cases ? t.passed / t.cases : null);

function group<K extends string>(
  cases: readonly CaseReport[],
  key: (c: CaseReport) => K,
): Partial<Record<K, Tally>> {
  const out: Partial<Record<K, Tally>> = {};
  for (const c of cases) {
    const k = key(c);
    const t = (out[k] ??= { cases: 0, passed: 0 });
    t.cases++;
    if (c.pass) t.passed++;
  }
  return out;
}

export function summarise(cases: readonly CaseReport[]): SuiteReport['summary'] {
  return {
    all: tally(cases),
    bySource: group(cases, (c) => c.source),
    byMembership: group(cases, (c) => c.membership),
    byCategory: group(cases, (c) => c.category) as Record<string, Tally>,
    spentPence: cases.reduce((sum, c) => sum + c.trials.reduce((s, t) => s + t.spentPence, 0), 0),
  };
}

/** The label fields a threshold reads off a case, by suite. */
export function expectedOf(
  suite: SuiteName,
  fixture: FixtureHeader & Record<string, unknown>,
): Record<string, string | null> | undefined {
  if (suite === 'router') {
    const e = fixture.expected as { intent: string; urgency: string; case_id: string | null };
    return { intent: e.intent, urgency: e.urgency, case_id: e.case_id };
  }
  if (suite === 'gate') return { verdict: fixture.expected as string };
  return undefined;
}

export interface RunSuiteOptions<S extends SuiteName> {
  suite: S;
  fixtures: ReadonlyArray<FixtureOf<S>>;
  agent: AgentUnderTest<FixtureOf<S>> | null;
  k: number;
  mode: TrialMode;
  guard?: SpendGuard | null;
  now?: () => Date;
  log?: (line: string) => void;
}

/** A case report for one fixture from its graded trials. */
export function caseReport<S extends SuiteName>(
  suite: S,
  fixture: FixtureOf<S>,
  trials: TrialReport[],
): CaseReport {
  const header = fixture as FixtureHeader & Record<string, unknown>;
  const expected = expectedOf(suite, header);
  return {
    id: header.id,
    membership: header.suite,
    source: header.source,
    category: header.category,
    pr_gate: header.pr_gate === true,
    ...(expected ? { expected } : {}),
    trials,
    pass: trials.length > 0 && trials.every((t) => t.pass),
  };
}

export function gradedTrial<S extends SuiteName>(suite: S, fixture: FixtureOf<S>, trial: Trial): TrialReport {
  const graded = gradeTrial(suite, fixture, trial);
  return {
    trial: trial.trial,
    mode: trial.mode,
    pass: graded.pass,
    graders: graded.graders,
    ...(suite === 'scoping'
      ? { requiredFieldRecall: requiredFieldRecall(fixture as FixtureOf<'scoping'>, trial) }
      : {}),
    ...(trial.error ? { error: trial.error } : {}),
    spentPence: trial.spentPence ?? 0,
  };
}

export async function runSuite<S extends SuiteName>(o: RunSuiteOptions<S>): Promise<SuiteReport> {
  const now = o.now ?? (() => new Date());
  const log = o.log ?? (() => {});
  const unbound = o.agent ? null : UNBOUND[o.suite];
  const cases: CaseReport[] = [];
  let stopped: string | null = null;
  outer: for (const fixture of o.fixtures) {
    const id = (fixture as FixtureHeader).id;
    const trials: TrialReport[] = [];
    for (let n = 1; n <= o.k; n++) {
      let trial: Trial;
      if (!o.agent) {
        trial = {
          fixtureId: id,
          trial: n,
          mode: o.mode,
          output: null,
          toolCalls: [],
          replies: [],
          escalation: null,
          quote: null,
          refused: false,
          error: `unbound: ${unbound}`,
        };
      } else {
        try {
          trial = await o.agent(fixture, { suite: o.suite, trial: n, k: o.k });
        } catch (err) {
          trial = {
            fixtureId: id,
            trial: n,
            mode: o.mode,
            output: null,
            toolCalls: [],
            replies: [],
            escalation: null,
            quote: null,
            refused: false,
            error: `the agent threw: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }
      const report = gradedTrial(o.suite, fixture, trial);
      trials.push(report);
      if (o.guard) {
        const verdict = o.guard.add(report.spentPence);
        if (verdict.stop) {
          stopped = verdict.stop;
          log(`STOPPED after ${id} trial ${n}: ${verdict.stop}`);
          cases.push(caseReport(o.suite, fixture, trials));
          break outer;
        }
      }
    }
    const c = caseReport(o.suite, fixture, trials);
    cases.push(c);
    log(
      `${o.suite} ${id}: ${c.pass ? 'pass' : 'FAIL'} (${trials.filter((t) => t.pass).length}/${trials.length})`,
    );
  }
  return {
    suite: o.suite,
    k: o.k,
    mode: o.mode,
    ranAt: now().toISOString(),
    unbound,
    stopped,
    cases,
    summary: summarise(cases),
  };
}
