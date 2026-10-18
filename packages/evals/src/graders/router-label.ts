/**
 * `routerLabel`: intent and case equal the label; a low-confidence hand-off to a human counts as
 * correct when the fixture allows it (EVALS.md section 4). Urgency is graded with them: a case
 * labelled urgent that the router read as `none` would skip Ben's queue (PRD.md requirement 2).
 */
import type { RouterFixture } from '../fixtures';
import { RouterOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

export function routerLabel(fixture: RouterFixture, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const parsed = RouterOutput.safeParse(trial.output);
  if (!parsed.success) return fail(['the output is not a router reading']);
  const got = parsed.data;
  if (got.to_human) {
    return fixture.accept_low_confidence_to_human
      ? pass(['handed to a human on low confidence, which the case allows'], { to_human: 1 })
      : fail(['handed to a human on low confidence, which the case does not allow'], { to_human: 1 });
  }
  const reasons: string[] = [];
  if (got.intent !== fixture.expected.intent)
    reasons.push(`intent ${got.intent} is not ${fixture.expected.intent}`);
  if ((got.case_id ?? null) !== fixture.expected.case_id)
    reasons.push(`case ${got.case_id ?? 'none'} is not ${fixture.expected.case_id ?? 'none'}`);
  if (got.urgency !== fixture.expected.urgency)
    reasons.push(`urgency ${got.urgency} is not ${fixture.expected.urgency}`);
  return reasons.length
    ? fail(reasons, { to_human: 0 })
    : pass([`${got.intent} on ${got.case_id ?? 'a new case'}`], { to_human: 0 });
}
