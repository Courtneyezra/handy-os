/**
 * The Promptfoo test generator: one test per fixture per trial, for pass^k. Promptfoo calls the
 * default export with the config from the suite's YAML (`{ suite }`); the trial count and the
 * subset come from the gate (gate.ts) through the environment:
 *
 *   EVALS_GATE_K        trials per case (3 in the PR gate, 5 nightly, 1 for the label self-check)
 *   EVALS_GATE_SUBSET   `pr_gate` runs only the fixtures flagged for the PR gate; `all` runs every one
 */
import { FIXTURES_DIR, loadFixtures, SUITE_NAMES, type FixtureHeader, type SuiteName } from '../fixtures';

export interface GeneratedTest {
  description: string;
  vars: { suite: SuiteName; fixtureId: string; trial: number };
  assert: Array<{ type: 'javascript'; value: string; config: { suite: SuiteName } }>;
  metadata: { suite: SuiteName; membership: string; source: string; category: string; pr_gate: boolean };
}

export function generateTests(o: {
  suite: SuiteName;
  k: number;
  subset: 'pr_gate' | 'all';
  dir?: string;
  assertPath?: string;
}): GeneratedTest[] {
  const loaded = loadFixtures(o.suite, o.dir ?? FIXTURES_DIR);
  if (loaded.problems.length) throw new Error(`fixtures/${o.suite}: ${loaded.problems.join('; ')}`);
  const fixtures = (loaded.fixtures as FixtureHeader[]).filter(
    (f) => o.subset === 'all' || f.pr_gate === true,
  );
  const tests: GeneratedTest[] = [];
  for (const f of fixtures)
    for (let trial = 1; trial <= o.k; trial++)
      tests.push({
        description: `${o.suite}/${f.id} trial ${trial}`,
        vars: { suite: o.suite, fixtureId: f.id, trial },
        assert: [
          {
            type: 'javascript',
            value: o.assertPath ?? 'file://../src/promptfoo/assert.ts',
            config: { suite: o.suite },
          },
        ],
        metadata: {
          suite: o.suite,
          membership: f.suite,
          source: f.source,
          category: f.category,
          pr_gate: f.pr_gate === true,
        },
      });
  return tests;
}

export default function tests(config: { suite?: string } = {}): GeneratedTest[] {
  const suite = String(config.suite ?? '');
  if (!(SUITE_NAMES as readonly string[]).includes(suite)) throw new Error(`tests: no suite named ${suite}`);
  const subset = process.env.EVALS_GATE_SUBSET === 'all' ? 'all' : 'pr_gate';
  return generateTests({
    suite: suite as SuiteName,
    k: Number(process.env.EVALS_GATE_K ?? 1),
    subset,
    ...(process.env.EVALS_FIXTURES_DIR ? { dir: process.env.EVALS_FIXTURES_DIR } : {}),
  });
}
