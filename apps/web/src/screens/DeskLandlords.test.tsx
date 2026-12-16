// @vitest-environment jsdom
/**
 * Ben's Landlords view. The intent is change 1 of the approved landlord plan (homes): rows show a
 * landlord's homes, open repairs and when Ben last spoke to them, with those to ring marked; Ben adds
 * a landlord, and a tenant who moves out is recorded. And piece 3 of the approved plan (HAO-895): a
 * strip of how far landlords have come, "each number filters the list below to those landlords, and a
 * second row splits them by tag". Everyone here is invented, on Ofcom's drama numbers.
 */
import type { LandlordView } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

const LANDLORD = '00000000-0000-4000-8000-000000000931';
const HOME = '00000000-0000-4000-8000-000000000932';
const TENANCY = '00000000-0000-4000-8000-000000000933';

const view: LandlordView = {
  landlordId: LANDLORD,
  name: 'Robin Example',
  kind: 'landlord',
  homes: [
    {
      propertyId: HOME,
      address: '14 Test Road, Beeston, NG9 2AB',
      ownerName: null,
      tenants: [{ tenancyId: TENANCY, name: 'Sam Example', mobile: '+447700900931', welcomedAt: null }],
      movedOut: [],
      visits: { open: null, done: [] },
      papers: [],
      file: { access: { getting_in: null, parking: null }, places: [], inventory: [] },
    },
  ],
  signIn: { state: 'none', expiresAt: null },
  openRepairs: 2,
  lastSpokeAt: null,
  ring: { why: 'joined', dueAt: '2026-10-01T09:00:00.000Z', due: true },
  mobile: '+447700900932',
  joinedAt: '2026-10-01T09:00:00.000Z',
  linkExpiresAt: null,
  welcomeReady: false,
  repairs: [],
  notes: [],
};
const row = {
  landlordId: LANDLORD,
  name: view.name,
  kind: view.kind,
  homes: 1,
  openRepairs: 2,
  lastSpokeAt: null,
  ring: view.ring,
  from: null as string | null,
  sent: false,
  confirmed: false,
  joined: false,
  paidMonth: false,
  foundingHomes: 0,
  foundingPaying: 0,
};
const base = {
  ...answer('me', meAs('operator')),
  ...answer('deskLandlords', { landlords: [row] }),
  ...answer('deskLandlord', view, { landlordId: LANDLORD }),
};

