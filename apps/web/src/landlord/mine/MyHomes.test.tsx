// @vitest-environment jsdom
/**
 * The signed-in landlord's page. The intent is change 3 of the approved landlord plan: Repairs, Homes
 * and Visits, those needing a yes first and approved on the quote page, the tenant's messages, costs
 * to download, and a page that works from the keyboard. Who may read what is the API's, proved there.
 * Everyone here is invented, on Ofcom's drama numbers.
 */
import type { MyLandlordView, MyRepair } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { meAs } from '../../test/fixtures';
import { answer, renderApp } from '../../test/harness';

const id = (n: number) => `00000000-0000-4000-8000-000000000${n}`;
const HINGE = id(961);
const TAP = id(962);
const HOME = id(963);
const EMPTY_HOME = id(964);
const NEW_HOME = id(965);
const QUOTE = '/quote/test-quote-link';
const ADDRESS = '14 Test Road, Beeston, NG9 2AB';
const tenant = { name: 'Maya Example', mobile: '+447700900962', movedOut: false };

const priced: MyRepair = {
  jobId: HINGE,
  title: 'Back door hinge is loose',
  propertyId: HOME,
  address: ADDRESS,
  state: 'needs_yes',
  step: 'priced',
  tenant,
  reportedAt: '2026-12-03T09:00:00.000Z',
  price: { totalPence: 14400, days: [{ day: '2026-12-08', slot: 'am' }], lapsed: false },
  quotePath: QUOTE,
  toConfirm: false,
  booking: null,
  paidPence: 0,
  invoicePence: null,
  finishedAt: null,
  confirmed: false,
};
const booked: MyRepair = {
  ...priced,
  jobId: TAP,
  title: 'Kitchen tap drips',
  state: 'booked',
  step: 'booked',
  price: null,
  booking: { day: '2026-12-09', handyman: 'Sam' },
  paidPence: 4300,
};

const view: MyLandlordView = {
  name: 'Priya Example',
  business: 'Handy Services',
  manager: false,
  whatsapp: '+447700900960',
  repairs: [priced, booked],
  homes: [
    {
      propertyId: HOME,
      address: ADDRESS,
      tenants: [{ name: tenant.name, mobile: tenant.mobile }],
      openRepairs: 2,
      papers: [
        {
          paperId: id(966),
          kind: 'gas_safety',
          dueOn: '2027-01-15',
          due: true,
          overdue: false,
          url: 'https://files.invalid/gas.pdf',
        },
      ],
      yearPence: 4300,
    },
    {
      propertyId: EMPTY_HOME,
      address: '8 Test Close, Beeston, NG9 2AB',
      tenants: [],
      openRepairs: 0,
      papers: [],
      yearPence: 0,
    },
  ],
  visits: [],
  costs: [
    {
      paidOn: '2026-12-04',
      address: ADDRESS,
      repair: '=Kitchen "tap"',
      invoiceNumber: 12,
      amountPence: 4300,
    },
  ],
};

const base = { ...answer('me', meAs('landlord')), ...answer('myLandlord', view) };

