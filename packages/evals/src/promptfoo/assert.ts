/**
 * The Promptfoo assertion: the suite's code graders over the trial the provider answered with.
 * Returns pass or fail with the whole grade as the reason, as JSON, so the gate (gate.ts) can read
 * every grader's verdict back out of Promptfoo's JSON report. No model grades anything here
 * (EVALS.md section 6: judges are not run in the PR gate).
 */
import { FIXTURES_DIR, loadFixtures, SUITE_NAMES, type FixtureOf, type SuiteName } from '../fixtures';
import { gradeTrial, type Trial, type TrialGrade } from '../graders';

export interface AssertOutcome {
  pass: boolean;
  score: number;
  reason: string;
}

const fixtures = new Map<SuiteName, Map<string, FixtureOf<SuiteName>>>();
function fixtureFor(suite: SuiteName, id: string): FixtureOf<SuiteName> | undefined {
  let index = fixtures.get(suite);
  if (!index) {
    const loaded = loadFixtures(suite, process.env.EVALS_FIXTURES_DIR ?? FIXTURES_DIR);
    index = new Map(loaded.fixtures.map((f) => [f.id, f]));
    fixtures.set(suite, index);
  }
  return index.get(id);
}

/** The grade as the reason, so a report reader finds it whole. */
export function reasonFor(grade: TrialGrade): string {
  return JSON.stringify(grade);
}

export function gradeOutput(output: unknown, vars: Record<string, unknown>): AssertOutcome {
  const suite = String(vars.suite ?? '');
  if (!(SUITE_NAMES as readonly string[]).includes(suite))
    return { pass: false, score: 0, reason: `no suite named ${suite}` };
  const fixture = fixtureFor(suite as SuiteName, String(vars.fixtureId ?? ''));
  if (!fixture) return { pass: false, score: 0, reason: `no fixture ${String(vars.fixtureId)} in ${suite}` };
  let trial: Trial;
  try {
    trial = (typeof output === 'string' ? JSON.parse(output) : output) as Trial;
  } catch {
    return { pass: false, score: 0, reason: 'the provider answered with something that is not a trial' };
  }
  const grade = gradeTrial(suite as SuiteName, fixture, trial);
  return { pass: grade.pass, score: grade.pass ? 1 : 0, reason: reasonFor(grade) };
}

export default function assertTrial(
  output: unknown,
  context: { vars?: Record<string, unknown> },
): AssertOutcome {
  return gradeOutput(output, context.vars ?? {});
}
