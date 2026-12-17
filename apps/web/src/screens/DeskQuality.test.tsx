// @vitest-environment jsdom
/**
 * Receipts to check, at their old address `/desk/quality`: the page folded into the cards (ruling
 * 290), so the address brings the first card that holds a receipt to the front.
 */
import type { ExceptionItem } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, job, meAs, minutesAgo, unassigned, uuid } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const receipt: ExceptionItem = {
  id: 'receipt_to_check:doc-1',
  kind: 'receipt_to_check',
  job: job(4, { title: 'Replace the kitchen tap' }),
  customerName: 'Test Customer',
  customerPartyId: uuid(504),
  since: minutesAgo(30),
  urgency: 10,
  assignee: 'desk',
  material: null,
};
const nobody: ExceptionItem = { ...unassigned(6, 90, []), customerPartyId: uuid(506) };

const at = (items: ExceptionItem[]) =>
  renderApp({
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('deskExceptions', { items }),
      ...answer('deskHome', emptyDeskHome()),
      ...answer('settingProposals', { proposals: [] }),
    },
    at: '/desk/quality',
  });

describe('quality', () => {
  it('brings the receipt’s card to the front, past a card that came before it', async () => {
    at([nobody, receipt]);
    expect(await screen.findByText('Does the receipt match?')).toBeVisible();
    const card = screen.getByRole('region', { name: 'Needs you' });
    expect(card).toHaveTextContent('Replace the kitchen tap');
    expect(within(card).getByRole('button', { name: 'It matches' })).toBeVisible();
    expect(within(card).queryByText('Replace a cracked window pane')).toBeNull();
  });

  it('leaves the first card up when no receipt waits', async () => {
    at([nobody]);
    const card = await screen.findByRole('region', { name: 'Needs you' });
    expect(card).toHaveTextContent('Replace a cracked window pane');
    expect(screen.queryByText('Does the receipt match?')).toBeNull();
  });
});