describe('a signed-in landlord’s repairs', () => {
  it('draws the price needing a yes with its approval on the quote page, and the booked day', async () => {
    renderApp({ answers: base, at: '/my-homes' });
    const list = await screen.findByRole('list', { name: 'Repairs' });
    expect(screen.getByText('Priya Example, 2 homes')).toBeInTheDocument();
    const [first, second] = within(list)
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.closest('li')!);
    expect(first).toHaveTextContent('Needs your yes');
    expect(first).toHaveTextContent('£144');
    expect(first).toHaveTextContent('Maya can be in Tue 8 Dec, morning.');
    expect(within(first!).getByRole('link', { name: 'Approve £144' })).toHaveAttribute('href', QUOTE);
    expect(within(first!).getByRole('link', { name: '07700 900962' })).toHaveAttribute(
      'href',
      'tel:+447700900962',
    );
    expect(within(first!).getByRole('link', { name: 'Ask Handy' })).toHaveAttribute(
      'href',
      expect.stringContaining('wa.me/447700900960'),
    );
    expect(second).toHaveTextContent('9 December 2026');
    expect(second).toHaveTextContent("Sam is doing it. You don't need to do anything.");
    expect(second).toHaveTextContent('Approved, and £43 paid');
    expect(within(second!).queryByRole('link', { name: /Approve/ })).toBeNull();
  });

  it('opens a repair from the keyboard and shows the tenant’s messages without kept words', async () => {
    const { path } = renderApp({
      at: '/my-homes',
      answers: {
        ...base,
        ...answer(
          'myRepair',
          {
            repair: priced,
            whatsapp: null,
            messages: [
              { from: 'tenant', at: '2026-12-03T09:00:00.000Z', kind: 'message', body: 'The hinge is loose' },
              { from: 'tenant', at: '2026-12-03T09:05:00.000Z', kind: 'call', body: '' },
              { from: 'tenant', at: '2026-12-03T09:10:00.000Z', kind: 'withheld', body: '' },
            ],
            messagesHeld: null,
            photos: [],
            invoice: null,
          },
          { jobId: HINGE },
        ),
      },
    });
    const title = await screen.findByRole('link', { name: priced.title });
    for (let presses = 0; presses < 20 && document.activeElement !== title; presses++) await userEvent.tab();
    expect(title).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(path()).toBe(`/my-homes/repairs/${HINGE}`));
    const messages = await screen.findByRole('region', { name: "Maya's messages" });
    const rows = within(messages).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('The hinge is loose');
    expect(rows[1]).toHaveTextContent('A phone call');
    expect(rows[2]).toHaveTextContent('A message Handy keeps to itself');
    expect(screen.queryByRole('link', { name: 'Ask Handy' })).toBeNull();
  });
});

describe('a signed-in landlord’s homes', () => {
  it('shows what is open, the paper due and an empty home', async () => {
    renderApp({ answers: base, at: '/my-homes/homes' });
    const list = await screen.findByRole('list', { name: 'Homes' });
    const [let_, empty] = within(list)
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.closest('li')!);
    expect(let_).toHaveTextContent('2 repairs open');
    expect(let_).toHaveTextContent('Gas check due 15 January 2027');
    expect(let_).toHaveTextContent('Paid for repairs this year: £43');
    expect(
      within(let_!).getByRole('link', { name: 'Gas safety certificate, runs out 15 January 2027' }),
    ).toHaveAttribute('href', 'https://files.invalid/gas.pdf');
    expect(empty).toHaveTextContent('Empty');
  });

  it('adds a home with its tenant and marks it new', async () => {
    const added = {
      propertyId: NEW_HOME,
      address: '3 Test Street, Beeston, NG9 2AB',
      tenants: [{ name: 'Tom Example', mobile: '+447700900963' }],
      openRepairs: 0,
      papers: [],
      yearPence: 0,
    };
    const answers = {
      ...base,
      ...answer('myAddHome', { propertyId: NEW_HOME }),
    };
    const { calls } = renderApp({ answers, at: '/my-homes/homes' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add a home' }));
    const form = screen.getByRole('form', { name: 'Add a home' });
    await userEvent.type(within(form).getByLabelText('Address'), added.address);
    await userEvent.type(within(form).getByLabelText("Tenant's name"), 'Tom Example');
    await userEvent.type(within(form).getByLabelText("Tenant's phone"), '07700 900963');
    Object.assign(answers, answer('myLandlord', { ...view, homes: [...view.homes, added] }));
    await userEvent.click(within(form).getByRole('button', { name: 'Add home' }));
    const heading = await screen.findByRole('heading', { name: added.address });
    expect(heading.closest('li')).toHaveTextContent('New');
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        path: '/v1/landlord/homes',
        body: {
          address: added.address,
          ownerName: null,
          tenants: [{ name: 'Tom Example', mobile: '07700 900963' }],
        },
      }),
    ]);
  });

  it('downloads the repair costs as a file a spreadsheet reads as text', async () => {
    const files: Blob[] = [];
    const had = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = (blob: Blob | MediaSource) => (files.push(blob as Blob), 'blob:costs');
    URL.revokeObjectURL = () => {};
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    onTestFinished(() => {
      URL.createObjectURL = had.create;
      URL.revokeObjectURL = had.revoke;
      click.mockRestore();
    });
    renderApp({ answers: base, at: '/my-homes/homes' });
    await userEvent.click(await screen.findByRole('button', { name: 'Download repair costs' }));
    expect(files).toHaveLength(1);
    expect(await files[0]!.text()).toBe(
      'Date,Home,Repair,Invoice,Amount in pounds\r\n' +
        `2026-12-04,"${ADDRESS}","'=Kitchen ""tap""",12,43.00\r\n`,
    );
  });
});
