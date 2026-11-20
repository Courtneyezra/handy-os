// @vitest-environment jsdom
/** Receipts to check. They do not hold the job up, and the rest of the queue stays off this tab. */
import type { ExceptionItem } from '@handy-os/contracts';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { job, meAs, minutesAgo, unassigned } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const receipt: ExceptionItem = {
  id: 'receipt_to_check:doc-1',
  kind: 'receipt_to_check',
  job: job(4, { title: 'Replace the kitchen tap' }),
  customerName: 'Test Customer',
  since: minutesAgo(30),
  urgency: 10,
  assignee: 'desk',
  material: null,
};

describe('quality', () => {
  it('lists the receipts, and not the other exceptions', async () => {
    renderApp({
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('deskExceptions', { items: [unassigned(6, 90, []), receipt] }),
      },
      at: '/desk/quality',
    });
    expect(await screen.findByRole('heading', { name: 'Quality' })).toBeInTheDocument();
    expect(screen.getByText('Receipts do not hold the job up.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Replace the kitchen tap' })).toBeInTheDocument();
    expect(screen.queryByText('Replace a cracked window pane')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark the receipt checked' })).toBeInTheDocument();
  });

  it('says when there is nothing to check', async () => {
    renderApp({
      answers: { ...answer('me', meAs('operator')), ...answer('deskExceptions', { items: [] }) },
      at: '/desk/quality',
    });
    expect(await screen.findByText('Nothing to check.')).toBeInTheDocument();
  });
});
