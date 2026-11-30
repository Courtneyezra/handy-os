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

  const areaView = (
    areas: { name: string; districts: string[]; places: string[] }[],
  ): FounderSettingsView => ({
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
            summary: 'Nottingham, Derby',
            facts: [],
            edit: { areas },
            lastChange: null,
            pending: null,
          },
        ],
      },
    ],
  });
  const areaPreview = answer(
    'founderSettingPreview',
    {
      previewKey: 'key-area',
      changes: [{ label: 'Derby', before: 'DE1', after: 'DE1, DE21 to DE24; Mickleover' }],
      quotes: [],
      notes: [
        'Customers asking where we work are told: we cover Nottingham, Derby and the surrounding areas.',
      ],
    },
    { settingId: 'service_area' },
  );

  it('edits an area’s districts and places, takes a run of districts, and goes to Ben rather than live', async () => {
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer(
          'founderSettings',
          areaView([
            { name: 'Nottingham', districts: ['NG1'], places: ['Beeston'] },
            { name: 'Derby', districts: ['DE1'], places: [] },
          ]),
        ),
        ...areaPreview,
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show service area' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change service area' }));
    const derby = screen.getByRole('group', { name: 'Area Derby' });
    const districts = within(derby).getByLabelText('Postcode districts (commas between, a run as DE21-DE24)');
    expect(districts).toHaveValue('DE1');
    await userEvent.type(districts, ', de21-de24');
    await userEvent.type(
      within(derby).getByLabelText('Towns, villages and neighbourhoods (commas between)'),
      'Mickleover,  Darley   Abbey',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Preview the change' }));
    expect(await screen.findByRole('button', { name: 'Send to Ben to co-sign' })).toBeInTheDocument();
    expect(calls.find((call) => call.path.endsWith('/service_area/preview'))?.body).toEqual({
      areas: [
        { name: 'Nottingham', districts: ['NG1'], places: ['Beeston'] },
        {
          name: 'Derby',
          districts: ['DE1', 'DE21', 'DE22', 'DE23', 'DE24'],
          places: ['Mickleover', 'Darley Abbey'],
        },
      ],
    });
  });

  it('adds an area and removes one, and holds back a district that is not one', async () => {
    const { calls } = renderApp({
      at: '/founder/settings',
      answers: {
        ...answer('me', meAs('owner', 'Test Owner')),
        ...answer(
          'founderSettings',
          areaView([
            { name: 'Nottingham', districts: ['NG1'], places: [] },
            { name: 'Derby', districts: ['DE1'], places: [] },
          ]),
        ),
        ...areaPreview,
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show service area' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change service area' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Derby' }));
    expect(screen.queryByRole('group', { name: 'Area Derby' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add an area' }));
    const added = screen.getByRole('group', { name: 'New area' });
    await userEvent.type(within(added).getByLabelText('Area name, as customers say it'), 'Long Eaton');
    const districts = within(added).getByLabelText('Postcode districts (commas between, a run as DE21-DE24)');
    await userEvent.type(districts, 'Long Eaton');
    expect(screen.getByText('A district is an outward code such as NG7 or DE23.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview the change' })).toBeDisabled();
    await userEvent.clear(districts);
    await userEvent.type(districts, 'NG10');
    await userEvent.click(screen.getByRole('button', { name: 'Preview the change' }));
    expect(await screen.findByRole('button', { name: 'Send to Ben to co-sign' })).toBeInTheDocument();
    expect(calls.find((call) => call.path.endsWith('/service_area/preview'))?.body).toEqual({
      areas: [
        { name: 'Nottingham', districts: ['NG1'], places: [] },
        { name: 'Long Eaton', districts: ['NG10'], places: [] },
      ],
    });
  });
});
