// @vitest-environment jsdom
/**
 * The founder's staff page: who holds which role and where each sign-in stands, and a page an
 * operator, who holds no roles.manage, cannot open. Source: the task goal for the staff screen.
 */
import type { StaffView } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
      invitationId: null,
      login: 'signed_in',
      inviteExpiresAt: null,
    },
    {
      partyId: '6f1d2a3b-0000-4000-8000-000000000002',
      name: 'Eli Example',
      contact: '+447700900123',
      roles: [],
      invitedAs: 'operator',
      invitationId: '00000000-0000-4000-8000-000000000a01',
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
    expect(
      within(list).getByRole('button', { name: 'Remove admin role from Dana Example' }),
    ).toBeInTheDocument();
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

  const DANA = staff.members[0]!.partyId;
  const owner = answer('me', meAs('owner', 'Test Owner'));

  it('invites by email with the chosen role and says whether it was sent', async () => {
    const { calls } = renderApp({
      at: '/founder/staff',
      answers: {
        ...owner,
        ...answer('founderStaff', staff),
        ...answer('founderStaffInvite', {
          partyId: DANA,
          role: 'operator',
          sent: false,
          joinPath: '/join/abc',
          expiresAt: '2026-11-02T10:00:00.000Z',
        }),
      },
    });
    const form = await screen.findByRole('form', { name: 'Invite a person' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Kit Example');
    await userEvent.type(within(form).getByLabelText('Email or phone'), 'kit@example.invalid');
    await userEvent.selectOptions(within(form).getByLabelText('Role'), 'operator');
    await userEvent.click(within(form).getByRole('button', { name: 'Invite' }));
    expect(await within(form).findByRole('status')).toHaveTextContent('could not be sent');
    expect(within(form).getByLabelText('Invitation link')).toHaveValue(`${window.location.origin}/join/abc`);
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({
      path: '/v1/founder/staff/invite',
      body: { name: 'Kit Example', email: 'kit@example.invalid', role: 'operator' },
    });
  });

  it('removes one role, or signs a person out everywhere, and shows a refusal for the last owner', async () => {
    const revoke = `POST /v1/founder/staff/${DANA}/revoke`;
    const { calls } = renderApp({
      at: '/founder/staff',
      answers: { ...owner, ...answer('founderStaff', staff), [revoke]: { partyId: DANA } },
    });
    const list = await screen.findByRole('region', { name: 'Staff' });
    await userEvent.click(within(list).getByRole('button', { name: 'Remove admin role from Dana Example' }));
    await userEvent.click(within(list).getByRole('button', { name: 'Sign Dana Example out everywhere' }));
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { what: 'role', role: 'admin' },
      { what: 'logins' },
    ]);
  });

  it('says why when the last owner cannot be removed', async () => {
    const revoke = `POST /v1/founder/staff/${DANA}/revoke`;
    renderApp({
      at: '/founder/staff',
      answers: {
        ...owner,
        ...answer('founderStaff', staff),
        [revoke]: new Response(JSON.stringify({ error: 'last_owner' }), { status: 409 }),
      },
    });
    const list = await screen.findByRole('region', { name: 'Staff' });
    await userEvent.click(within(list).getByRole('button', { name: 'Sign Dana Example out everywhere' }));
    expect(await within(list).findByRole('status')).toHaveTextContent('must keep an owner');
  });

  it('cancels a pending invitation without signing the person out', async () => {
    const ELI = staff.members[1]!.partyId;
    const { calls } = renderApp({
      at: '/founder/staff',
      answers: {
        ...owner,
        ...answer('founderStaff', staff),
        [`POST /v1/founder/staff/${ELI}/revoke`]: { partyId: ELI },
      },
    });
    const list = await screen.findByRole('region', { name: 'Staff' });
    await userEvent.click(
      within(list).getByRole('button', { name: 'Cancel Eli Example’s invitation as operator' }),
    );
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { what: 'invitation', invitationId: '00000000-0000-4000-8000-000000000a01' },
    ]);
  });
});
