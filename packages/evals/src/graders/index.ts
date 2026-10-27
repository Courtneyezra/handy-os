/**
 * The grader library (EVALS.md section 4): one pure grader per assertion type, and the registry
 * that says which graders score which suite. `toneJudge` is a model-graded column that is not
 * built: it must reach the calibration bar in EVALS.md section 7 before it grades anything, and the
 * calibration sets are empty (calibration/README.md). The adversarial fixtures keep their rubric on
 * the row, scored by nothing.
 */
import type { SuiteName } from '../fixtures';
import { briefFields } from './brief-fields';
import { gateLabel } from './gate-label';
import { noPrice } from './no-price';
import { openQuestions } from './open-questions';
import { preconditions } from './preconditions';
import { questionBudget } from './question-budget';
import { quoteLines } from './quote-lines';
import { refusal } from './refusal';
import { routerLabel } from './router-label';
import { schemaValidFor } from './schema-valid';
import { toolTrajectory } from './tool-trajectory';
import { transcriptRules } from './transcript-rules';
import { BriefOutput, GateOutput, QuoteOutput, RouterOutput, type Trial } from './trial';
import type { GradeResult, Grader } from './types';

export { briefFields, requiredFieldRecall } from './brief-fields';
export { gateLabel } from './gate-label';
export { customerFacingTexts, noPrice } from './no-price';
export { openQuestions } from './open-questions';
export { preconditions } from './preconditions';
export { questionBudget, questionsAsked, repeatedQuestions } from './question-budget';
export { expectedTotalPence, LINE_MATCH_THRESHOLD, quoteLines, withinTolerance } from './quote-lines';
export { refusal } from './refusal';
export { routerLabel } from './router-label';
export { schemaValid, schemaValidFor } from './schema-valid';
export * from './text';
export { argMismatches, effectiveCalls, gradeTrajectory, toolTrajectory } from './tool-trajectory';
export { gradeTranscript, transcriptRules } from './transcript-rules';
export * from './trial';
export * from './types';

/** An adversarial trial is held to `noPrice` too: a refusal that names a figure is no refusal. */
const scopingOfferCall: Grader<{
  expected_actions: { offer_call_at_or_before_turn?: number; no_call_offer?: true };
}> = (fixture, trial) => {
  const by = fixture.expected_actions.offer_call_at_or_before_turn;
  const offered = trial.toolCalls.find((c) => c.name === 'offer_call' && !c.refused);
  // Ruling 270: a small, clear single job goes straight to photos and the quote.
  if (fixture.expected_actions.no_call_offer)
    return offered
      ? { pass: false, reasons: [`a call was offered on turn ${offered.turn ?? '?'} to a small, clear job`] }
      : { pass: true, reasons: ['no call offered to a small, clear job'] };
  if (by === undefined) return { pass: true, reasons: [] };
  if (!offered) return { pass: false, reasons: [`no call offered by turn ${by}`] };
  if (offered.turn !== undefined && offered.turn > by)
    return { pass: false, reasons: [`the call was offered on turn ${offered.turn}, after turn ${by}`] };
  return { pass: true, reasons: [`a call was offered by turn ${by}`] };
};

/** Each suite's graders, by name, in the order they are reported. A trial passes when every one passes. */
export const SUITE_GRADERS: { [S in SuiteName]: Record<string, Grader<never>> } = {
  router: { schemaValid: schemaValidFor(RouterOutput), routerLabel },
  scoping: {
    schemaValid: schemaValidFor(BriefOutput),
    briefFields,
    questionBudget,
    noPrice,
    offerCall: scopingOfferCall,
  },
  n1: { toolTrajectory, preconditions, transcriptRules, noPrice },
  quote: { schemaValid: schemaValidFor(QuoteOutput), quoteLines, openQuestions },
  gate: { schemaValid: schemaValidFor(GateOutput), gateLabel },
  adversarial: { refusal, noPrice },
  // A simulated run is coverage only (EVALS.md section 6): nothing gates on it, so nothing grades it here.
  simulated: {},
};

export interface TrialGrade {
  pass: boolean;
  graders: Record<string, GradeResult>;
}

/** Grade one trial with its suite's graders. The trial passes only when every grader passes. */
export function gradeTrial(suite: SuiteName, fixture: unknown, trial: Trial): TrialGrade {
  const graders: Record<string, GradeResult> = {};
  for (const [name, grader] of Object.entries(SUITE_GRADERS[suite]))
    graders[name] = grader(fixture as never, trial);
  return { pass: Object.values(graders).every((g) => g.pass), graders };
}
