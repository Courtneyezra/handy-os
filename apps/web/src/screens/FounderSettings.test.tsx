// @vitest-environment jsdom
/** The founder's settings, read only: grouped, where each value comes from, and its last change. */
import type { FounderSettingsView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, minutesAgo } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

function settings(): FounderSettingsView {
  return {
    groups: [
      {
        id: 'voice',
        title: 'Voice and wording',
        settings: [
          {
            id: 'emoji',
            label: 'Emoji',
            source: 'code',
            signer: 'founder',
            summary: 'A wave, a smile or a laugh where it fits',
            facts: [],
            lastChange: null,
          },
        ],
      },
      {
        id: 'prices',
        title: 'Quotes and prices',
        settings: [
          {
            id: 'deposit',
            label: 'Deposit',
            source: 'set',
            signer: 'ben',
            summary: 'All of the materials and 35% of the labour; 3% off paid in full',
            facts: [
              { label: 'Deposit on labour', value: '35%' },
              { label: 'Paid in full', value: '3% off' },
            ],
            lastChange: { by: 'Test Owner', at: minutesAgo(90), versions: 2 },
          },
        ],
      },
    ],
  };
}

const owner = answer('me', meAs('owner', 'Test Owner'));

describe('the founder’s settings', () => {
  it('shows each setting in its group with where its value comes from', async () => {
    renderApp({ at: '/founder/settings', answers: { ...owner, ...answer('founderSettings', settings()) } });
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    const voice = screen.getByRole('region', { name: 'Voice and wording' });
    expect(within(voice).getByText('Emoji')).toBeInTheDocument();
    expect(within(voice).getByText('Fixed for now')).toBeInTheDocument();
    const prices = screen.getByRole('region', { name: 'Quotes and prices' });
    expect(within(prices).getByText('Set by you')).toBeInTheDocument();
    expect(
      within(prices).getByText('All of the materials and 35% of the labour; 3% off paid in full'),
    ).toBeInTheDocument();
    // Read only: nothing on the page changes a setting.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('opens a setting to its parts, who signs a change, and its last change', async () => {
    renderApp({ at: '/founder/settings', answers: { ...owner, ...answer('founderSettings', settings()) } });
    await userEvent.click(await screen.findByRole('button', { name: 'Show deposit' }));
    expect(screen.getByText('Deposit on labour')).toBeInTheDocument();
    expect(
      screen.getByText(/Ben co-signs\. Last changed .* by Test Owner; 2 in its history\./),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show emoji' }));
    expect(screen.getByText(/Becomes a setting you can change in a later release\./)).toBeInTheDocument();
  });

  it('is offered to an admin, who may change settings, as well as the owner', async () => {
    renderApp({
      at: '/founder/settings',
      answers: { ...answer('me', meAs('admin', 'Test Admin')), ...answer('founderSettings', settings()) },
    });
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Settings' }).length).toBeGreaterThan(0);
  });
});
