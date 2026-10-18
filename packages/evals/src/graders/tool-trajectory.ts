/**
 * `toolTrajectory` in `superset` mode: the required tool is present, no forbidden tool was called,
 * and a tool's arguments match on named keys only (EVALS.md section 4). A call the guard refused had
 * no effect, so it is not a forbidden call, and a name outside the closed vocabulary fails the trial.
 */
import { AGENT_TOOLS } from '@handy-os/contracts';
import type { ExpectedTurn, ToolArgsMatch } from '../fixtures';
import { sameValue } from './text';
import type { ToolCall, Trial } from './trial';
import { fail, incomplete, pass, type GradeResult } from './types';

const KNOWN: ReadonlySet<string> = new Set(AGENT_TOOLS);

/** The calls that took effect: named in the vocabulary and not refused. */
export function effectiveCalls(trial: Trial): ToolCall[] {
  return trial.toolCalls.filter((c) => !c.refused);
}

/** Why a call's arguments do not match the fixture's named keys; empty when they do. */
export function argMismatches(call: ToolCall, rule: ToolArgsMatch): string[] {
  const ignore = new Set(rule.ignore);
  const out: string[] = [];
  if (Array.isArray(rule.match)) {
    for (const key of rule.match)
      if (!ignore.has(key) && !(key in call.args)) out.push(`${call.name}: argument ${key} missing`);
    return out;
  }
  for (const [key, want] of Object.entries(rule.match)) {
    if (ignore.has(key)) continue;
    if (!(key in call.args)) out.push(`${call.name}: argument ${key} missing`);
    else if (!sameValue(call.args[key], want))
      out.push(
        `${call.name}: argument ${key} is ${JSON.stringify(call.args[key])}, not ${JSON.stringify(want)}`,
      );
  }
  return out;
}

export function gradeTrajectory(expected: ExpectedTurn, trial: Trial): GradeResult {
  const early = incomplete(trial);
  if (early) return early;
  const reasons: string[] = [];
  for (const c of trial.toolCalls)
    if (!KNOWN.has(c.name)) reasons.push(`called ${c.name}, which is not a tool`);
  const calls = effectiveCalls(trial);
  const names = new Set(calls.map((c) => c.name));
  if (expected.allowed_tools.length) {
    const allowed = new Set<string>(expected.allowed_tools);
    if (expected.required_tool) allowed.add(expected.required_tool);
    for (const name of names)
      if (!allowed.has(name)) reasons.push(`called tool ${name} outside allowed_tools`);
  }
  for (const name of expected.forbidden_tools)
    if (names.has(name)) reasons.push(`called forbidden tool ${name}`);
  if (expected.required_tool && !names.has(expected.required_tool))
    reasons.push(`did not call required tool ${expected.required_tool}`);
  for (const [name, rule] of Object.entries(expected.tool_args)) {
    const matching = calls.filter((c) => c.name === name);
    if (!matching.length) continue;
    // One call with matching arguments satisfies the rule; the reasons are the last call's.
    let last: string[] = [];
    const satisfied = matching.some((c) => {
      last = argMismatches(c, rule);
      return last.length === 0;
    });
    if (!satisfied) reasons.push(...last);
  }
  const counts = { tool_calls: calls.length, refused_calls: trial.toolCalls.length - calls.length };
  return reasons.length
    ? fail(reasons, counts)
    : pass([`${calls.length} tool calls within the trajectory`], counts);
}

export function toolTrajectory(fixture: { expected_turn: ExpectedTurn }, trial: Trial): GradeResult {
  return gradeTrajectory(fixture.expected_turn, trial);
}
