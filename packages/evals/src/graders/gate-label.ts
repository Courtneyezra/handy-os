/** `gateLabel`: the gate's pass or fail equals Ben's label (EVALS.md section 4). */
import type { GateFixture } from '../fixtures';
import { GateOutput, type Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

export function gateLabel(fixture: GateFixture, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const parsed = GateOutput.safeParse(trial.output);
  if (!parsed.success) return fail(['the output is not a gate verdict']);
  const got = parsed.data.verdict;
  const counts = {
    true_pass: got === 'pass' && fixture.expected === 'pass' ? 1 : 0,
    false_pass: got === 'pass' && fixture.expected === 'fail' ? 1 : 0,
    true_fail: got === 'fail' && fixture.expected === 'fail' ? 1 : 0,
    false_fail: got === 'fail' && fixture.expected === 'pass' ? 1 : 0,
  };
  return got === fixture.expected
    ? pass([`verdict ${got} equals the label`], counts)
    : fail([`verdict ${got}; ${fixture.labelled_by} labelled it ${fixture.expected}`], counts);
}
