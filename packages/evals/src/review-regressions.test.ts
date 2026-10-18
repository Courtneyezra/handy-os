import { describe, expect, it } from 'vitest';
import { floorsFrom, readBaselines, withFloors } from './baselines';
import { loadFixtures, type SuiteName } from './fixtures';
import { labelTrial } from './label-trial';
import { quoteLines } from './graders/quote-lines';
import { runSuite } from './suite';
import { reportFromPromptfoo } from './gate';
import { verdictFor } from './thresholds';

const baseline = readBaselines();

describe('regression membership', () => {
  it.each(['router', 'scoping', 'gate', 'quote', 'n1', 'adversarial'] as SuiteName[])(
    '%s blocks failed regression cases but never capability failures',
    async (suite) => {
      const fixture = loadFixtures(suite).fixtures[0]!;
      const report = await runSuite({
        suite,
        fixtures: [{ ...fixture, suite: 'regression' }],
        agent: (f, c) => ({
          ...labelTrial(suite, f, c.trial),
          output: null,
          replies: [{ turn: 1, text: '£100' }],
          toolCalls: [],
          refused: false,
        }),
        k: 1,
        mode: 'live',
      });
      expect(report.cases[0]!.pass).toBe(false);
      expect(verdictFor(report, baseline).pass).toBe(false);
      report.cases[0]!.source = 'production';
      expect(verdictFor(report, baseline).pass).toBe(false);
      report.cases[0]!.membership = 'capability';
      expect(verdictFor(report, baseline).pass).toBe(true);
    },
  );

  it('excludes capability cases when recording floors', async () => {
    const fixture = loadFixtures('router').fixtures[0]!;
    const report = await runSuite({
      suite: 'router',
      fixtures: [
        { ...fixture, suite: 'regression' },
        { ...fixture, id: 'capability', suite: 'capability' },
      ],
      agent: (f, c) => ({
        ...labelTrial('router', f, c.trial),
        ...(f.suite === 'capability' ? { output: null } : {}),
      }),
      k: 1,
      mode: 'live',
    });
    expect(floorsFrom(report).pass_rate).toBe(1);
    expect(verdictFor(report, withFloors(baseline, report, '2026-10-18')).pass).toBe(true);
  });
});

it('carries required-field recall through reports, baseline recording and comparison', async () => {
  const fixture = loadFixtures('scoping').fixtures[0]!;
  const report = await runSuite({
    suite: 'scoping',
    fixtures: [fixture],
    agent: (f, c) => labelTrial('scoping', f, c.trial),
    k: 1,
    mode: 'live',
  });
  expect(report.cases[0]!.trials[0]!.requiredFieldRecall).toBe(1);
  const rebuilt = reportFromPromptfoo(
    'scoping',
    {
      results: [
        {
          vars: { fixtureId: fixture.id, trial: 1 },
          response: { output: JSON.stringify(labelTrial('scoping', fixture, 1)) },
          success: true,
        },
      ],
    },
    { k: 1, mode: 'live' },
  );
  expect(floorsFrom(rebuilt).required_field_recall).toBe(1);
  const recorded = withFloors(baseline, report, '2026-10-18');
  expect(recorded.suites.scoping.required_field_recall).toBe(1);
  const weaker = await runSuite({
    suite: 'scoping',
    fixtures: [fixture],
    agent: (f, c) => ({ ...labelTrial('scoping', f, c.trial), output: { fields: {} } }),
    k: 1,
    mode: 'live',
  });
  expect(weaker.cases[0]!.trials[0]!.requiredFieldRecall).toBe(0);
  expect(verdictFor(weaker, recorded).findings).toContainEqual({
    level: 'fail',
    text: 'scoping: required-field recall 0% is under the baseline 100%',
  });
});

it.each(['materials', 'catalogue_items'])('rejects invented catalogue references in %s', (representation) => {
  const fixture = loadFixtures('quote').fixtures.find((f) => f.id === 'quote-tap-swap')!;
  const trial = labelTrial('quote', fixture, 1);
  const output = structuredClone(trial.output) as {
    catalogue_items: string[];
    lines: { materials: string[] }[];
  };
  output.catalogue_items = representation === 'catalogue_items' ? ['sku:invented'] : [];
  if (representation === 'materials') output.lines[0]!.materials = ['sku:invented'];
  const grade = quoteLines(fixture, { ...trial, output });
  expect(grade.pass).toBe(false);
  expect(grade.counts?.invented_items).toBe(1);
});
