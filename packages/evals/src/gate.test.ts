/** The PR gate's flags, its reading of Promptfoo's report, and its Promptfoo pieces (provider, tests, assertion) without Promptfoo. */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as binding from './binding';
import { readBaselines } from './baselines';
import { verdictFor } from './thresholds';
import { loadFixtures } from './fixtures';
import { parseFlags, promptfooEnv, reportFromPromptfoo, resultsOf } from './gate';
import { labelTrial } from './label-trial';
import { gradeOutput, reasonFor } from './promptfoo/assert';
import HandyAgentProvider, { playTrial } from './promptfoo/provider';
import { generateTests } from './promptfoo/tests';
import { gradeTrial } from './graders';

const router = loadFixtures('router').fixtures;

describe('parseFlags', () => {
  it('defaults to label mode with no credential and live with one', () => {
    expect(parseFlags([], {})).toMatchObject({ mode: 'label', k: 1, subset: 'pr_gate', requireBound: false });
    expect(parseFlags([], { OPENROUTER_API_KEY: 'x' })).toMatchObject({ mode: 'live', k: 3 });
    // The direct key alone is no credential for the gateway; it is on a process that opted out.
    expect(parseFlags([], { ANTHROPIC_API_KEY: 'x' })).toMatchObject({ mode: 'label' });
    expect(parseFlags([], { ANTHROPIC_API_KEY: 'x', HANDY_MODELS_DIRECT: '1' })).toMatchObject({
      mode: 'live',
    });
    expect(
      parseFlags(
        ['--mode', 'label', '--suite', 'router', '--k', '2', '--subset', 'all', '--require-bound'],
        {},
      ),
    ).toMatchObject({
      mode: 'label',
      suites: ['router'],
      k: 2,
      subset: 'all',
      requireBound: true,
    });
  });

  it('refuses a suite, mode or k it does not know', () => {
    expect(() => parseFlags(['--suite', 'simulated'], {})).toThrow(/--suite is one of/);
    expect(() => parseFlags(['--mode', 'recorded'], {})).toThrow(/label or live/);
    expect(() => parseFlags(['--k', '0'], {})).toThrow(/at least 1/);
    expect(() => parseFlags(['--what'], {})).toThrow(/unknown flag/);
  });

  it('runs Promptfoo with telemetry, sharing and update checks off and decides the exit code itself', () => {
    const env = promptfooEnv(parseFlags(['--mode', 'label'], {}), {});
    expect(env).toMatchObject({
      EVALS_GATE_MODE: 'label',
      EVALS_GATE_K: '1',
      PROMPTFOO_DISABLE_TELEMETRY: '1',
      PROMPTFOO_DISABLE_SHARING: '1',
      PROMPTFOO_DISABLE_UPDATE: '1',
      PROMPTFOO_FAILED_TEST_EXIT_CODE: '0',
    });
  });
});

describe('the Promptfoo pieces', () => {
  it('generate one test per fixture per trial for the subset, each asserting with the code graders', () => {
    const tests = generateTests({ suite: 'router', k: 2, subset: 'pr_gate' });
    const pr = router.filter((f) => f.pr_gate).length;
    expect(tests).toHaveLength(pr * 2);
    expect(tests[0]).toMatchObject({
      vars: { suite: 'router', trial: 1 },
      assert: [
        { type: 'javascript', value: 'file://../src/promptfoo/assert.ts', config: { suite: 'router' } },
      ],
    });
    expect(generateTests({ suite: 'router', k: 1, subset: 'all' })).toHaveLength(router.length);
  });

  it('the provider plays a label trial, and the assertion grades it', async () => {
    const trial = await playTrial('router', router[0]!.id, 2, 'label');
    expect(trial).toEqual(labelTrial('router', router[0]!, 2));
    const provider = new HandyAgentProvider({ config: { suite: 'router' } });
    const res = await provider.callApi(router[0]!.id, {
      vars: { suite: 'router', fixtureId: router[0]!.id, trial: 1 },
    });
    expect(res.error).toBeUndefined();
    const outcome = gradeOutput(res.output, { suite: 'router', fixtureId: router[0]!.id });
    expect(outcome.pass).toBe(true);
    expect(JSON.parse(outcome.reason)).toEqual(
      gradeTrial('router', router[0]!, labelTrial('router', router[0]!, 1)),
    );
    expect(await provider.callApi('x', { vars: { suite: 'nothing' } })).toEqual({
      error: 'no suite named nothing',
    });
    expect(gradeOutput('not json', { suite: 'router', fixtureId: router[0]!.id }).reason).toMatch(
      /not a trial/,
    );
    expect(gradeOutput('{}', { suite: 'router', fixtureId: 'missing' }).reason).toBe(
      'no fixture missing in router',
    );
  });
});

