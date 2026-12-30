/**
 * The golden conversations as one of the harness's sets: every scenario played through the
 * production desk path (../conversations/run.ts), several at once, each on its own databases and
 * its own client over the run's one spend guard. Against the scripted models each scenario has its
 * own scripted desk, so concurrent scenarios never read each other's turn.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelClient } from '@handy-os/agents';
import type { SpendGuard } from '@handy-os/evals';
import { scriptedClient } from '../conversations/fake';
import type { Play } from '../conversations/harness';
import { markdown, type RunReport } from '../conversations/report';
import { outsideGate, runScenario, tally, type ScenarioResult } from '../conversations/run';
import { loadScenarios, SCENARIOS_DIR, type Scenario } from '../conversations/scenario';
import { guardedClient, type CallRecord } from '../conversations/spend';

export interface GoldenOptions {
  runId: string;
  guard: SpendGuard;
  /** The live model layer, or null for the scripted models. */
  inner: ModelClient | null;
  only: readonly string[];
  dir?: string;
  concurrency: number;
  /** Where report.json, report.md and calls.json are written. */
  out: string;
  capPence: number;
  open: Set<Play>;
  log: (line: string) => void;
  /** Plays of each scenario; it passes only when every play passes. Default 1. */
  repeat?: number;
}

/** The scenarios to play, and the files that did not read as one. */
export const goldenScenarios = (only: readonly string[], dir = SCENARIOS_DIR) =>
  loadScenarios(dir, [...only]);

export async function playGolden(
  o: GoldenOptions,
): Promise<{ report: RunReport; results: ScenarioResult[] }> {
  const loaded = goldenScenarios(o.only, o.dir);
  const report: RunReport = {
    runId: o.runId,
    mode: o.inner ? 'live' : 'fake',
    startedAt: new Date().toISOString(),
    endedAt: null,
    status: 'running',
    error: null,
    capPence: o.capPence,
    spentPence: 0,
    scenarios: [],
  };
  const calls: (CallRecord & { scenario: string })[] = [];
  const results = new Map<string, ScenarioResult>();
  const order = loaded.map((s) => s.id);
  const save = () => {
    report.spentPence = calls.reduce((sum, call) => sum + (call.costPence ?? 0), 0);
    report.scenarios = order.flatMap((id) => results.get(id) ?? []);
    writeFileSync(join(o.out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    writeFileSync(join(o.out, 'report.md'), markdown(report));
    writeFileSync(join(o.out, 'calls.json'), JSON.stringify(calls, null, 2) + '\n');
  };
  for (const s of loaded)
    if ('invalid' in s)
      results.set(s.id, {
        id: s.id,
        title: s.id,
        status: 'invalid',
        reason: s.invalid,
        paths: [],
        checks: { passed: 0, total: 0 },
        judge: { mean: null, min: null },
        tiers: tally([]),
        spentPence: 0,
      });
  const queue = loaded.filter((s): s is Scenario => !('invalid' in s));
  let stoppedBy: string | null = null;
  const playOnce = async (s: Scenario) => {
    const scripted = o.inner ? null : scriptedClient(s);
    let spent = 0;
    // What the lead's tools were refused, for the turn that is playing (gap D of the batch 4 re-play).
    const refused: string[] = [];
    const client = guardedClient(scripted?.client ?? o.inner!, o.guard, (record) => {
      spent += record.costPence ?? 0;
      refused.push(...(record.trace?.refused ?? []));
      calls.push({ scenario: s.id, ...record });
    });
    let mine: Play | null = null;
    const result = await runScenario(s, {
      client,
      spentPence: () => spent,
      beforeTurn: scripted?.beforeTurn,
      refusals: () => refused.splice(0),
      onPlay: (play) => {
        if (mine) o.open.delete(mine);
        mine = play;
        if (play) o.open.add(play);
      },
      log: o.log,
      judgeNotes: !!o.inner,
    });
    // A call the gateway refused, billing nothing, stops this scenario alone (`haltsRun`).
    if (result.status === 'spend_stopped' && client.haltsRun())
      stoppedBy ??= result.reason ?? 'the spend guard';
    return result;
  };
  const playOne = async (s: Scenario) => {
    const plays = Math.max(1, o.repeat ?? 1);
    const played: ScenarioResult[] = [];
    for (let k = 0; k < plays; k++) {
      const one = await playOnce(s);
      played.push(one);
      // A scenario outside the gate or stopped by the spend guard is not played again.
      if (outsideGate(one.status) || one.status === 'spend_stopped' || stoppedBy) break;
    }
    let result = played[0]!;
    if (plays > 1) {
      const passed = played.filter((r) => r.status === 'passed').length;
      const worst = played.find((r) => r.status !== 'passed') ?? result;
      result = {
        ...worst,
        spentPence: played.reduce((sum, r) => sum + r.spentPence, 0),
        repeat: { plays, passed },
      };
      if (passed < plays && result.status === 'passed') result.status = 'incomplete';
      if (passed < plays) result.reason ??= `passed ${passed} of ${plays} plays`;
    }
    results.set(s.id, result);
    save();
    o.log(
      `${s.id}: ${result.status} (${result.checks.passed}/${result.checks.total} checks${result.repeat ? `, ${result.repeat.passed}/${result.repeat.plays} plays` : ''})`,
    );
  };
  const lane = async () => {
    for (;;) {
      if (stoppedBy || o.guard.add(0).stop) return;
      const s = queue.shift();
      if (!s) return;
      await playOne(s);
    }
  };
  save();
  try {
    const lanes = await Promise.allSettled(
      Array.from({ length: Math.max(1, Math.min(o.concurrency, queue.length)) }, lane),
    );
    const rejected = lanes.find((lane) => lane.status === 'rejected');
    if (rejected?.status === 'rejected') throw rejected.reason;
    const all = order.flatMap((id) => results.get(id) ?? []);
    report.status =
      (stoppedBy ?? o.guard.add(0).stop)
        ? 'spend_stopped'
        : all.every((s) => s.status === 'passed' || outsideGate(s.status))
          ? 'passed'
          : 'failed';
  } catch (error) {
    report.status = 'failed';
    report.error = error instanceof Error ? error.message : String(error);
  } finally {
    report.endedAt = new Date().toISOString();
    save();
  }
  return { report, results: report.scenarios };
}
