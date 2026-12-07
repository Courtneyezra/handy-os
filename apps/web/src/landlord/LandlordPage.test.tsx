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

  it('walks a landlord with no homes through adding a home and its tenant, then shows the page', async () => {
    const empty: LandlordFormView = { ...view, homes: [] };
    // The read keeps answering with no homes: the slides must not give way when a save re-reads it.
    const api = fakeApi({
      [ROOT]: empty,
      [`POST ${ROOT}/homes`]: { propertyId: '00000000-0000-4000-8000-000000000942' },
    });
    render(<LandlordApp token={TOKEN} api={{ fetch: api.fetch }} />);

    expect(await screen.findByRole('heading', { name: 'Hello Robin' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    const home = await screen.findByRole('form', { name: 'Add a home' });
    // A slide cannot be passed without an address.
    await userEvent.click(within(home).getByRole('button', { name: 'Next' }));
    expect(within(home).getByRole('alert')).toHaveTextContent('Give the full address');
    await userEvent.type(within(home).getByLabelText('Address'), '3 Sample Street, Derby, DE1 1AA');
    await userEvent.click(within(home).getByRole('button', { name: 'Next' }));

    const tenants = await screen.findByRole('form', { name: 'Add the tenants' });
    await userEvent.type(within(tenants).getByLabelText("Tenant's name"), 'Alex Example');
    await userEvent.type(within(tenants).getByLabelText("Tenant's phone"), '07700 900500');
    await userEvent.click(within(tenants).getByRole('button', { name: 'Save this home' }));

    const done = await screen.findByRole('list', { name: 'Homes you have added' });
    expect(done).toHaveTextContent('3 Sample Street, Derby, DE1 1AA');
    expect(done).toHaveTextContent('Alex Example');
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        path: `${ROOT}/homes`,
        body: {
          address: '3 Sample Street, Derby, DE1 1AA',
          ownerName: null,
          tenants: [{ name: 'Alex Example', mobile: '07700 900500' }],
        },
      }),
    ]);

    await userEvent.click(screen.getByRole('button', { name: "I'm done" }));
    expect(await screen.findByRole('heading', { name: 'Add a home' })).toBeInTheDocument();
  });

  it('keeps the slide and says so when the home is not saved', async () => {
    const api = fakeApi({
      [ROOT]: { ...view, homes: [] },
      [`POST ${ROOT}/homes`]: refusal(422, 'home_held_by_another'),
    });
    render(<LandlordApp token={TOKEN} api={{ fetch: api.fetch }} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Start' }));
    await userEvent.type(await screen.findByLabelText('Address'), '3 Sample Street, Derby, DE1 1AA');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Save this home' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That home is already held for another landlord.',
    );
    expect(screen.getByRole('form', { name: 'Add the tenants' })).toBeInTheDocument();
  });

  it('goes straight to the page for a landlord who has homes', async () => {
    open({ [ROOT]: view });
    expect(await screen.findByRole('heading', { name: 'Add a home' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
  });

  it('says so when the link has run out', async () => {
    open({ [ROOT]: refusal(404, 'not_found') });
    expect(await screen.findByRole('heading', { name: 'This link has run out' })).toBeInTheDocument();
  });
});
