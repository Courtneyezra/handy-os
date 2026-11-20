// @vitest-environment jsdom
/** What the desk did on its own, at `/desk/activity`, and the ways to it from the overview. */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, meAs, minutesAgo, uuid } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const ME = answer('me', meAs('operator', 'Test Operator'));

describe('live conversations', () => {
  it('renders what the desk did on its own at /desk/activity, five at a time', async () => {
    const kinds = ['scoped', 'quote_drafted', 'quote_sent', 'offered', 'booked', 'chased'] as const;
    renderApp({
      at: '/desk/activity',
      answers: {
        ...ME,
        ...answer(
          'deskHome',
          emptyDeskHome({
            done: kinds.map((kind, index) => ({
              id: uuid(700 + index),
              at: minutesAgo(10 + index * 60),
              kind,
              jobId: uuid(800 + index),
              title: `Done job ${index}`,
              district: 'NG1',
              handymanName: kind === 'offered' || kind === 'booked' ? 'Test Handyman 1' : null,
            })),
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

  it('is linked from the top of the overview and from More', async () => {
    renderApp({
      at: '/desk',
      answers: { ...ME, ...answer('deskExceptions', { items: [] }), ...answer('deskHome', emptyDeskHome()) },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
    const links = screen.getAllByRole('link', { name: 'Live conversations' });
    expect(links.length).toBe(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/desk/activity');
  });
});
