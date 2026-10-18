/**
 * The Promptfoo provider for the PR gate (EVALS.md section 6; TECHNICAL-DECISIONS.md decision 21).
 * Promptfoo loads this file by path from each suite's config under promptfoo/. One "call" is one
 * trial of one fixture: the prompt is the fixture's id, and the variables say the suite and the
 * trial number. The provider answers with the trial as JSON, and the assertion (assert.ts) grades it.
 *
 * Two modes, chosen by the gate (gate.ts) through `EVALS_GATE_MODE`:
 *   label   the fixture's own expectation played as a trial: the self-check that every fixture's
 *           label passes its graders. No model, no spend. What CI runs with no credential.
 *   live    the bound agent, under one spend guard for the whole run, against the recorded tools.
 *           A suite with no agent bound answers every trial with `unbound`.
 */
import path from 'node:path';
import { bindAgents, DEFAULT_AGENT_MODULE, type BoundAgents } from '../binding';
import { FIXTURES_DIR, loadFixtures, SUITE_NAMES, type FixtureOf, type SuiteName } from '../fixtures';
import { beginGuard, noSpendFlags } from '../guarded-run';
import { emptyTrial, type Trial } from '../graders';
import { labelTrial } from '../label-trial';
import { recordedTools } from '../recorded-tools';
import type { SpendGuard } from '../spend-guard';
import { UNBOUND } from '../suite';

type Mode = 'label' | 'live';

interface Live {
  guard: SpendGuard;
  agents: BoundAgents;
  stopped: string | null;
}

let live: Promise<Live> | null = null;

function modeFromEnv(): Mode {
  const mode = process.env.EVALS_GATE_MODE ?? 'label';
  if (mode !== 'label' && mode !== 'live') throw new Error(`EVALS_GATE_MODE is ${mode}; label or live`);
  return mode;
}

async function startLive(): Promise<Live> {
  const k = Number(process.env.EVALS_GATE_K ?? 3);
  const cases = Number(process.env.EVALS_GATE_CASES ?? 0);
  const guard = beginGuard({
    runId: `gate-${Date.now()}`,
    kind: 'pr-gate',
    // Tens of cases at a few pence a trial; the cap is never the reason a gate fails (EVALS.md section 6).
    projectedPence: Math.max(1, cases) * k * 5,
    flags: noSpendFlags(),
    log: (line) => console.error(line),
  });
  if (!guard) throw new Error('the spend guard refused the run');
  const modulePath = path.resolve(process.cwd(), process.env.EVALS_AGENT_MODULE ?? DEFAULT_AGENT_MODULE);
  const agents = await bindAgents(modulePath, {
    tools: recordedTools(),
    guard,
    log: (line) => console.error(line),
  });
  return { guard, agents, stopped: null };
}

const fixturesBySuite = new Map<SuiteName, Map<string, FixtureOf<SuiteName>>>();
function fixtureFor(suite: SuiteName, id: string): FixtureOf<SuiteName> {
  let index = fixturesBySuite.get(suite);
  if (!index) {
    const loaded = loadFixtures(suite, process.env.EVALS_FIXTURES_DIR ?? FIXTURES_DIR);
    if (loaded.problems.length) throw new Error(`fixtures/${suite}: ${loaded.problems.join('; ')}`);
    index = new Map(loaded.fixtures.map((f) => [f.id, f]));
    fixturesBySuite.set(suite, index);
  }
  const fixture = index.get(id);
  if (!fixture) throw new Error(`fixtures/${suite}: no fixture ${id}`);
  return fixture;
}

export async function playTrial(suite: SuiteName, id: string, trial: number, mode: Mode): Promise<Trial> {
  const fixture = fixtureFor(suite, id);
  if (mode === 'label') return labelTrial(suite, fixture, trial);
  live ??= startLive();
  const run = await live;
  if (run.stopped) return { ...emptyTrial(id, 'live', trial), error: `stopped: ${run.stopped}` };
  const agent = run.agents[suite] as
    | ((f: FixtureOf<SuiteName>, c: { suite: SuiteName; trial: number; k: number }) => Promise<Trial> | Trial)
    | undefined;
  if (!agent) return { ...emptyTrial(id, 'live', trial), error: `unbound: ${UNBOUND[suite]}` };
  let played: Trial;
  try {
    played = await agent(fixture, { suite, trial, k: Number(process.env.EVALS_GATE_K ?? 3) });
  } catch (err) {
    played = {
      ...emptyTrial(id, 'live', trial),
      error: `the agent threw: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const verdict = run.guard.add(played.spentPence ?? 0);
  if (verdict.stop) {
    run.stopped = verdict.stop;
    return { ...played, error: `stopped: ${verdict.stop}` };
  }
  return played;
}

export default class HandyAgentProvider {
  constructor(private readonly options: { config?: { suite?: string } } = {}) {}

  id(): string {
    return `handy-agent:${modeFromEnv()}`;
  }

  async callApi(prompt: string, context?: { vars?: Record<string, unknown> }) {
    const vars = context?.vars ?? {};
    const suite = String(vars.suite ?? this.options.config?.suite ?? '');
    if (!(SUITE_NAMES as readonly string[]).includes(suite)) return { error: `no suite named ${suite}` };
    const id = String(vars.fixtureId ?? prompt).trim();
    const trial = Number(vars.trial ?? 1);
    try {
      const played = await playTrial(suite as SuiteName, id, trial, modeFromEnv());
      return { output: JSON.stringify(played) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  async cleanup(): Promise<void> {
    if (!live) return;
    const run = await live;
    run.guard.finish(run.stopped ? `stopped: ${run.stopped}` : 'complete');
  }
}
