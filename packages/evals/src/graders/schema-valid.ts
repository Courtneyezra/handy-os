/** `schemaValid`: the output parses against the suite's zod schema (EVALS.md section 4). */
import type { ZodType } from 'zod';
import type { Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

export function schemaValid(schema: ZodType, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  if (trial.output === null || trial.output === undefined) return fail(['the run produced no output']);
  const parsed = schema.safeParse(trial.output);
  if (parsed.success) return pass(['output parses']);
  return fail(parsed.error.issues.map((i) => `output.${i.path.join('.') || '(root)'}: ${i.message}`));
}

/** The grader bound to one schema, for a suite's registry. */
export const schemaValidFor =
  (schema: ZodType) =>
  (_fixture: unknown, trial: Trial): GradeResult =>
    schemaValid(schema, trial);
