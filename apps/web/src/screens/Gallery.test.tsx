// @vitest-environment jsdom
import { tokenSource } from '@handy-os/ui';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';
import '@testing-library/jest-dom/vitest';
import { Gallery } from './Gallery';

afterEach(() => cleanup());

// Intent: the design foundation (the screen rebuild's piece 0): /gallery is the component sheet for
// both looks of DESIGN.md.
describe('the component gallery', () => {
  it('shows the staff look in dark and light and the customer look, with the colours tokens.json names', () => {
    render(<Gallery />);
    const staff = screen.getByRole('region', { name: 'Staff look' });
    for (const theme of ['dark', 'light'])
      expect(within(staff).getByRole('heading', { name: `Staff look, ${theme}` })).toBeInTheDocument();
    for (const { name } of tokenSource.desk.color)
      if (name !== 'desk-shadow')
        expect(within(staff).getAllByText(name.slice('desk-'.length))).toHaveLength(2);
    const customer = screen.getByRole('region', { name: 'Customer look' });
    expect(within(customer).getByText('quote-yellow')).toBeInTheDocument();
    expect(within(customer).getByRole('button', { name: 'Pay £69 deposit' })).toBeInTheDocument();
  });

  it('shows the components on invented data, and not the trust line', () => {
    render(<Gallery />);
    expect(screen.getByRole('heading', { name: 'Components' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '24 minutes 18 seconds left' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Paused until 8am' })).toBeInTheDocument();
    // Today's customer components, as today's screens draw them, apart from the new customer look.
    const surface = screen.getByRole('region', { name: 'Customer surface' });
    expect(within(surface).getByRole('button', { name: 'Pay £69 deposit' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ID checked');
    expect(document.body.textContent).not.toContain('rated 4.9');
  });

  it('opens for Ben, and is not there for a handyman', async () => {
    renderApp({ answers: answer('me', meAs('operator', 'Test Operator')), at: '/gallery' });
    expect(await screen.findByRole('heading', { name: 'Components' })).toBeInTheDocument();
    cleanup();
    renderApp({ answers: answer('me', meAs('contractor', 'Test Handyman')), at: '/gallery' });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Components' })).not.toBeInTheDocument();
  });

  // Intent: HAO-1654 part band-kit, and the captain's word that a screen is a locked window, not a
  // scroll: every block is reachable one screen at a time, at a phone's and a computer's width.
  it('shows every band block across its screens, at both widths', async () => {
    render(<Gallery />);
    const band = screen.getByRole('region', { name: 'Headline band' });
    const seen = new Set<string>();
    for (const width of ['Phone', 'Computer']) {
      await userEvent.click(within(band).getByRole('button', { name: width }));
      expect(within(band).getByLabelText(`${width} width`)).toBeInTheDocument();
      for (const name of [
        'Facts',
        'Obligation',
        'Evidence',
        'Options',
        'Job table',
        'Counts',
        'Timeline',
        'Checklist and proof',
        'Parts',
      ]) {
        await userEvent.click(within(band).getByRole('button', { name }));
        for (const el of within(band)
          .getByLabelText(`${width} width`)
          .querySelectorAll('section[aria-label]'))
          seen.add(el.getAttribute('aria-label') ?? '');
      }
    }
    for (const block of [
      'Facts',
      'Key values',
      "Handy's read",
      'Evidence',
      'Message from Test Customer',
      'Options',
      'Job table',
      'Bar counts',
      'Timeline',
      'Checklist',
      'Proof slots',
      'Parts list',
    ])
      expect(seen).toContain(block);
  });
});
