// @vitest-environment jsdom
/**
 * Your homes on a landlord's private link, and with no session at all. The intent is piece 1 of the
 * captain's approved plan for landlords without a login: the link becomes a session and opens Your
 * homes, a new landlord adds homes there, "the old link page gives way to Your homes", and Your homes
 * with no session offers "Send me my private link". Everyone here is invented, on Ofcom's drama
 * numbers.
 */
import {
  LANDLORD_SEND_LINK_API_PATH,
  LANDLORD_SESSION_API_PATH,
  type MyHome,
  type MyLandlordView,
} from '@handy-os/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { answer, fakeApi, refusal, renderApp, type Answers } from '../test/harness';
import { LandlordApp } from './LandlordApp';

const TOKEN = 'A'.repeat(22) + 'b'.repeat(22);
const OPEN = `POST ${LANDLORD_SESSION_API_PATH}`;
const home: MyHome = {
  propertyId: '00000000-0000-4000-8000-000000000941',
  address: '14 Test Road, Beeston, NG9 2AB',
  ownerName: null,
  bedrooms: null,
  letRooms: null,
  dwellingType: null,
  noGas: false,
  rental: null,
  tenants: [{ name: 'Sam Example', mobile: '+447700900941' }],
  openRepairs: 0,
  papers: [],
  yearPence: 0,
  nightVisits: [],
  file: { access: { getting_in: null, parking: null }, places: [], inventory: [] },
};
const view: MyLandlordView = {
  name: 'Robin Example',
  business: 'Handy Services',
  manager: false,
  whatsapp: null,
  repairs: [],
  homes: [home],
  visits: [],
  sorted: [],
  wishes: [],
  costs: [],
};
const linked = (shown: MyLandlordView = view): Answers => ({
  [OPEN]: { ok: true },
  ...answer('myLandlord', shown),
});

function open(answers: Answers, { token, at }: { token?: string; at: string }) {
  const api = fakeApi(answers);
  const location = memoryLocation({ path: at, record: true });
  render(
    <Router hook={location.hook}>
      <LandlordApp token={token} api={{ fetch: api.fetch }} />
    </Router>,
  );
  return { calls: api.calls, path: () => location.history?.at(-1) };
}
const openLink = (answers: Answers) => open(answers, { token: TOKEN, at: `/landlord/${TOKEN}` });
const posts = (calls: ReturnType<typeof open>['calls']) => calls.filter((call) => call.method === 'POST');

