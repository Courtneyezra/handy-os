// @vitest-environment jsdom
/**
 * The founder's staff page: who holds which role and where each sign-in stands, and a page an
 * operator, who holds no roles.manage, cannot open. Source: the task goal for the staff screen.
 */
import type { StaffView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const staff: StaffView = {
  members: [
    {
      partyId: '6f1d2a3b-0000-4000-8000-000000000001',
      name: 'Dana Example',
      contact: 'dana@example.invalid',
      roles: ['admin'],
      invitedAs: null,
      login: 'signed_in',
      inviteExpiresAt: null,
    },
    {
      partyId: '6f1d2a3b-0000-4000-8000-000000000002',
      name: 'Eli Example',
      contact: '+447700900123',
      roles: [],
      invitedAs: 'operator',
      login: 'invited',
      inviteExpiresAt: '2026-11-02T10:00:00.000Z',
    },
  ],
};

describe('the staff page', () => {
  it('lists each person with their role and sign-in state', async () => {
    renderApp({
      at: '/founder/staff',
      answers: { ...answer('me', meAs('owner', 'Test Owner')), ...answer('founderStaff', staff) },
    });
    const list = await screen.findByRole('region', { name: 'Staff' });
    expect(within(list).getByText('Dana Example')).toBeInTheDocument();
    expect(within(list).getByText('Admin')).toBeInTheDocument();
    expect(within(list).getByText('Signed in')).toBeInTheDocument();
    expect(within(list).getByText('Invited as Operator')).toBeInTheDocument();
    expect(within(list).getByText('Invited')).toBeInTheDocument();
    expect(screen.getByRole('form', { name: 'Invite a person' })).toBeInTheDocument();
  });

  it('is not an address for an operator', async () => {
    renderApp({
      at: '/founder/staff',
      answers: { ...answer('me', meAs('operator', 'Test Operator')), ...answer('founderStaff', staff) },
    });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
    expect(screen.queryByText('Dana Example')).not.toBeInTheDocument();
  });
});
