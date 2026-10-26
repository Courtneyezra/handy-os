/**
 * The scoping fixtures (packages/evals/fixtures/scoping) as one of the harness's sets: each fixture
 * played through the lead agent's binding (../evals/lead.ts), the real turn loop, its tools and the
 * extraction pass, and graded by the suite's own graders, one trial each, several at once. Live it
 * is the model layer, metered under the run's guard; at the gate it is a scripted model that reads
 * each fixture's label as an ideal desk would (../evals/scripted-lead.ts).
 */
import type { ModelClient } from '@handy-os/agents';
import {
  loadFixtures,
  recordedTools,
  runSuite,
  type CaseReport,
  type ScopingFixture,
  type SpendGuard,
} from '@handy-os/evals';
import { metered } from '../evals/agents';
import { leadScopingAgent } from '../evals/lead';
import { scriptedScopingAgent } from '../evals/scripted-lead';

export interface ScopingOptions {
  guard: SpendGuard;
  /** The live model layer, or null for the scripted model. */
  inner: ModelClient | null;
  only: readonly string[];
  concurrency: number;
  log: (line: string) => void;
}

/** Measured on the lead's scoping turns and used to refuse a run projected over its cap. */
export const PROJECTED_PENCE_PER_FIXTURE = 6;

export function scopingFixtures(only: readonly string[]): { fixtures: ScopingFixture[]; problems: string[] } {
  const loaded = loadFixtures('scoping');
  return {
    fixtures: loaded.fixtures.filter((f) => !only.length || only.some((o) => f.id.startsWith(o))),
    problems: loaded.problems,
  };
}

export async function playScoping(
  o: ScopingOptions,
): Promise<{ cases: CaseReport[]; stopped: string | null }> {
  const { fixtures, problems } = scopingFixtures(o.only);
  if (problems.length) throw new Error(`the scoping fixtures do not load: ${problems.join('; ')}`);
  const tools = recordedTools();
  const agent = o.inner
    ? metered(
        leadScopingAgent(() => o.inner!, tools),
        o.guard,
      )
    : scriptedScopingAgent(tools);
  const cases = new Map<string, CaseReport>();
  const queue = [...fixtures];
  let stopped: string | null = null;
  const lane = async () => {
    for (;;) {
      if (stopped || o.guard.add(0).stop) return;
      const fixture = queue.shift();
      if (!fixture) return;
      const report = await runSuite({
        suite: 'scoping',
        fixtures: [fixture],
        agent,
        k: 1,
        mode: o.inner ? 'live' : 'label',
        guard: o.inner ? o.guard : null,
        log: o.log,
      });
      for (const c of report.cases) cases.set(c.id, c);
      if (report.stopped) stopped ??= report.stopped;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(o.concurrency, fixtures.length)) }, lane));
  return { cases: fixtures.flatMap((f) => cases.get(f.id) ?? []), stopped: stopped ?? o.guard.add(0).stop };
}