describe('the landlords', () => {
  // The desk hub's approved plan: Landlords is a view of Today, with those due a call first.
  it('lists those due a call first, each with their homes, open repairs and last call', async () => {
    const settled = {
      ...row,
      landlordId: '00000000-0000-4000-8000-000000000941',
      name: 'Alex Example',
      openRepairs: 0,
      lastSpokeAt: '2026-10-05T09:00:00.000Z',
      ring: { ...row.ring, dueAt: '2026-11-02T09:00:00.000Z', due: false },
    };
    renderApp({
      answers: { ...base, ...answer('deskLandlords', { landlords: [settled, row] }) },
      at: '/desk/landlords',
    });
    const due = await screen.findByRole('list', { name: 'Due a call' });
    const entry = within(due).getByRole('link', { name: /Robin Example/ });
    expect(entry).toHaveTextContent('Ring now: just joined');
    expect(entry).toHaveTextContent('1 home · 2 open repairs · not spoken to yet');
    expect(entry).toHaveAttribute('href', `/desk/landlords/${LANDLORD}`);
    const rest = screen.getByRole('list', { name: 'Everyone else' });
    expect(within(rest).getByRole('link', { name: /Alex Example/ })).toHaveTextContent(
      '1 home · 0 open repairs',
    );
    expect(within(due).queryByRole('link', { name: /Alex Example/ })).toBeNull();
    expect(due.compareDocumentPosition(rest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      within(screen.getByRole('navigation', { name: 'Desk views' })).getByRole('link', { name: 'Landlords' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('counts each step towards a paid month, and filters the list by a number and a tag', async () => {
    const landlord = (n: number, name: string, with_: Partial<typeof row>) => ({
      ...row,
      landlordId: `00000000-0000-4000-8000-00000000094${n}`,
      name,
      homes: 0,
      ...with_,
    });
    renderApp({
      at: '/desk/landlords',
      answers: {
        ...base,
        ...answer('deskLandlords', {
          landlords: [
            landlord(1, 'Asha Example', { from: 'ben', sent: true }),
            landlord(2, 'Ravi Example', { from: 'empo', sent: true, confirmed: true, homes: 1 }),
            landlord(3, 'Mira Example', {
              from: 'ben',
              homes: 3,
              joined: true,
              paidMonth: true,
              foundingHomes: 3,
              foundingPaying: 2,
            }),
          ],
        }),
      },
    });
    const strip = await screen.findByRole('region', { name: 'Proof scoreboard' });
    const names = () => [...document.querySelectorAll('.dtm-title')].map((node) => node.textContent).sort();
    const number = (label: RegExp) => within(strip).getByRole('button', { name: label });
    const tags = () =>
      within(within(strip).getByRole('group', { name: 'By tag' }))
        .getAllByRole('button')
        .map((button) => button.textContent);

    expect(number(/Sent the form/)).toHaveTextContent('2');
    expect(number(/Confirmed number/)).toHaveTextContent('1');
    expect(number(/Added a home/)).toHaveTextContent('2');
    expect(number(/Joined the plan/)).toHaveTextContent('1');
    expect(number(/Paid a full month/)).toHaveTextContent('1');
    expect(number(/Founding homes/)).toHaveTextContent('3 of 50');
    expect(number(/Founding homes/)).toHaveTextContent('2 paying a full month');

    await userEvent.click(number(/Added a home/));
    expect(names()).toEqual(['Mira Example', 'Ravi Example']);
    expect(tags()).toEqual(['All 2', 'ben 1', 'empo 1']);

    await userEvent.click(within(strip).getByRole('button', { name: 'ben 1' }));
    expect(names()).toEqual(['Mira Example']);
    expect(number(/Sent the form/)).toHaveTextContent('1');

    // The same number again lets the step go and keeps the tag.
    await userEvent.click(number(/Added a home/));
    expect(names()).toEqual(['Asha Example', 'Mira Example']);
  });

  it('adds a landlord from the button and opens their page', async () => {
    const { calls, path } = renderApp({
      at: '/desk/landlords',
      answers: {
        ...base,
        ...answer('deskLandlords', { landlords: [] }),
        ...answer('deskAddLandlord', { landlordId: LANDLORD }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Add landlord' }));
    const form = screen.getByRole('form', { name: 'Add a landlord' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Robin Example');
    await userEvent.type(within(form).getByLabelText('Mobile'), '07700 900932');
    await userEvent.click(within(form).getByRole('button', { name: 'Save landlord' }));
    await waitFor(() => expect(path()).toBe(`/desk/landlords/${LANDLORD}`));
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        path: '/v1/desk/landlords',
        body: { name: 'Robin Example', mobile: '07700 900932', kind: 'landlord' },
      }),
    ]);
  });

  it('records a tenant moving out only on the second press, and says the welcome is still waiting', async () => {
    const { calls } = renderApp({
      at: `/desk/landlords/${LANDLORD}`,
      answers: { ...base, ...answer('deskMoveOut', { ok: true }, { tenancyId: TENANCY }) },
    });
    const tenants = await screen.findByRole('list', { name: 'Tenants at 14 Test Road, Beeston, NG9 2AB' });
    expect(tenants).toHaveTextContent('Sam Example');
    expect(tenants).toHaveTextContent('Welcome not sent yet');
    expect(screen.getByText(/Welcome messages wait until WhatsApp has approved/)).toBeInTheDocument();
    const posted = () => calls.filter((call) => call.method === 'POST').map((call) => call.path);
    await userEvent.click(within(tenants).getByRole('button', { name: 'Moved out' }));
    expect(posted()).toEqual([]);
    await userEvent.click(within(tenants).getByRole('button', { name: 'Yes, Sam Example has moved out' }));
    await waitFor(() => expect(posted()).toEqual([`/v1/desk/tenancies/${TENANCY}/move-out`]));
  });

  it('opens a home’s record from the landlord’s home', async () => {
    const { path } = renderApp({ at: `/desk/landlords/${LANDLORD}`, answers: base });
    await userEvent.click(await screen.findByRole('link', { name: 'Open the home record' }));
    await waitFor(() => expect(path()).toBe(`/desk/homes/${HOME}`));
  });

  // Piece 4 of the approved landlord offer plan: the home's access notes show in its file, which Ben edits.
  it('shows Ben the home’s access notes in its file and saves a place through his route', async () => {
    const withFile: LandlordView = {
      ...view,
      homes: [
        {
          ...view.homes[0]!,
          file: {
            access: { getting_in: 'Key safe by the gate', parking: null },
            places: [
              {
                kind: 'stopcock',
                where: 'Under the stairs',
                note: 'Turn clockwise',
                updatedAt: view.joinedAt,
              },
            ],
            inventory: [],
          },
        },
      ],
    };
    const { calls } = renderApp({
      at: `/desk/landlords/${LANDLORD}`,
      answers: {
        ...base,
        ...answer('deskLandlord', withFile, { landlordId: LANDLORD }),
        ...answer('deskHomeSetPlace', { ok: true }, { landlordId: LANDLORD, propertyId: HOME }),
      },
    });
    await userEvent.click(await screen.findByText('Home file'));
    expect(await screen.findByText('Getting in: Key safe by the gate')).toBeInTheDocument();
    const where = screen.getByDisplayValue('Under the stairs');
    await userEvent.clear(where);
    await userEvent.type(where, 'Behind the boiler');
    await userEvent.click(screen.getByRole('button', { name: 'Save Stopcock (water shut-off)' }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        expect.objectContaining({
          path: `/v1/desk/landlords/${LANDLORD}/homes/${HOME}/places`,
          body: { kind: 'stopcock', where: 'Behind the boiler', note: 'Turn clockwise' },
        }),
      ]),
    );
  });
});