describe('a landlord’s private link', () => {
  it('opens Your homes on its session and drops the token from the address', async () => {
    const { calls, path } = openLink(linked());

    expect(await screen.findByRole('navigation', { name: 'Your homes' })).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Nothing needs you right now.' }),
    ).toBeInTheDocument();
    expect(path()).toBe('/my-homes');
    expect(screen.getByText(/Do not forward your link/)).toBeInTheDocument();
    expect(posts(calls)).toEqual([
      expect.objectContaining({ path: LANDLORD_SESSION_API_PATH, body: { token: TOKEN } }),
    ]);
    // The cookie is the whole credential: no sign-in's header goes with a read.
    expect(calls.find((call) => call.path === '/v1/landlord')!.headers).not.toHaveProperty('authorization');
  });

  it('saves a pasted list and leaves in the box only the lines to put right', async () => {
    const bad = '2 Sample Street, Sam Example';
    const { calls } = open(
      {
        ...linked(),
        'POST /v1/landlord/home-list': { saved: 1, refused: [{ line: 2, text: bad, why: 'address' }] },
      },
      { at: '/my-homes/homes' },
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Add a home' }));
    const form = screen.getByRole('form', { name: 'Paste a list of homes' });
    const box = within(form).getByLabelText('Your list');
    const pasted = `3 Sample Street, Derby, DE1 1AA\n${bad}`;
    await userEvent.type(box, pasted);
    await userEvent.click(within(form).getByRole('button', { name: 'Add these homes' }));

    expect(await within(form).findByText('1 home saved.')).toBeInTheDocument();
    expect(box).toHaveValue(bad);
    expect(within(form).getByRole('list', { name: 'Lines not saved' })).toHaveTextContent(bad);
    expect(posts(calls)).toEqual([
      expect.objectContaining({ path: '/v1/landlord/home-list', body: { text: pasted } }),
    ]);
  });

  it('walks a landlord with no homes through adding a home and its tenant, then shows the page', async () => {
    // The read keeps answering with no homes: the slides must not give way when a save re-reads it.
    const { calls } = openLink({
      ...linked({ ...view, homes: [] }),
      'POST /v1/landlord/homes': { propertyId: '00000000-0000-4000-8000-000000000942' },
    });

    await userEvent.click(await screen.findByRole('button', { name: 'Start' }));
    const adding = await screen.findByRole('form', { name: 'Add a home' });
    // A slide cannot be passed without an address.
    await userEvent.click(within(adding).getByRole('button', { name: 'Next' }));
    expect(within(adding).getByRole('alert')).toHaveTextContent('Give the full address');
    await userEvent.type(within(adding).getByLabelText('Address'), '3 Sample Street, Derby, DE1 1AA');
    await userEvent.click(within(adding).getByRole('button', { name: 'Next' }));

    const tenants = await screen.findByRole('form', { name: 'Add the tenants' });
    await userEvent.type(within(tenants).getByLabelText("Tenant's name"), 'Alex Example');
    await userEvent.type(within(tenants).getByLabelText("Tenant's phone"), '07700 900500');
    await userEvent.click(within(tenants).getByRole('button', { name: 'Save this home' }));

    const done = await screen.findByRole('list', { name: 'Homes you have added' });
    expect(done).toHaveTextContent('3 Sample Street, Derby, DE1 1AA');
    expect(done).toHaveTextContent('Alex Example');
    expect(posts(calls).filter((call) => call.path === '/v1/landlord/homes')).toEqual([
      expect.objectContaining({
        body: {
          address: '3 Sample Street, Derby, DE1 1AA',
          ownerName: null,
          tenants: [{ name: 'Alex Example', mobile: '07700 900500' }],
        },
      }),
    ]);

    await userEvent.click(screen.getByRole('button', { name: "I'm done" }));
    expect(await screen.findByRole('navigation', { name: 'Your homes' })).toBeInTheDocument();
  });

  it('keeps the slide and says so when the home is not saved', async () => {
    openLink({
      ...linked({ ...view, homes: [] }),
      'POST /v1/landlord/homes': refusal(422, 'home_held_by_another'),
    });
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
    openLink(linked());
    // The greeting comes with their homes; the tabs are there before them.
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Nothing needs you right now.' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
  });

  it('closes the page on this device when asked to', async () => {
    const { calls } = openLink({ ...linked(), [`DELETE ${LANDLORD_SESSION_API_PATH}`]: { ok: true } });
    await userEvent.click(await screen.findByRole('button', { name: /Robin Example/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Close my page on this device' }));

    expect(
      await screen.findByRole('heading', { name: 'You have closed your private page' }),
    ).toBeInTheDocument();
    expect(calls).toContainEqual(
      expect.objectContaining({ method: 'DELETE', path: LANDLORD_SESSION_API_PATH }),
    );
  });

  it('says so when the link has run out, and offers to send another', async () => {
    openLink({ [OPEN]: refusal(404, 'not_found') });
    expect(await screen.findByRole('heading', { name: 'This link has run out' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send me my private link' })).toBeInTheDocument();
  });

  it('offers another when the session no longer opens the page', async () => {
    open({ '/v1/landlord': refusal(401, 'unauthenticated') }, { at: '/my-homes' });
    expect(await screen.findByRole('heading', { name: 'Your private page has closed' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send me my private link' })).toBeInTheDocument();
  });
});

describe('Your homes with no session', () => {
  const signedOut = (answers: Answers = {}) =>
    renderApp({ session: { status: 'signed_out' }, at: '/my-homes', answers });

  it('sends the private link to the number typed, in words that say nothing about whose it is', async () => {
    const { calls } = signedOut({ [`POST ${LANDLORD_SEND_LINK_API_PATH}`]: { ok: true } });

    await userEvent.type(screen.getByLabelText('Mobile'), '07700 900941');
    await userEvent.click(screen.getByRole('button', { name: 'Send me my private link' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'If that is the number we hold for a landlord, a private link is on its way to it.',
    );
    expect(posts(calls)).toEqual([
      expect.objectContaining({ path: LANDLORD_SEND_LINK_API_PATH, body: { mobile: '07700 900941' } }),
    ]);
  });

  it('keeps the sign-in for a landlord who has one', async () => {
    signedOut();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in instead' }));
    expect(screen.getByText('Sign in with the fake provider')).toBeInTheDocument();
  });
});
