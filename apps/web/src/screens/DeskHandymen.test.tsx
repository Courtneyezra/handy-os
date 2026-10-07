// @vitest-environment jsdom
/** The handymen, read only. Onboarded people come first. Documents that are not on record stay off file. */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const people = [
  {
    partyId: '00000000-0000-4000-8000-000000000901',
    name: 'Test Handyman',
    stage: 'onboarded' as const,
    identityOnFile: false,
    insuranceOnFile: false,
    insuranceExpiresOn: null,
  },
  {
    partyId: '00000000-0000-4000-8000-000000000902',
    name: 'Test Handyman Two',
    stage: 'applied' as const,
    identityOnFile: false,
    insuranceOnFile: false,
    insuranceExpiresOn: null,
  },
];

describe('the handymen', () => {
  it('shows who can be offered work, and offers no way to change them', async () => {
    renderApp({
      answers: { ...answer('me', meAs('operator')), ...answer('deskHandymen', { people }) },
      at: '/desk/handymen',
    });
    const list = await screen.findByRole('list', { name: 'Handymen' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Test Handyman');
    expect(rows[0]).toHaveTextContent('Onboarded');
    expect(rows[0]).toHaveTextContent('Identity: Not on file');
    expect(rows[0]).toHaveTextContent('Insurance: Not on file');
    expect(rows[1]).toHaveTextContent('Test Handyman Two');
    expect(rows[1]).toHaveTextContent('Applied');
    expect(within(list).queryByRole('button')).not.toBeInTheDocument();
  });
});
