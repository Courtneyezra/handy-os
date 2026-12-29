// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OPS_METRIC_KEYS, type OpsMetric } from '@handy-os/contracts';
import { expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const metric = (
  key: OpsMetric['key'],
  label: string,
  unit: OpsMetric['unit'],
  over: Partial<OpsMetric> = {},
): OpsMetric => ({
  key,
  label,
  unit,
  available: true,
  value: null,
  numerator: null,
  denominator: null,
  target: 'the PRD target',
  detail: null,
  reason: null,
  ...over,
});

const METRICS: OpsMetric[] = [
  metric('time_to_quote_sent', 'Time to quote sent', 'working_minutes', { value: 105, denominator: 2 }),
  metric('callback_time', 'Callback time', 'working_minutes', {
    value: 20,
    numerator: 1,
    denominator: 3,
    detail: '33% within 15 working minutes',
  }),
  metric('gate_precision', 'Gate precision', 'share', {
    value: 0.75,
    numerator: 3,
    denominator: 4,
  }),
  metric('unedited_send_rate', 'Unedited-send rate', 'share', { value: 0.5, numerator: 1, denominator: 2 }),
  metric('offer_acceptance', 'Offer acceptance', 'share', { value: 0.5, numerator: 1, denominator: 2 }),
  metric('quote_to_booking', 'Quote-to-booking conversion', 'share', {
    value: 0.5,
    numerator: 1,
    denominator: 2,
  }),
  metric('messages_per_case', 'Messages per case', 'per_case', { value: 1.5, numerator: 3, denominator: 2 }),
  metric('exceptions_per_week', 'Exceptions per week', 'count', { value: 1 }),
];

const values = (pick: (key: OpsMetric['key']) => number | null) =>
  Object.fromEntries(OPS_METRIC_KEYS.map((key) => [key, pick(key)])) as Record<
    OpsMetric['key'],
    number | null
  >;

it('shows each metric of the closed week in its own unit, and the weeks before', async () => {
  renderApp({
    at: '/desk/metrics',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsMetrics', {
        week: { from: '2026-10-05', to: '2026-10-11' },
        metrics: METRICS,
        trend: [
          {
            from: '2026-09-28',
            to: '2026-10-04',
            values: values((key) => (key === 'callback_time' ? 5 : null)),
          },
          {
            from: '2026-10-05',
            to: '2026-10-11',
            values: values((key) => METRICS.find((m) => m.key === key)!.value),
          },
        ],
      }),
    },
  });
  const list = await screen.findByRole('list', { name: 'Metrics' });
  expect(within(list).getByRole('listitem', { name: 'Time to quote sent' })).toHaveTextContent('1h 45m');
  expect(within(list).getByRole('listitem', { name: 'Callback time' })).toHaveTextContent(
    '33% within 15 working minutes',
  );
  expect(within(list).getByRole('listitem', { name: 'Gate precision' })).toHaveTextContent('75%');
  expect(within(list).getByRole('listitem', { name: 'Gate precision' })).toHaveTextContent('3 of 4');
  expect(within(list).getByRole('listitem', { name: 'Unedited-send rate' })).toHaveTextContent('50%');
  expect(within(list).getByRole('listitem', { name: 'Unedited-send rate' })).toHaveTextContent('1 of 2');
  expect(within(list).getByRole('listitem', { name: 'Messages per case' })).toHaveTextContent('1.5');
  const trend = screen.getByRole('region', { name: 'Week by week' });
  expect(trend).toHaveTextContent('28 Sept: 5 min · 5 Oct: 20 min');
  const others = screen.getByRole('navigation', { name: 'Other pages' });
  await userEvent.click(within(others).getByText('More'));
  expect(
    within(within(others).getByRole('group', { name: 'Builder tools' })).getByRole('link', {
      name: 'Metrics',
    }),
  ).toHaveAttribute('aria-current', 'page');
});

it('is not a screen for a handyman', async () => {
  renderApp({ at: '/desk/metrics', answers: { ...answer('me', meAs('contractor')) } });
  expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
});

it('shows no data yet when the week has no gate passes', async () => {
  renderApp({
    at: '/desk/metrics',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsMetrics', {
        week: { from: '2026-10-05', to: '2026-10-11' },
        metrics: [
          metric('gate_precision', 'Gate precision', 'share', {
            numerator: 0,
            denominator: 0,
            detail: 'No data yet',
          }),
        ],
        trend: [],
      }),
    },
  });
  const list = await screen.findByRole('list', { name: 'Metrics' });
  expect(within(list).getByRole('listitem', { name: 'Gate precision' })).toHaveTextContent('No data yet');
});

// Intent: HAO-876 plan card, the founder's week: the strategy in force, five counts, a link to each job counted.
it('names the strategy beside the allocation counts and links the jobs counted', async () => {
  renderApp({
    at: '/desk/metrics',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsMetrics', {
        week: { from: '2026-10-05', to: '2026-10-11' },
        metrics: METRICS,
        trend: [
          {
            from: '2026-10-05',
            to: '2026-10-11',
            values: values((key) => METRICS.find((m) => m.key === key)!.value),
          },
        ],
        allocation: {
          strategy: 'full_days',
          measures: [
            {
              key: 'handed_back',
              label: 'Jobs handed back',
              value: 2,
              unit: 'jobs',
              jobIds: ['job-a', 'job-b'],
            },
            {
              key: 'days_to_first_date',
              label: 'Days from booking to the visit',
              value: null,
              unit: 'days',
              jobIds: [],
            },
          ],
        },
      }),
    },
  });
  const section = await screen.findByRole('region', { name: 'Who got the jobs' });
  expect(within(section).getByText(/Under full days/)).toBeTruthy();
  expect(within(section).getByText(/Days from booking to the visit: no data/)).toBeTruthy();
  const links = within(section).getAllByRole('link');
  expect(links.map((l) => l.getAttribute('href'))).toEqual(['/jobs/job-a', '/jobs/job-b']);
});

// Intent: HAO-1369 finding 5: each closed week is shown under the strategy it ended with.
it('lists the closed weeks of allocation, each with its strategy', async () => {
  renderApp({
    at: '/desk/metrics',
    answers: {
      ...answer('me', meAs('owner')),
      ...answer('opsMetrics', {
        week: { from: '2026-10-05', to: '2026-10-11' },
        metrics: METRICS,
        trend: [],
        allocation: {
          strategy: 'soonest',
          measures: [
            {
              key: 'full_days',
              label: 'Handyman days paid at the aim or more',
              value: 3,
              unit: 'days',
              jobIds: [],
            },
          ],
        },
        allocationTrend: [
          { from: '2026-09-28', to: '2026-10-04', strategy: 'full_days', values: { full_days: 1 } },
          { from: '2026-10-05', to: '2026-10-11', strategy: 'soonest', values: { full_days: 3 } },
        ],
      }),
    },
  });
  const section = await screen.findByRole('region', { name: 'Who got the jobs, week by week' });
  const rows = within(section).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('full days: Handyman days paid at the aim or more: 1 days');
  expect(rows[1]).toHaveTextContent('soonest: Handyman days paid at the aim or more: 3 days');
});
