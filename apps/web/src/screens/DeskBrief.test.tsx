// @vitest-environment jsdom
/**
 * The 8am brief at its old address, `/desk/brief`, which the morning message links to: it stands in
 * the middle of Today whatever cards wait (ruling 290). Before 8am the API says it has not opened.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, meAs, unassigned } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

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

const desk = {
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskHome', emptyDeskHome()),
  ...answer('deskExceptions', { items: [unassigned(6, 90, [])] }),
  ...answer('settingProposals', { proposals: [] }),
};

describe('the 8am brief', () => {
  it('stands on Today over the card that waits, and gives way to it', async () => {
    const { path } = renderApp({ answers: { ...desk, ...answer('deskBrief', open) }, at: '/desk/brief' });
    const brief = await screen.findByRole('region', { name: "This morning's brief" });
    expect(await within(brief).findByRole('heading', { name: 'Morning, Test' })).toBeVisible();
    expect(brief).toHaveTextContent('2 need you');
    expect(brief).toHaveTextContent('Running without you · 37 of 39');
    expect(brief).not.toHaveTextContent('£');
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Back to cards (1)' }));
    expect(path()).toBe('/desk');
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeVisible();
  });

  it('says the brief has not opened, and still offers the cards', async () => {
    renderApp({
      answers: {
        ...desk,
        ...answer('deskBrief', {
          ...open,
          available: false,
          opensAt: '2026-10-06T07:00:00.000Z',
          lines: [],
        }),
      },
      at: '/desk/brief',
    });
    expect(await screen.findByText("Today's brief arrives at 8am.")).toBeVisible();
    expect(screen.queryByRole('heading', { name: /^Morning/ })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Back to cards (1)' })).toBeVisible();
  });
});
