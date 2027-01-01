// @vitest-environment jsdom
/** One exception: the times, and no price. */
import type { ExceptionItem } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs, minutesAgo } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const outside: ExceptionItem = {
  id: 'outside_guardrails:quote-1',
  kind: 'outside_guardrails',
  reason: 'time_outside_steps',
  job: job(7, { title: 'Fit a new kitchen worktop' }),
  customerName: 'Test Customer',
  since: minutesAgo(45),
  urgency: 50,
  assignee: 'desk',
  handymanName: 'Test Handyman',
  estimatedMinutes: 240,
  proposedMinutes: 330,
  stepMinutes: 30,
  maxSteps: 1,
};

const ME = answer('me', meAs('operator', 'Test Operator'));

describe('one exception', () => {
  it('shows the estimate, his limit and what he asks, in minutes and with no price', async () => {
    const { path } = renderApp({
      answers: { ...ME, ...answer('deskExceptions', { items: [outside] }) },
      at: `/desk/item/${encodeURIComponent(outside.id)}`,
    });
    const times = await screen.findByRole('region', { name: 'The times' });
    expect(within(times).getByText('Estimate').parentElement).toHaveTextContent('4h');
    expect(within(times).getByText('His limit').parentElement).toHaveTextContent('4h 30m');
    expect(within(times).getByText('He asks').parentElement).toHaveTextContent('5h 30m');
    expect(times).not.toHaveTextContent('£');
    expect(screen.getByRole('heading', { name: 'Fit a new kitchen worktop' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Approve the handyman's time" })).toBeInTheDocument();
    // Ruling 290: the card in full is a sheet on Today, and leaving it goes back to the cards.
    await userEvent.click(
      within(screen.getByRole('region', { name: 'Card' })).getByRole('button', { name: 'Back to cards' }),
    );
    expect(path()).toBe('/desk');
  });

  it.each([
    { estimatedMinutes: 30, proposedMinutes: 5, stepMinutes: 15, maxSteps: 2, limit: '15 min' },
    { estimatedMinutes: 45, proposedMinutes: 50, stepMinutes: 15, maxSteps: 2, limit: '1h' },
  ])(
    'shows as his limit the allowed time nearest $proposedMinutes min against an estimate of $estimatedMinutes min',
    async ({ limit, ...times }) => {
      const item: ExceptionItem = { ...outside, ...times };
      renderApp({
        answers: { ...ME, ...answer('deskExceptions', { items: [item] }) },
        at: `/desk/item/${encodeURIComponent(item.id)}`,
      });
      const region = await screen.findByRole('region', { name: 'The times' });
      expect(within(region).getByText('His limit').parentElement).toHaveTextContent(
        new RegExp(`^His limit${limit}$`),
      );
    },
  );

  it('does not invent an estimate when there was none', async () => {
    const bare: ExceptionItem = {
      ...outside,
      id: 'outside_guardrails:quote-2',
      reason: 'no_ai_estimate',
      estimatedMinutes: 0,
      proposedMinutes: 30,
    };
    renderApp({
      answers: { ...ME, ...answer('deskExceptions', { items: [bare] }) },
      at: `/desk/item/${encodeURIComponent(bare.id)}`,
    });
    expect(await screen.findByRole('heading', { name: 'Fit a new kitchen worktop' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'The times' })).not.toBeInTheDocument();
    expect(screen.queryByText('0 min')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('£');
  });

  // Intent: HAO-1848's review, the card in full says what a press did, as the pile's card does:
  // once the press has taken the card off the list, and while it stays there with the founder.
  it.each([
    [
      'once the card has left the list',
      'Keep it held',
      { outcome: 'resolved', heldPayment: 'held' },
      [],
      'The money stays held, and its card is back on your list.',
    ],
    [
      'while the card stays on the list with the founder',
      'Refund the customer',
      { outcome: 'reassigned' },
      [{ assignee: 'founder' }],
      'With the earlier refunds it is past your limit, so it is with the founder now. Nothing went back.',
    ],
  ] as const)('says what a press did %s', async (_, press, result, after, said) => {
    const held: ExceptionItem = {
      id: 'refund:held:checkout-1',
      kind: 'refund',
      reason: 'duplicate_payment',
      job: job(9, { title: 'Repaint the hall' }),
      customerName: 'Test Customer',
      since: minutesAgo(20),
      urgency: 80,
      assignee: 'desk',
      amountPence: 4900,
      held: true,
    };
    const answers = {
      ...ME,
      ...answer('deskExceptions', { items: [held] }),
      ...answer('resolveException', { id: held.id, ...result }, { exceptionId: held.id }),
    };
    renderApp({ answers, at: `/desk/item/${encodeURIComponent(held.id)}` });
    const button = await screen.findByRole('button', { name: press });
    Object.assign(answers, answer('deskExceptions', { items: after.map((row) => ({ ...held, ...row })) }));
    await userEvent.click(button);
    expect(await screen.findByText(said)).toBeVisible();
    expect(screen.queryByText('That is not on the list')).toBeNull();
  });

  it('says when the exception is not on the list', async () => {
    renderApp({
      answers: { ...ME, ...answer('deskExceptions', { items: [] }) },
      at: '/desk/item/missing',
    });
    expect(await screen.findByText('That is not on the list')).toBeInTheDocument();
  });
});
