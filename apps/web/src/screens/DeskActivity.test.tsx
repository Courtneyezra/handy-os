// @vitest-environment jsdom
/** What the desk did on its own, at `/desk/activity`, and the ways to it from the overview. */
import { API_ROUTES } from '@handy-os/contracts';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyDeskHome, meAs, minutesAgo, uuid } from '../test/fixtures';
import { LIVE_REFRESH_MS } from '../api/hooks';
import { answer, refusal, renderApp, type Answers } from '../test/harness';

const ME = answer('me', meAs('operator', 'Test Operator'));

describe('live conversations', () => {
  // The home's latest list also carries what others did, for Today's Activity panel (HAO-269); this
  // block is still the desk's own doing.
  it('renders what the desk did on its own at /desk/activity, five at a time', async () => {
    const kinds = ['scoped', 'quote_drafted', 'quote_sent', 'offered', 'booked', 'chased'] as const;
    renderApp({
      at: '/desk/activity',
      answers: {
        ...ME,
        ...answer(
          'deskHome',
          emptyDeskHome({
            done: [
              {
                id: uuid(699),
                at: minutesAgo(1),
                kind: 'customer_wrote',
                jobId: null,
                customerPartyId: uuid(500),
                title: 'No job yet',
                district: null,
                handymanName: null,
              },
              ...kinds.map((kind, index) => ({
                id: uuid(700 + index),
                at: minutesAgo(10 + index * 60),
                kind,
                jobId: uuid(800 + index),
                title: `Done job ${index}`,
                district: 'NG1',
                handymanName: kind === 'offered' || kind === 'booked' ? 'Test Handyman 1' : null,
              })),
            ],
          }),
        ),
      },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Activity' })).toBeVisible();
    const section = screen.getByRole('region', { name: 'Done for you' });
    expect(within(section).getAllByRole('listitem')).toHaveLength(5);
    expect(within(section).getByText('Offered to Test Handyman 1')).toBeVisible();
    expect(within(section).getByText('10 min ago')).toBeVisible();
    expect(within(section).queryByText('Chased the customer')).toBeNull();
    await userEvent.click(within(section).getByRole('button', { name: 'See all' }));
    expect(within(section).getAllByRole('listitem')).toHaveLength(6);
  });

  // The approved plan for quotes to send themselves (December 2026): a card the rules no longer
  // raise is listed here as closed by the system.
  it('lists a card the system closed', async () => {
    renderApp({
      at: '/desk/activity',
      answers: {
        ...ME,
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

  it('is linked from the foot of Latest on the overview and from More', async () => {
    renderApp({
      at: '/desk',
      answers: { ...ME, ...answer('deskExceptions', { items: [] }), ...answer('deskHome', emptyDeskHome()) },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    await userEvent.click(await screen.findByRole('button', { name: 'Latest' }));
    const links = screen.getAllByRole('link', { name: 'Live conversations' });
    expect(links.length).toBe(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/desk/activity');
  });
});

// The report that "Activity" held nothing (2 Dec 2026).
describe('live conversations when a refresh fails', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps what loaded on screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answers: Answers = { ...ME, ...answer('deskHome', emptyDeskHome()) };
    const { calls } = renderApp({ at: '/desk/activity', answers });
    await screen.findByRole('region', { name: 'Done for you' });
    const asked = () => calls.filter((one) => one.path === API_ROUTES.deskHome.path).length;
    const before = asked();
    answers[API_ROUTES.deskHome.path] = refusal(500, 'internal');
    await act(() => vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS + 1_000));
    expect(asked()).toBeGreaterThan(before);
    expect(screen.getByRole('region', { name: 'Done for you' })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
