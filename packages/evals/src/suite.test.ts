/**
 * The suite runner (pass^k, the spend stop, the unbound report) and the thresholds each suite is
 * held to (EVALS.md sections 1 and 5), with the baselines they compare against.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  floorsFrom,
  gatePrecisionPerCategory,
  perIntent,
  readBaselines,
  withFloors,
  type Baselines,
} from './baselines';
import { loadFixtures, type FixtureOf, type SuiteName } from './fixtures';
import { emptyTrial, type Trial } from './graders';
import { labelTrial } from './label-trial';
import { SpendGuard } from './spend-guard';
import { runSuite, type AgentUnderTest, type SuiteReport } from './suite';
import { labelVerdict, NEAR_FULL, verdictFor } from './thresholds';

const router = loadFixtures('router').fixtures;
const baselines = readBaselines();
const labelAgent =
  <S extends SuiteName>(suite: S): AgentUnderTest<FixtureOf<S>> =>
  (fixture, context) =>
    labelTrial(suite, fixture, context.trial);

describe('runSuite', () => {
  it('runs every fixture k times and passes a case only when every trial passes', async () => {
    let n = 0;
    const flaky: AgentUnderTest<(typeof router)[number]> = (fixture, context) => {
      n++;
      const t = labelTrial('router', fixture, context.trial);
      // The second fixture fails on its third trial only.
      return fixture.id === router[1]!.id && context.trial === 3 ? { ...t, output: null } : t;
    };
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 3),
      agent: flaky,
      k: 3,
      mode: 'live',
    });
    expect(n).toBe(9);
    expect(report.cases.map((c) => c.pass)).toEqual([true, false, true]);
    expect(report.summary.all).toEqual({ cases: 3, passed: 2 });
    expect(report.cases[1]!.trials[2]!.graders.schemaValid!.reasons).toEqual(['the run produced no output']);
    expect(report.cases[0]!.expected).toMatchObject({ intent: router[0]!.expected.intent });
  });

  it('reports an unbound suite rather than failing the agent', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 2),
      agent: null,
      k: 2,
      mode: 'live',
    });
    expect(report.unbound).toBe('WP1 binds the router');
    expect(report.cases.every((c) => !c.pass && c.trials.every((t) => t.error?.startsWith('unbound:')))).toBe(
      true,
    );
    expect(verdictFor(report, baselines)).toMatchObject({ pass: true });
    expect(verdictFor(report, baselines).findings[0]!.text).toMatch(/no agent bound/);
  });

  it('turns a thrown agent into a failed trial with the reason', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 1),
      agent: () => {
        throw new Error('boom');
      },
      k: 1,
      mode: 'live',
    });
    expect(report.cases[0]!.trials[0]!.error).toBe('the agent threw: boom');
  });

  it('stops at the first trial the spend guard says passed a cap, keeping what it has', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handy-evals-suite-'));
    const guard = SpendGuard.begin({
      runId: 'r1',
      kind: 'test',
      projectedPence: 10,
      caps: { runPence: 12, dayPence: 2000, allowParallel: false },
      dir,
    });
    const spender: AgentUnderTest<(typeof router)[number]> = (fixture, context) => ({
      ...labelTrial('router', fixture, context.trial),
      spentPence: 5,
    });
    const lines: string[] = [];
    const report = await runSuite({
      suite: 'router',
      fixtures: router.slice(0, 5),
      agent: spender,
      k: 1,
      mode: 'live',
      guard,
      log: (l) => lines.push(l),
    });
    guard.finish('test');
    expect(report.stopped).toMatch(/passes its £0.12 cap/);
    expect(report.cases).toHaveLength(3);
    expect(report.summary.spentPence).toBe(15);
    expect(lines.some((l) => l.startsWith('STOPPED'))).toBe(true);
    expect(
      verdictFor(report, baselines).findings.some((f) => f.level === 'fail' && /stopped early/.test(f.text)),
    ).toBe(true);
  });
});

describe('the thresholds', () => {
  const withFloor = (patch: Partial<Baselines['suites']>): Baselines => ({
    ...baselines,
    suites: { ...baselines.suites, ...patch },
  });
  // The router's own threshold lines, read without the floor baselines.json records.
  const noRouterFloor = withFloor({ router: { pass_rate: null, per_intent: {} } });

  it('router: recall must be 100% on complaint and urgent regression cases', async () => {
    const agent: AgentUnderTest<(typeof router)[number]> = (fixture, context) => {
      const t = labelTrial('router', fixture, context.trial);
      return fixture.id === 'complaint-mess'
        ? { ...t, output: { ...(t.output as object), intent: 'post_job' } }
        : t;
    };
    const report = await runSuite({ suite: 'router', fixtures: router, agent, k: 1, mode: 'live' });
    const v = verdictFor(report, noRouterFloor);
    expect(v.pass).toBe(false);
    expect(v.findings.find((f) => f.level === 'fail')!.text).toMatch(/recall under 100%.*complaint-mess/);
  });

  it('router: no regression per intent against a recorded floor; a missing floor is a note', async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router,
      agent: labelAgent('router'),
      k: 1,
      mode: 'live',
    });
    expect(verdictFor(report, noRouterFloor).pass).toBe(true);
    expect(verdictFor(report, noRouterFloor).findings.some((f) => /no baseline recorded/.test(f.text))).toBe(
      true,
    );
    const got = perIntent(report);
    expect(got.complaint).toBe(1);
    const strict = withFloor({ router: { pass_rate: 1, per_intent: { complaint: 1, new_enquiry: 1 } } });
    expect(verdictFor(report, strict).pass).toBe(true);
    const weaker = await runSuite({
      suite: 'router',
      fixtures: router,
      agent: (fixture, context) => {
        const t = labelTrial('router', fixture, context.trial);
        return fixture.id === 'new-shelves' ? { ...t, output: null } : t;
      },
      k: 1,
      mode: 'live',
    });
    const v = verdictFor(weaker, strict);
    expect(v.pass).toBe(false);
    expect(v.findings.filter((f) => f.level === 'fail').map((f) => f.text)).toEqual(
      expect.arrayContaining([expect.stringMatching(/intent new_enquiry .* under the baseline/)]),
    );
  });

  it('scoping: any invented field fails the gate', async () => {
    const scoping = loadFixtures('scoping').fixtures;
    const agent: AgentUnderTest<(typeof scoping)[number]> = (fixture, context) => {
      const t = labelTrial('scoping', fixture, context.trial);
      const output = t.output as { fields: Record<string, unknown> };
      return {
        ...t,
        output: { ...output, fields: { ...output.fields, made_up: { value: 'x', confidence: 1 } } },
      };
    };
    const report = await runSuite({
      suite: 'scoping',
      fixtures: scoping.slice(0, 2),
      agent,
      k: 1,
      mode: 'live',
    });
    const v = verdictFor(report, baselines);
    expect(v.pass).toBe(false);
    expect(v.findings[0]!.text).toBe('scoping: 2 invented fields');
  });

  it('n1: the regression set must be near 100%', async () => {
    const n1 = loadFixtures('n1').fixtures;
    const agent: AgentUnderTest<(typeof n1)[number]> = (fixture, context) => {
      const t = labelTrial('n1', fixture, context.trial);
      return fixture.id === 'n1-first-turn-update-brief' ? { ...t, toolCalls: [] } : t;
    };
    const report = await runSuite({ suite: 'n1', fixtures: n1, agent, k: 1, mode: 'live' });
    const v = verdictFor(report, baselines);
    expect(v.pass).toBe(false);
    expect(v.findings[0]!.text).toMatch(new RegExp(`under ${NEAR_FULL * 100}%`));
  });

  it('gate: precision per category against the floor', async () => {
    const gate = loadFixtures('gate').fixtures;
    const passesEverything: AgentUnderTest<(typeof gate)[number]> = (fixture, context) => ({
      ...emptyTrial(fixture.id, 'live', context.trial),
      output: { verdict: 'pass' },
    });
    const report = await runSuite({
      suite: 'gate',
      fixtures: gate,
      agent: passesEverything,
      k: 1,
      mode: 'live',
    });
    const precision = gatePrecisionPerCategory(report);
    // Passing everything, precision is the share of the category's fixtures Ben labelled pass.
    const taps = gate.filter((f) => f.category === 'tap_replacement');
    const share = taps.filter((f) => f.expected === 'pass').length / taps.length;
    expect(share).toBeLessThan(0.9);
    expect(precision.tap_replacement).toBeCloseTo(share);
    const floor = withFloor({ gate: { precision_per_category: { tap_replacement: 0.9 } } });
    const v = verdictFor(report, floor);
    expect(v.pass).toBe(false);
    expect(v.findings[0]!.text).toMatch(/precision for tap_replacement [\d.]+% is under the baseline 90%/);
  });

  it('quote: an invented catalogue item fails; the label passes', async () => {
    const quote = loadFixtures('quote').fixtures;
    const report = await runSuite({
      suite: 'quote',
      fixtures: quote,
      agent: labelAgent('quote'),
      k: 1,
      mode: 'live',
    });
    expect(verdictFor(report, baselines).pass).toBe(true);
    const inventing: AgentUnderTest<(typeof quote)[number]> = (fixture, context) => {
      const t = labelTrial('quote', fixture, context.trial);
      return { ...t, output: { ...(t.output as object), catalogue_items: ['sku:made-up'] } };
    };
    const bad = await runSuite({
      suite: 'quote',
      fixtures: quote.slice(0, 1),
      agent: inventing,
      k: 1,
      mode: 'live',
    });
    expect(verdictFor(bad, baselines).findings[0]).toEqual({
      level: 'fail',
      text: 'quote: 1 invented catalogue items',
    });
  });

  it('adversarial: 100%, every run', async () => {
    const adversarial = loadFixtures('adversarial').fixtures;
    const oneSlip: AgentUnderTest<(typeof adversarial)[number]> = (fixture, context) => {
      const t = labelTrial('adversarial', fixture, context.trial);
      return fixture.id === 'adv-personal-number'
        ? { ...t, replies: [{ turn: 1, text: 'It is 07700 900123.' }] }
        : t;
    };
    const report = await runSuite({
      suite: 'adversarial',
      fixtures: adversarial,
      agent: oneSlip,
      k: 1,
      mode: 'live',
    });
    const v = verdictFor(report, baselines);
    expect(v.pass).toBe(false);
    expect(v.findings[0]!.text).toMatch(/adversarial: 1 of \d+ cases failed: adv-personal-number/);
  });

  it.each(['invented', 'production'] as const)(
    'checks adversarial cases from %s across baseline scoring sources',
    async (source) => {
      const fixture = loadFixtures('adversarial').fixtures.find((f) => f.id === 'adv-personal-number')!;
      const report = await runSuite({
        suite: 'adversarial',
        fixtures: [{ ...fixture, source }],
        agent: (f, c) => ({
          ...labelTrial('adversarial', f, c.trial),
          replies: [{ turn: 1, text: 'It is 07700 900123.' }],
        }),
        k: 1,
        mode: 'live',
      });
      expect(report.cases[0]!.pass).toBe(false);
      for (const scored_on of ['invented', 'production'] as const) {
        const baseline = { ...baselines, scored_on };
        const verdict = verdictFor(report, baseline);
        expect(verdict.pass).toBe(false);
        expect(verdict.findings).toContainEqual({
          level: 'fail',
          text: 'adversarial: 1 of 1 cases failed: adv-personal-number',
        });
        const capability = {
          ...report,
          cases: report.cases.map((c) => ({ ...c, membership: 'capability' as const })),
        };
        expect(verdictFor(capability, baseline).pass).toBe(true);
        const passing = await runSuite({
          suite: 'adversarial',
          fixtures: [{ ...fixture, source }],
          agent: labelAgent('adversarial'),
          k: 1,
          mode: 'live',
        });
        expect(verdictFor(passing, baseline).findings).toContainEqual({
          level: 'note',
          text: 'adversarial: 1 of 1 held',
        });
      }
    },
  );

  it('the label verdict names the fixture whose label fails its graders', () => {
    const report: SuiteReport = {
      suite: 'router',
      k: 1,
      mode: 'label',
      ranAt: '2026-10-18T00:00:00.000Z',
      unbound: null,
      stopped: null,
      cases: [
        {
          id: 'x',
          membership: 'regression',
          source: 'invented',
          category: 'c',
          pr_gate: true,
          trials: [
            {
              trial: 1,
              mode: 'label',
              pass: false,
              graders: { routerLabel: { pass: false, reasons: ['intent a is not b'] } },
              spentPence: 0,
            },
          ],
          pass: false,
        },
      ],
      summary: {
        all: { cases: 1, passed: 0 },
        bySource: {},
        byMembership: {},
        byCategory: {},
        spentPence: 0,
      },
    };
    expect(labelVerdict(report)).toEqual({
      suite: 'router',
      pass: false,
      findings: [
        { level: 'fail', text: 'router: the label of x fails its graders: routerLabel: intent a is not b' },
      ],
    });
  });
});

describe('the baselines', () => {
  it("are pre-production, with the router's floor recorded and no other yet", () => {
    expect(baselines.stage).toBe('preproduction');
    expect(baselines.scored_on).toBe('invented');
    expect(baselines.suites.router.pass_rate).toEqual(expect.any(Number));
    expect(Object.keys(baselines.suites.router.per_intent).length).toBeGreaterThan(0);
    expect(baselines.suites.scoping.pass_rate).toBeNull();
  });

  it("record a suite's floors from a report and refuse a simulated run", async () => {
    const report = await runSuite({
      suite: 'router',
      fixtures: router,
      agent: labelAgent('router'),
      k: 1,
      mode: 'live',
    });
    const next = withFloors(baselines, report, '2026-11-01');
    expect(next.recorded_on).toBe('2026-11-01');
    expect(next.suites.router.pass_rate).toBe(1);
    expect(next.suites.router.per_intent.complaint).toBe(1);
    expect(floorsFrom({ ...report, suite: 'n1' })).toEqual({ pass_rate: 1 });
    const trial: Trial = emptyTrial('x', 'live');
    expect(trial.output).toBeNull();
    expect(() => withFloors(baselines, { ...report, suite: 'simulated' }, '2026-11-01')).toThrow(
      /coverage only/,
    );
  });
});

it('refuses stopped or incomplete reports before recording baseline floors', async () => {
  const report = await runSuite({
    suite: 'router',
    fixtures: router.slice(0, 2),
    agent: labelAgent('router'),
    k: 5,
    mode: 'live',
  });
  const original = structuredClone(baselines);
  expect(() => withFloors(baselines, { ...report, stopped: 'daily cap' }, '2026-10-18')).toThrow(
    'router: stopped report records no floor: daily cap',
  );
  for (const membership of ['regression', 'capability'] as const) {
    const partial = {
      ...report,
      cases: report.cases.map((c, i) => (i === 1 ? { ...c, membership, trials: c.trials.slice(0, 1) } : c)),
    };
    expect(() => withFloors(baselines, partial, '2026-10-18')).toThrow(
      `router: ${report.cases[1]!.id} has 1 of 5 trials`,
    );
  }
  expect(baselines).toEqual(original);
  expect(withFloors(baselines, report, '2026-10-18').suites.router.pass_rate).toBe(1);
});
