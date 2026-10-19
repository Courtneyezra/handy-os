// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import type { EvalRunView } from '@handy-os/contracts';
import { expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const run = (day: string, reported: [number, number], synthetic: [number, number]): EvalRunView => ({
  runName: `router-${day}-live-k5`,
  ranAt: `${day}T02:00:00.000Z`,
  mode: 'live',
  k: 5,
  complete: true,
  reported: {
    cases: reported[1],
    passed: reported[0],
    passRate: reported[1] ? reported[0] / reported[1] : null,
  },
  synthetic: {
    cases: synthetic[1],
    passed: synthetic[0],
    passRate: synthetic[1] ? synthetic[0] / synthetic[1] : null,
  },
});

it('shows the last nightly run per suite with reported and synthetic apart, and the trend', async () => {
  const trend = [run('2026-10-13', [1, 1], [2, 2]), run('2026-10-14', [0, 1], [2, 2])];
  renderApp({
    at: '/desk/evals',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('opsEvals', {
        source: 'langfuse',
        reason: null,
        suites: [
          { suite: 'router', lastRun: trend[1]!, latestLabelRun: null, trend },
          { suite: 'quote', lastRun: null, latestLabelRun: null, trend: [] },
        ],
      }),
    },
  });
  const suites = await screen.findByRole('list', { name: 'Suites' });
  const router = within(suites).getByRole('listitem', { name: 'Router' });
  expect(router).toHaveTextContent('2026-10-14');
  expect(router).toHaveTextContent('reported 0 of 1 (0%)');
  expect(router).toHaveTextContent('synthetic 2 of 2 (100%)');
  expect(router).toHaveTextContent('Trend over 2 runs: production 100% · production 0%');
  expect(within(suites).getByRole('listitem', { name: 'Quote' })).toHaveTextContent('No live runs yet.');
  expect(screen.getByText('Read from Langfuse')).toBeInTheDocument();
});

it('says there are no runs, and why, rather than showing any', async () => {
  renderApp({
    at: '/desk/evals',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('opsEvals', {
        source: 'none',
        reason: 'No eval source is configured for this host.',
        suites: [],
      }),
    },
  });
  expect(await screen.findByText('No nightly runs yet')).toBeInTheDocument();
  expect(screen.getByText('No eval source is configured for this host.')).toBeInTheDocument();
});

it('shows incomplete exports in the last run and trend without a passing rate', async () => {
  const partial = { ...run('2026-10-14', [1, 1], [2, 2]), complete: false };
  renderApp({
    at: '/desk/evals',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('opsEvals', {
        source: 'langfuse',
        reason: null,
        suites: [{ suite: 'router', lastRun: partial, latestLabelRun: null, trend: [partial] }],
      }),
    },
  });
  const suite = await screen.findByRole('listitem', { name: 'Router' });
  expect(suite).toHaveTextContent('Incomplete export');
  expect(suite).toHaveTextContent('Trend over 1 run: Incomplete');
  expect(suite).not.toHaveTextContent('100%');
});

it('keeps label self-checks separate from live evidence, including a label-only suite', async () => {
  const live = run('2026-10-13', [0, 1], [0, 2]);
  const label = { ...run('2026-10-14', [1, 1], [2, 2]), mode: 'label' };
  renderApp({
    at: '/desk/evals',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('opsEvals', {
        source: 'langfuse',
        reason: null,
        suites: [
          { suite: 'router', lastRun: live, latestLabelRun: label, trend: [live] },
          { suite: 'quote', lastRun: null, latestLabelRun: label, trend: [] },
        ],
      }),
    },
  });
  const router = await screen.findByRole('listitem', { name: 'Router' });
  expect(router).toHaveTextContent('Trend over 1 run: production 0%');
  expect(router).toHaveTextContent(
    'Label self-check · 2026-10-14 · No model calls; not evaluation evidence.',
  );
  expect(router).not.toHaveTextContent('100%');
  const quote = screen.getByRole('listitem', { name: 'Quote' });
  expect(quote).toHaveTextContent('No live runs yet.');
  expect(quote).toHaveTextContent('Label self-check');
  expect(quote).not.toHaveTextContent('Trend over');
  expect(quote).not.toHaveTextContent('pass^');
});

it('labels every entry in a mixed synthetic and production history', async () => {
  const trend = [run('2026-10-13', [0, 0], [2, 2]), run('2026-10-14', [1, 2], [2, 2])];
  renderApp({
    at: '/desk/evals',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('opsEvals', {
        source: 'langfuse',
        reason: null,
        suites: [{ suite: 'router', lastRun: trend[1]!, latestLabelRun: null, trend }],
      }),
    },
  });
  expect(await screen.findByRole('listitem', { name: 'Router' })).toHaveTextContent(
    'Trend over 2 runs: synthetic 100% · production 50%',
  );
});
