// @vitest-environment jsdom
/** Founder setting changes waiting for a co-sign: on Ben's queue, and on the settings page for a second signer. */
import type { FounderSettingsView, SettingProposalView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs, minutesAgo } from '../test/fixtures';
import { answer, DESK_CARD, renderApp } from '../test/harness';

const PROPOSAL_ID = '20000000-0000-4000-8000-000000000001';
const proposal = (over: Partial<SettingProposalView> = {}): SettingProposalView => ({
  id: PROPOSAL_ID,
  settingId: 'deposit',
  label: 'Deposit',
  signer: 'ben',
  changes: [{ label: 'Deposit on labour', before: '30%', after: '35%' }],
  notes: ['All of the materials always come with the deposit.'],
  reason: 'Materials cost more',
  proposedBy: 'Test Owner',
  proposedAt: minutesAgo(20),
  canDecide: true,
  ...over,
});
const EMPTY_QUEUE = answer('deskExceptions', { items: [] });

describe('a setting change waiting for its co-sign', () => {
  it('is on Ben’s queue with what would change and why, and his co-sign makes it live', async () => {
    const { calls } = renderApp({
      at: DESK_CARD,
      answers: {
        ...answer('me', meAs('operator', 'Test Operator')),
        ...EMPTY_QUEUE,
        ...answer('settingProposals', { proposals: [proposal()] }),
        ...answer('settingProposalDecide', { status: 'approved' }, { proposalId: PROPOSAL_ID }),
      },
    });
    const section = await screen.findByRole('region', { name: 'Settings to co-sign' });
    const card = within(section).getByRole('region', { name: 'Deposit: waiting for Ben’s co-sign' });
    expect(within(card).getByText('30% → 35%')).toBeInTheDocument();
    expect(within(card).getByText(/Asked for by Test Owner, .*: “Materials cost more”/)).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Co-sign and make it live' }));
    const decided = calls.find(
      (call) => call.method === 'POST' && call.path.endsWith(`/v1/settings/proposals/${PROPOSAL_ID}`),
    );
    expect(decided?.body).toEqual({ decision: 'approve' });
  });

  it('shows the asker it waiting, with nothing to press, and a second signer may co-sign the pay share', async () => {
    const settings = (pending: SettingProposalView): FounderSettingsView => ({
      groups: [
        {
          id: 'prices',
          title: 'Quotes and prices',
          settings: [
            {
              id: pending.settingId,
              label: pending.label,
              source: 'default',
              signer: pending.signer,
              summary: '50% of the labour',
              facts: [],
              edit: { percent: 50 },
              lastChange: null,
              pending,
            },
          ],
        },
      ],
    });
    const share = proposal({ settingId: 'pay_share', label: 'Handyman pay share', signer: 'second_signer' });
    const asker = renderApp({
      at: '/founder/settings',
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderSettings', settings({ ...share, canDecide: false })),
      },
    });
    expect(await screen.findByText('Waiting for a co-sign')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show handyman pay share' }));
    const card = screen.getByRole('region', { name: 'Handyman pay share: waiting for a second signer' });
    expect(within(card).queryByRole('button', { name: 'Co-sign and make it live' })).not.toBeInTheDocument();
    asker.unmount();

    renderApp({
      at: '/founder/settings',
      answers: {
        ...answer('me', meAs('admin', 'Test Admin')),
        ...answer('founderSettings', settings(share)),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show handyman pay share' }));
    expect(screen.getByRole('button', { name: 'Co-sign and make it live' })).toBeInTheDocument();
  });

  it('is asked for from the map of districts, and goes to Ben rather than live', async () => {
    const view: FounderSettingsView = {
      groups: [
        {
          id: 'area',
          title: 'Where we work and what we do',
          settings: [
            {
              id: 'service_area',
              label: 'Service area',
              source: 'default',
              signer: 'ben',
              summary: 'Not set',
              facts: [],
              edit: { districts: [] },
              lastChange: null,
              pending: null,
            },
          ],
        },
      ],
    };
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderSettings', view),
        ...answer(
          'founderSettingPreview',
          {
            previewKey: 'key-area',
            changes: [{ label: 'Districts', before: 'not set', after: 'NG1, NG2, S1' }],
            quotes: [],
            notes: ['Customers asking where we work are told: we cover Nottingham postcodes NG1 and NG2.'],
          },
          { settingId: 'service_area' },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show service area' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change service area' }));
    const map = screen.getByRole('group', { name: 'Postcode districts on the map' });
    await userEvent.click(within(map).getByRole('checkbox', { name: 'NG2' }));
    await userEvent.click(within(map).getByRole('checkbox', { name: 'NG1' }));
    expect(within(map).getByRole('checkbox', { name: 'NG1' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.type(
      screen.getByLabelText('Other districts, not on the map (separated by commas)'),
      's1',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Preview the change' }));
    expect(await screen.findByRole('button', { name: 'Send to Ben to co-sign' })).toBeInTheDocument();
    expect(calls.find((call) => call.path.endsWith('/service_area/preview'))?.body).toEqual({
      districts: ['NG1', 'NG2', 'S1'],
    });
  });
  it('removes a saved district outside the map when its text is deleted', async () => {
    const view: FounderSettingsView = {
      groups: [
        {
          id: 'area',
          title: 'Where we work and what we do',
          settings: [
            {
              id: 'service_area',
              label: 'Service area',
              source: 'default',
              signer: 'ben',
              summary: 'Not set',
              facts: [],
              edit: { districts: ['NG1', 'S1'] },
              lastChange: null,
              pending: null,
            },
          ],
        },
      ],
    };
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer('founderSettings', view),
        ...answer(
          'founderSettingPreview',
          {
            previewKey: 'key-area',
            changes: [{ label: 'Districts', before: 'not set', after: 'NG1, NG2, S1' }],
            quotes: [],
            notes: ['Customers asking where we work are told: we cover Nottingham postcodes NG1 and NG2.'],
          },
          { settingId: 'service_area' },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show service area' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change service area' }));
    const map = screen.getByRole('group', { name: 'Postcode districts on the map' });
    expect(within(map).getByRole('checkbox', { name: 'NG1' })).toHaveAttribute('aria-checked', 'true');
    const extra = screen.getByLabelText('Other districts, not on the map (separated by commas)');
    expect(extra).toHaveValue('S1');
    await userEvent.clear(extra);
    await userEvent.click(screen.getByRole('button', { name: 'Preview the change' }));
    expect(await screen.findByRole('button', { name: 'Send to Ben to co-sign' })).toBeInTheDocument();
    expect(calls.find((call) => call.path.endsWith('/service_area/preview'))?.body).toEqual({
      districts: ['NG1'],
    });
  });
});