describe('reportFromPromptfoo', () => {
  const grade = (id: string, trial: number, pass = true) => {
    const f = router.find((x) => x.id === id)!;
    const t = labelTrial('router', f, trial);
    const g = gradeTrial('router', f, pass ? t : { ...t, output: null });
    return {
      vars: { suite: 'router', fixtureId: id, trial },
      response: { output: JSON.stringify(pass ? t : { ...t, output: null }) },
      success: g.pass,
      gradingResult: {
        pass: g.pass,
        reason: g.pass ? 'All assertions passed' : 'failed',
        componentResults: [{ pass: g.pass, reason: reasonFor(g) }],
      },
    };
  };

  it('rebuilds pass^k cases with every grader from the report, whichever shape the results take', () => {
    const results = [
      grade('new-tap-leak', 1),
      grade('new-tap-leak', 2, false),
      grade('complaint-mess', 1),
      grade('complaint-mess', 2),
    ];
    const nested = reportFromPromptfoo(
      'router',
      { results: { results } },
      { k: 2, mode: 'label', ranAt: '2026-10-18T00:00:00.000Z' },
    );
    expect(nested.cases.map((c) => [c.id, c.pass])).toEqual([
      ['new-tap-leak', false],
      ['complaint-mess', true],
    ]);
    expect(nested.cases[0]!.trials[1]!.graders.schemaValid!.reasons).toEqual(['the run produced no output']);
    expect(nested.summary.all).toEqual({ cases: 2, passed: 1 });
    expect(resultsOf({ results })).toHaveLength(4);
    expect(reportFromPromptfoo('router', { results }, { k: 2, mode: 'label' }).cases).toHaveLength(2);
  });

  it.each([
    ['unbound', 'WP1 binds the router'],
    ['stopped', 'the run spend cap was reached'],
  ] as const)('preserves %s status when Promptfoo serializes an assertion failure', (status, reason) => {
    const t = {
      ...labelTrial('router', router[0]!, 1),
      mode: 'live' as const,
      error: `${status}: ${reason}`,
    };
    const grade = gradeOutput(JSON.stringify(t), { suite: 'router', fixtureId: router[0]!.id });
    const report = reportFromPromptfoo(
      'router',
      {
        results: {
          results: [
            {
              testCase: { vars: { suite: 'router', fixtureId: router[0]!.id, trial: 1 } },
              response: { output: JSON.stringify(t) },
              success: false,
              error: grade.reason,
              gradingResult: {
                pass: grade.pass,
                reason: grade.reason,
                componentResults: [grade],
              },
            },
          ],
        },
      },
      { k: 1, mode: 'live' },
    );
    expect(report[status]).toBe(reason);
    expect(report.cases[0]!.trials[0]!).toMatchObject({
      pass: false,
      error: `${status}: ${reason}`,
      graders: JSON.parse(grade.reason).graders,
    });
    expect(verdictFor(report, readBaselines()).findings).toContainEqual({
      level: status === 'unbound' ? 'note' : 'fail',
      text:
        status === 'unbound'
          ? `router: no agent bound (${reason}); 1 fixtures ready`
          : `router: the run stopped early: ${reason}`,
    });
  });

  it('reads an empty report as unbound', () => {
    expect(reportFromPromptfoo('router', {}, { k: 1, mode: 'live' }).unbound).toMatch(
      /no results; WP1 binds the router/,
    );
  });

  it('keeps a provider error as a failed trial with the reason', () => {
    const report = reportFromPromptfoo(
      'router',
      {
        results: [
          {
            vars: { suite: 'router', fixtureId: router[0]!.id, trial: 1 },
            error: 'the agent threw: boom',
            success: false,
          },
        ],
      },
      { k: 1, mode: 'live' },
    );
    expect(report.cases[0]!.trials[0]).toMatchObject({ pass: false, error: 'the agent threw: boom' });
    expect(report.cases[0]!.trials[0]!.graders.promptfoo!.reasons).toEqual(['the agent threw: boom']);
  });
});

it('propagates the final cap-crossing trial into the gate verdict without dropping output', async () => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.provider-test-'));
  const provider = new HandyAgentProvider({ config: { suite: 'router' } });
  try {
    vi.stubEnv('EVAL_SPEND_DIR', dir);
    vi.stubEnv('EVALS_GATE_MODE', 'live');
    vi.stubEnv('EVALS_GATE_CASES', '1');
    vi.stubEnv('EVALS_GATE_K', '1');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(binding, 'bindAgents').mockResolvedValue({
      router: (fixture, context) => ({
        ...labelTrial('router', fixture, context.trial),
        mode: 'live',
        spentPence: 500,
      }),
    });
    const response = await provider.callApi(router[0]!.id);
    expect(response.error).toBeUndefined();
    const trial = JSON.parse(response.output!);
    expect(trial.output).toEqual(labelTrial('router', router[0]!, 1).output);
    expect(trial.error).toMatch(/^stopped: /);
    const report = reportFromPromptfoo(
      'router',
      {
        results: [
          {
            vars: { fixtureId: router[0]!.id, trial: 1 },
            response,
            success: true,
          },
        ],
      },
      { k: 1, mode: 'live' },
    );
    expect(report.stopped).toBe(trial.error.slice('stopped: '.length));
    expect(verdictFor(report, readBaselines()).pass).toBe(false);
  } finally {
    await provider.cleanup();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
