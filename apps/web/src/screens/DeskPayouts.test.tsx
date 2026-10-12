// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { DeskJobMoneyView } from '@handy-os/contracts';
import { job, meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const money: DeskJobMoneyView = {
  approvedPayPence: 9600,
  materialsPence: 600,
  owedPence: 7800,
  paidPence: 0,
  status: 'owed',
  paidOn: null,
  payoutId: job(11).jobId,
  customerPaid: true,
  blockers: [],
  transferReference: null,
};

it('lists ready and blocked payments with the handyman, amounts and a route to record the transfer', async () => {
  const ready = job(12);
  const waiting = job(13);
  renderApp({
    at: '/desk/payouts',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskPayouts', {
        jobs: [
          { jobId: ready.jobId, title: 'Finished shelves', handymanName: 'Taylor Example', money },
          {
            jobId: waiting.jobId,
            title: 'Finished tap',
            handymanName: 'Morgan Example',
            money: {
              ...money,
              payoutId: null,
              customerPaid: false,
              blockers: ['balance_unpaid', 'no_completion_photos'],
            },
          },
        ],
      }),
    },
  });
  const readyLink = await screen.findByRole('link', { name: /Finished shelves/ });
  expect(readyLink).toHaveAttribute('href', `/jobs/${ready.jobId}`);
  expect(readyLink).toHaveTextContent('Taylor Example');
  expect(readyLink).toHaveTextContent('Owed £78.00 · Materials £6.00');
  expect(readyLink).toHaveTextContent('Ready to record transfer');
  const blocked = screen.getByRole('link', { name: /Finished tap/ });
  expect(blocked).toHaveTextContent('Customer balance unpaid');
  expect(blocked).toHaveTextContent('Completion photos missing');
  expect(
    within(screen.getByRole('navigation', { name: 'Desk' })).getByRole('link', { name: 'Owed money' }),
  ).toHaveAttribute('aria-current', 'page');
});

it('shows an empty queue when all payments have been recorded', async () => {
  renderApp({
    at: '/desk/payouts',
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskPayouts', { jobs: [] }),
    },
  });
  expect(await screen.findByText('No handyman payments outstanding')).toBeInTheDocument();
});
