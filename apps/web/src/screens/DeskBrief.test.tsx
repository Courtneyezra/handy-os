// @vitest-environment jsdom
/** The 8am brief. Before 8am the API says it has not opened. The screen sends nothing. */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const ME = answer('me', meAs('operator', 'Test Operator'));

const open = {
  available: true,
  day: '2026-10-06',
  needsYou: 2,
  runningFine: 37,
  lines: [
    'Morning Test Operator. Tuesday 6 October.',
    '2 things need you: 1 complaint and 1 job nobody has taken.',
    'Overnight: no new enquiries.',
    'No jobs are on today.',
  ],
  overnight: { enquiries: 0, scoped: 0, waiting: 0 },
  today: { jobs: 0, everyOneHasAHandyman: true },
  items: [],
};

describe('the 8am brief', () => {
  it('shows the morning’s lines, and the way into today’s list', async () => {
    const { calls } = renderApp({ answers: { ...ME, ...answer('deskBrief', open) }, at: '/desk/brief' });
    const brief = await screen.findByRole('region', { name: "This morning's brief" });
    expect(within(brief).getByText('Morning Test Operator. Tuesday 6 October.')).toBeInTheDocument();
    expect(within(brief).getByText(/2 things need you/)).toBeInTheDocument();
    expect(brief).not.toHaveTextContent('£');
    const list = screen.getByRole('link', { name: /Open today's list/ });
    expect(list).toHaveAttribute('href', '/desk/needs');
    expect(list).toHaveTextContent('2 things need you');
    expect(list).toHaveTextContent('37 jobs are running fine and are not shown.');
    // The brief reads itself and nothing else. The desk's phone is asked about on every desk screen.
    expect([...new Set(calls.map((call) => call.path))].sort()).toEqual([
      '/v1/desk/brief',
      '/v1/desk/calls',
      '/v1/me',
    ]);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('says the brief has not opened, and still offers the queue', async () => {
    renderApp({
      answers: {
        ...ME,
        ...answer('deskBrief', {
          ...open,
          available: false,
          opensAt: '2026-10-06T07:00:00.000Z',
          lines: [],
        }),
      },
      at: '/desk/brief',
    });
    expect(await screen.findByRole('heading', { name: '8am brief' })).toBeInTheDocument();
    expect(
      screen.getByText("Today's brief arrives at 8am. The queue is there until then."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: "This morning's brief" })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the queue' })).toHaveAttribute('href', '/desk/needs');
  });
});
