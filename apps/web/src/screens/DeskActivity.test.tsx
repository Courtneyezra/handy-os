// @vitest-environment jsdom
/**
 * What happened lately at its old address, `/desk/activity`: the page folded into Today's Activity
 * panel (ruling 290), so the address opens the panel at Latest.
 */
import { API_ROUTES } from '@handy-os/contracts';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDeskHome, meAs, minutesAgo, uuid } from '../test/fixtures';
import { LIVE_REFRESH_MS } from '../api/hooks';
import { answer, asPhone, refusal, renderApp, type Answers } from '../test/harness';

const DESK = {
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskExceptions', { items: [] }),
  ...answer('settingProposals', { proposals: [] }),
};
const panel = () => screen.findByRole('region', { name: 'Activity' });

beforeEach(() => localStorage.clear());

describe('live conversations', () => {
  it('opens Activity at Latest at /desk/activity, whatever tab he left it on, and remembers his own', async () => {
    localStorage.setItem('hs-desk-activity-tab', 'stage');
    renderApp({
      at: '/desk/activity',
      answers: {
        ...DESK,
        ...answer(
          'deskHome',
          emptyDeskHome({
            done: [
              {
                id: uuid(703),
                at: minutesAgo(10),
                kind: 'offered',
                jobId: uuid(803),
                title: 'Done job 3',
                district: 'NG1',
                handymanName: 'Test Handyman 1',
              },
            ],
          }),
        ),
      },
    });
    const activity = await panel();
    expect(within(activity).getByRole('button', { name: 'Latest' })).toHaveAttribute('aria-pressed', 'true');
    const row = await within(activity).findByRole('button', { name: /Offered to Test Handyman 1/ });
    expect(row).toHaveTextContent('Done job 3 · NG1');
    expect(row).toHaveTextContent('10 min');
    expect(localStorage.getItem('hs-desk-activity-tab')).toBe('stage');
  });

  // The approved plan for quotes to send themselves (December 2026): a card the rules no longer
  // raise is listed here as closed by the system.
  it('lists a card the system closed', async () => {
    renderApp({
      at: '/desk/activity',
      answers: {
        ...DESK,
        ...answer(
          'deskHome',
          emptyDeskHome({
            done: [
              {
                id: uuid(698),
                at: minutesAgo(2),
                kind: 'card_retired',
                jobId: uuid(898),
                title: 'Fix a tap',
                district: 'NG1',
                handymanName: null,
              },
            ],
          }),
        ),
      },
    });
    expect(await screen.findByText('Card closed by the system')).toBeVisible();
    expect(screen.getByText(/Fix a tap/)).toBeVisible();
  });

  // Ruling 98: on a phone a view is one column, with the way back to the cards.
  it('opens over the cards on a phone, with the way back to them', async () => {
    asPhone();
    renderApp({ at: '/desk/activity', answers: { ...DESK, ...answer('deskHome', emptyDeskHome()) } });
    const activity = await panel();
    expect(within(activity).getByRole('button', { name: 'Latest' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Back to cards' }));
    expect(screen.queryByRole('region', { name: 'Activity' })).toBeNull();
    expect(await screen.findByRole('region', { name: "This morning's brief" })).toBeVisible();
  });
});

// The report that "Activity" held nothing (2 Dec 2026).
describe('live conversations when a refresh fails', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps what loaded on screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answers: Answers = { ...DESK, ...answer('deskHome', emptyDeskHome()) };
    const { calls } = renderApp({ at: '/desk/activity', answers });
    const activity = await panel();
    await within(activity).findByText('Nothing has happened this week.');
    const asked = () => calls.filter((one) => one.path === API_ROUTES.deskHome.path).length;
    const before = asked();
    answers[API_ROUTES.deskHome.path] = refusal(500, 'internal');
    await act(() => vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS + 1_000));
    expect(asked()).toBeGreaterThan(before);
    expect(within(activity).getByText('Nothing has happened this week.')).toBeVisible();
    expect(within(activity).queryByRole('alert')).toBeNull();
  });
});
