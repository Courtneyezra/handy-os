// @vitest-environment jsdom
/**
 * The form behind a landlord's link. The intent is change 1 of the approved landlord plan (homes):
 * the landlord gets a link and fills in homes and tenants, and a pasted list works for many homes.
 * Everyone here is invented, on Ofcom's drama numbers.
 */
import { LANDLORD_FORM_API_PATH, type LandlordFormView } from '@handy-os/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeApi, refusal } from '../test/harness';
import { LandlordApp } from './LandlordApp';

const TOKEN = 'A'.repeat(22) + 'b'.repeat(22);
const ROOT = `${LANDLORD_FORM_API_PATH}/${TOKEN}`;
const view: LandlordFormView = {
  name: 'Robin',
  business: 'Handy Services',
  kind: 'landlord',
  homes: [
    {
      propertyId: '00000000-0000-4000-8000-000000000941',
      address: '14 Test Road, Beeston, NG9 2AB',
      ownerName: null,
      tenants: [{ name: 'Sam Example', mobileEnding: '941' }],
      visit: null,
    },
  ],
};

function open(answers: Record<string, unknown>) {
  const api = fakeApi(answers);
  render(<LandlordApp token={TOKEN} api={{ fetch: api.fetch }} />);
  return api.calls;
}

describe('the landlord’s own form', () => {
  it('shows their homes with only the end of a tenant’s number', async () => {
    open({ [ROOT]: view });
    const homes = await screen.findByRole('list', { name: 'Homes you have added' });
    expect(homes).toHaveTextContent('14 Test Road, Beeston, NG9 2AB');
    expect(homes).toHaveTextContent('Sam Example, phone ending 941');
  });

  it('saves a pasted list and leaves in the box only the lines to put right', async () => {
    const bad = '2 Sample Street, Sam Example';
    const calls = open({
      [ROOT]: view,
      [`POST ${ROOT}/list`]: { saved: 1, refused: [{ line: 2, text: bad, why: 'address' }] },
    });
    const form = await screen.findByRole('form', { name: 'Paste a list of homes' });
    const box = within(form).getByLabelText('Your list');
    const pasted = `3 Sample Street, Derby, DE1 1AA\n${bad}`;
    await userEvent.type(box, pasted);
    await userEvent.click(within(form).getByRole('button', { name: 'Add these homes' }));
    expect(await within(form).findByText('1 home saved.')).toBeInTheDocument();
    expect(box).toHaveValue(bad);
    expect(within(form).getByRole('list', { name: 'Lines not saved' })).toHaveTextContent(bad);
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({ path: `${ROOT}/list`, body: { text: pasted } }),
    ]);
  });

  it('says so when the link has run out', async () => {
    open({ [ROOT]: refusal(404, 'not_found') });
    expect(await screen.findByRole('heading', { name: 'This link has run out' })).toBeInTheDocument();
  });
});
