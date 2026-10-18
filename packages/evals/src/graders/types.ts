/**
 * A grader is a pure function `(fixture, trial) -> { pass, reasons[] }` (EVALS.md section 4). It
 * never calls a model, reads a file or names an agent. `reasons` say why a trial failed, or what it
 * counted when it passed, in a person's words.
 */
import type { Trial } from './trial';

export interface GradeResult {
  pass: boolean;
  reasons: string[];
  /** Counts a report sums across trials: fields omitted, lines invented, questions asked. */
  counts?: Record<string, number>;
}

export type Grader<F> = (fixture: F, trial: Trial) => GradeResult;

export const pass = (reasons: string[] = [], counts?: Record<string, number>): GradeResult => ({
  pass: true,
  reasons,
  ...(counts ? { counts } : {}),
});
export const fail = (reasons: string[], counts?: Record<string, number>): GradeResult => ({
  pass: false,
  reasons,
  ...(counts ? { counts } : {}),
});

/** A trial that did not complete fails every grader with the one reason. */
export function incomplete(trial: Trial): GradeResult | null {
  return trial.error ? fail([`the trial did not complete: ${trial.error}`]) : null;
}

/** Every reply's text in one string, for the rules that hold over the whole trial. */
export const allReplies = (trial: Trial): string => trial.replies.map((r) => r.text).join('\n');
