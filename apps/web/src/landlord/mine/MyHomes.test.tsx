// @vitest-environment jsdom
/**
 * The signed-in landlord's page. The intent is change 3 of the approved landlord plan: Repairs, Homes
 * and Visits, those needing a yes first and approved on the quote page, the tenant's messages, costs
 * to download, and a page that works from the keyboard; and of change 5: joining, the spending limit
 * and leaving. Who may read what is the API's, proved there.
 * Everyone here is invented, on Ofcom's drama numbers.
 */
import type { MyHome, MyLandlordView, MyPlan, MyRepair, MyRepairDetail, MyVisit } from '@handy-os/contracts';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeSignedIn } from '../../session/fake';
import { meAs } from '../../test/fixtures';
import { answer, refusal, renderApp } from '../../test/harness';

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
  signOff: 'none',
  owedPence: 0,
  payUrl: null,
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
      ownerName: null,
      bedrooms: 3,
      letRooms: null,
      dwellingType: null,
      noGas: false,
      rental: [
        { id: 'address', question: 'Address of the dwelling', answer: ADDRESS, missing: null, source: null },
        { id: 'bedrooms', question: 'Number of bedrooms', answer: '3', missing: null, source: null },
        {
          id: 'gas',
          question: 'Gas safety record issue date',
          answer: '16 January 2026',
          missing: null,
          source: 'Gas safety record',
        },
        {
          id: 'epc_reference',
          question: 'Energy certificate reference',
          answer: null,
          missing: 'Add the energy certificate.',
          source: null,
        },
      ],
      tenants: [{ name: tenant.name, mobile: tenant.mobile }],
      openRepairs: 2,
      papers: [
        {
          paperId: id(966),
          kind: 'gas_safety',
          dueOn: '2027-01-15',
          issuedOn: '2026-01-16',
          reference: null,
          givenToTenant: null,
          updatePending: false,
          due: true,
          overdue: false,
          url: 'https://files.invalid/gas.pdf',
        },
      ],
      yearPence: 4300,
      nightVisits: [],
      file: {
        access: { getting_in: 'Key safe by the gate', parking: null },
        places: [
          {
            kind: 'stopcock',
            where: 'Under the kitchen sink',
            note: 'Turn clockwise',
            updatedAt: '2026-12-01T09:00:00.000Z',
          },
        ],
        inventory: [
          {
            itemId: id(967),
            item: 'Boiler',
            make: 'Worcester',
            model: 'Greenstar 30i',
            year: 2019,
            photoUrl: null,
          },
        ],
      },
    },
    {
      propertyId: EMPTY_HOME,
      address: '8 Test Close, Beeston, NG9 2AB',
      ownerName: null,
      bedrooms: null,
      letRooms: null,
      dwellingType: null,
      noGas: false,
      rental: null,
      tenants: [],
      openRepairs: 0,
      papers: [],
      yearPence: 0,
      nightVisits: [],
      file: { access: { getting_in: null, parking: null }, places: [], inventory: [] },
    },
  ],
  visits: [],
  sorted: [],
  wishes: [],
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

/** The home file is shut until opened: this opens it as a landlord does and gives back what is inside. */
async function openHomeFile() {
  const section = await screen.findByRole('region', { name: 'Home file' });
  await userEvent.click(within(section).getByText(/on file/));
  return within(section).getByLabelText('Home file', { selector: 'div' });
}

describe('a signed-in landlord’s repairs', () => {
  it('lists each repair as a row with its state, and the price on the one needing a yes', async () => {
    renderApp({ answers: base, at: '/my-homes/repairs' });
    const list = await screen.findByRole('list', { name: 'Repairs' });
    const [first, second] = within(list)
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.closest('li')!);
    expect(first).toHaveTextContent('Needs your yes');
    expect(first).toHaveTextContent('£144');
    expect(first).toHaveTextContent('Maya reported this');
    expect(second).toHaveTextContent('Booked for Wed 9 Dec');
    expect(second).not.toHaveTextContent('£');
    expect(screen.getByRole('button', { name: 'Open 2' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Done 0' }));
    expect(screen.queryByRole('list', { name: 'Repairs' })).toBeNull();
    expect(screen.getByText('Nothing finished yet.')).toBeVisible();
  });

  it('opens a repair from the keyboard and shows the tenant’s messages without kept words', async () => {
    const { path } = renderApp({
      at: '/my-homes/repairs',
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
    const fold = within(messages).getByRole('button', { name: /Maya's messages with Handy/ });
    expect(fold).toHaveTextContent('3 messages · last on 3 December');
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(within(messages).queryAllByRole('listitem')).toHaveLength(0);
    await userEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    const rows = within(messages).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('The hinge is loose');
    expect(rows[1]).toHaveTextContent('A phone call');
    expect(rows[2]).toHaveTextContent('A message Handy keeps to itself');
    expect(screen.queryByRole('link', { name: 'Ask Handy' })).toBeNull();
  });
});

describe('where a landlord’s confirmed repair stands', () => {
  const finished: MyRepair = {
    ...booked,
    title: 'Extractor fan is noisy',
    quotePath: QUOTE,
    finishedAt: '2026-12-10T12:00:00.000Z',
    confirmed: true,
    invoicePence: 15500,
  };
  async function open(repair: MyRepair, invoice: MyRepairDetail['invoice'] = null) {
    renderApp({
      at: `/my-homes/repairs/${repair.jobId}`,
      answers: {
        ...base,
        ...answer(
          'myRepair',
          { repair, whatsapp: null, messages: [], messagesHeld: null, photos: [], invoice },
          { jobId: repair.jobId },
        ),
      },
    });
    return screen.findByRole('heading', { name: repair.title });
  }

  it('says a confirm Handy is still checking is not done, with nothing to confirm again', async () => {
    await open({ ...finished, signOff: 'checking', invoicePence: null, finishedAt: null });
    expect(screen.getByText('You confirmed it. Handy is checking it.')).toBeVisible();
    expect(screen.getByText('Handy is checking it')).toBeVisible();
    expect(screen.queryByText('Done and paid')).toBeNull();
    expect(screen.queryByRole('link', { name: /Confirm the work|Review and approve/ })).toBeNull();
    expect(screen.queryByText(/invoice are kept/)).toBeNull();
  });

  it('does not list a held repair as booked for its day', async () => {
    renderApp({
      at: '/my-homes/repairs',
      answers: {
        ...base,
        ...answer('myLandlord', {
          ...view,
          repairs: [{ ...finished, signOff: 'checking', invoicePence: null, finishedAt: null }],
        }),
      },
    });
    const row = (await screen.findByRole('list', { name: 'Repairs' })).querySelector('li')!;
    expect(row).toHaveTextContent('You confirmed it, Handy is checking it');
    expect(row).not.toHaveTextContent('Booked for');
  });

  it('says a dispute asked Handy to look at it, never that the landlord confirmed', async () => {
    await open({ ...finished, signOff: 'asked', confirmed: false, invoicePence: null, finishedAt: null });
    expect(screen.getByText('You asked Handy to look at it.')).toBeVisible();
    expect(screen.queryByText(/You confirmed it/)).toBeNull();
  });

  it('shows what is still owed on a done repair with a Pay button to its balance link', async () => {
    await open({
      ...finished,
      state: 'done',
      step: 'done',
      owedPence: 8600,
      payUrl: 'https://pay.example.invalid/balance/larch',
    });
    expect(screen.getByText('£86 to pay')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Pay £86' })).toHaveAttribute(
      'href',
      'https://pay.example.invalid/balance/larch',
    );
  });

  it('shows a done repair that is paid as Paid, with no Pay button', async () => {
    await open(
      { ...finished, state: 'done', step: 'done' },
      { number: 12, totalPence: 15500, url: 'https://files.example.invalid/invoice-12.pdf' },
    );
    expect(screen.getByText('Paid')).toBeVisible();
    expect(screen.getByText('Invoice 12, £155')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Download the invoice' })).toHaveAttribute(
      'href',
      'https://files.example.invalid/invoice-12.pdf',
    );
    expect(screen.queryByRole('link', { name: /^Pay / })).toBeNull();
  });
});

describe('the landlord’s frame', () => {
  it('keeps the four tabs on screen with a count of what needs a yes, and each opens its page', async () => {
    renderApp({ answers: base, at: '/my-homes' });
    await screen.findByRole('heading', { name: '1 thing needs you' });
    const tabs = screen.getByRole('navigation', { name: 'Your homes' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Home1 need you', 'Repairs1 need you', 'Homes', 'Plan']);
    expect(within(tabs).getByRole('link', { name: /^Home\d/ })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(within(tabs).getByRole('link', { name: 'Homes' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'You have 2 homes on Handy.' }),
    ).toBeVisible();
    expect(within(tabs).getByRole('link', { name: 'Homes' })).toHaveAttribute('aria-current', 'page');
  });

  it('reaches the price page from Approve and signs out from the account menu', async () => {
    const signOut = vi.fn(async () => {});
    renderApp({ session: fakeSignedIn({ signOut }), answers: base, at: '/my-homes' });
    const approve = await screen.findByRole('link', { name: 'Review and approve £144' });
    expect(approve).toHaveAttribute('href', QUOTE);
    await userEvent.click(screen.getByRole('button', { name: /Priya Example/ }));
    expect(screen.getByRole('link', { name: 'Ask Handy on WhatsApp' })).toHaveAttribute(
      'href',
      expect.stringContaining('wa.me/447700900960'),
    );
    expect(screen.getByRole('link', { name: 'Privacy notice' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe('the landlord’s first page', () => {
  it('shows the issued year in review on Home (HAO-568)', async () => {
    renderApp({
      answers: {
        ...base,
        ...answer('myLandlord', {
          ...view,
          recap: {
            business: 'Handy Services',
            from: '2026-01-01T00:00:00.000Z',
            until: '2026-12-01T00:00:00.000Z',
            homes: [
              { propertyId: HOME, address: ADDRESS, repairs: 1, sorted: 2, visits: 1, spentPence: 4300 },
            ],
          },
        }),
      },
      at: '/my-homes',
    });
    expect(await screen.findByRole('region', { name: 'Your year in review' })).toBeVisible();
  });

  it('lists what needs a yes first, then what is coming up with a date for each', async () => {
    renderApp({ answers: base, at: '/my-homes' });
    expect(await screen.findByRole('heading', { level: 1, name: '1 repair needs your yes.' })).toBeVisible();
    const needs = screen.getByRole('region', { name: 'What needs you' });
    expect(needs).toHaveTextContent('Needs your yes');
    expect(needs).toHaveTextContent('Maya can be in Tue 8 Dec, morning');
    expect(within(needs).getByRole('link', { name: 'Review and approve £144' })).toHaveAttribute(
      'href',
      QUOTE,
    );
    const coming = screen.getByRole('region', { name: 'Coming up' });
    const rows = within(coming).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Wed 9 DecKitchen tap drips');
    expect(rows[1]).toHaveTextContent('Fri 15 JanGas safety certificate runs out 15 January 2027');
    expect(within(rows[0]!).getByRole('link')).toHaveAttribute('href', `/my-homes/repairs/${TAP}`);
  });

  // DESIGN.md, the customer look: a screen has one yellow button.
  it('gives the yellow button to the first thing that needs a yes and a plain one to the next', async () => {
    const fan: MyRepair = {
      ...priced,
      jobId: id(968),
      title: 'Bathroom fan is loud',
      price: { totalPence: 9600, days: [], lapsed: false },
    };
    renderApp({
      answers: { ...base, ...answer('myLandlord', { ...view, repairs: [priced, fan] }) },
      at: '/my-homes',
    });
    const needs = await screen.findByRole('region', { name: 'What needs you' });
    expect(within(needs).getByRole('link', { name: 'Review and approve £144' })).toHaveClass('hs-btn-hy');
    const next = within(needs).getByRole('link', { name: 'Review and approve £96' });
    expect(next).toHaveClass('hs-btn-line');
    expect(next).not.toHaveClass('hs-btn-hy');
  });

  // HAO-2065 pick 2: each Your homes tab opens with the Headline band; Home's line says where things stand.
  it('opens Home with a band that counts the repairs waiting for a yes', async () => {
    const fan: MyRepair = { ...priced, jobId: id(968), title: 'Bathroom fan is loud' };
    renderApp({
      answers: { ...base, ...answer('myLandlord', { ...view, repairs: [priced, fan] }) },
      at: '/my-homes',
    });
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('2 repairs need your yes.');
  });

  it('opens Home with a band that says nothing needs the landlord when no repair waits', async () => {
    renderApp({
      answers: { ...base, ...answer('myLandlord', { ...view, repairs: [booked], visits: [] }) },
      at: '/my-homes',
    });
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Nothing needs you right now.',
    );
  });

  it('says so when nothing needs the landlord', async () => {
    renderApp({
      answers: { ...base, ...answer('myLandlord', { ...view, repairs: [booked] }) },
      at: '/my-homes',
    });
    expect(await screen.findByRole('heading', { name: 'Nothing needs you right now' })).toBeVisible();
  });
});

describe('a signed-in landlord’s homes', () => {
  it('lists each home with its tenant, what is open and the paper due, and says when it is empty', async () => {
    renderApp({ answers: base, at: '/my-homes/homes' });
    const list = await screen.findByRole('list', { name: 'Homes' });
    const [let_, empty] = within(list)
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.closest('li')!);
    expect(let_).toHaveTextContent('Maya Example · 2 repairs open');
    expect(let_).toHaveTextContent('Gas check due 15 January 2027');
    expect(empty).toHaveTextContent('Empty');
  });

  it('opens a home to what needs the landlord there, its papers and its cost', async () => {
    renderApp({ answers: base, at: `/my-homes/homes/${HOME}` });
    expect(await screen.findByRole('heading', { level: 1, name: ADDRESS })).toBeVisible();
    const needs = screen.getByRole('region', { name: 'Needs you here' });
    expect(within(needs).getByRole('link', { name: 'Review and approve £144' })).toHaveAttribute(
      'href',
      QUOTE,
    );
    const repairs = screen.getByRole('region', { name: 'Repairs here' });
    expect(within(repairs).getByRole('heading', { name: 'Kitchen tap drips' })).toBeVisible();
    const papers = screen.getByRole('region', { name: 'Papers' });
    expect(
      within(papers).getByRole('link', { name: 'Gas safety certificate, runs out 15 January 2027' }),
    ).toHaveAttribute('href', 'https://files.invalid/gas.pdf');
    expect(papers).toHaveTextContent('Due soon');
    expect(screen.getByRole('region', { name: 'Costs and plan' })).toHaveTextContent(
      'Paid for repairs this year: £43',
    );
  });

  // The bug fixed: a home's page asked for its first visit's day in two forms, and said so twice in one.
  it('asks for the day of a home’s first visit once on its page, under what needs the landlord there', async () => {
    const first: MyVisit = {
      propertyId: HOME,
      address: ADDRESS,
      open: {
        visitId: id(971),
        status: 'planned',
        first: true,
        dueOn: '2026-12-31',
        day: null,
        slot: null,
        started: false,
        options: [
          { day: '2026-12-15', slot: 'am' },
          { day: '2026-12-16', slot: 'pm' },
        ],
      },
      last: null,
    };
    renderApp({
      answers: { ...base, ...answer('myLandlord', { ...view, visits: [first] }) },
      at: `/my-homes/homes/${HOME}`,
    });
    const needs = await screen.findByRole('region', { name: 'Needs you here' });
    expect(within(needs).getByRole('heading', { name: 'Pick a day for the first visit' })).toBeVisible();
    expect(within(needs).getByRole('button', { name: 'Book the visit' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Book the visit' })).toHaveLength(1);
    expect(screen.queryByText('Pick a day for the first home visit.')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Home visits here' })).toBeNull();
  });

  it('gives a plan home its rental database answers to copy, and says what is still missing', async () => {
    const written: string[] = [];
    vi.stubGlobal('navigator', {
      clipboard: { writeText: (text: string) => (written.push(text), Promise.resolve()) },
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    renderApp({ answers: base, at: `/my-homes/homes/${HOME}` });
    const panel = await screen.findByRole('region', { name: 'Rental database' });
    const answers = within(panel).getByRole('list', { name: 'Rental database answers' });
    expect(answers).toHaveTextContent('Gas safety record issue date');
    expect(answers).toHaveTextContent('16 January 2026');
    expect(answers).toHaveTextContent('Add the energy certificate.');
    expect(within(answers).queryByRole('button', { name: 'Copy Energy certificate reference' })).toBeNull();
    await userEvent.click(within(answers).getByRole('button', { name: 'Copy Gas safety record issue date' }));
    expect(written).toEqual(['16 January 2026']);
    expect(
      await within(answers).findByRole('button', { name: 'Copy Gas safety record issue date' }),
    ).toHaveTextContent('Copied');
  });

  it("saves the landlord's bedrooms, dwelling type and no gas from the panel's facts form", async () => {
    const answers = { ...base, ...answer('myHomeSetFacts', { ok: true }) };
    const { calls } = renderApp({ answers, at: `/my-homes/homes/${HOME}` });
    const form = await screen.findByRole('form', { name: 'Bedrooms, dwelling type and gas' });
    await userEvent.clear(within(form).getByLabelText('Bedrooms'));
    await userEvent.type(within(form).getByLabelText('Bedrooms'), '4');
    await userEvent.selectOptions(within(form).getByLabelText('Dwelling type'), 'Terraced house');
    await userEvent.click(within(form).getByLabelText('This home has no gas supply'));
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        expect.objectContaining({
          path: `/v1/landlord/homes/${HOME}/facts`,
          body: { bedrooms: 4, letRooms: null, dwellingType: 'Terraced house', noGas: true },
        }),
      ]),
    );
  });

  it('offers to mark an entry updated for a paper filed in the last 28 days, and sends it', async () => {
    const pending = {
      ...view,
      homes: [
        {
          ...view.homes[0]!,
          papers: view.homes[0]!.papers.map((paper) => ({ ...paper, updatePending: true })),
        },
        ...view.homes.slice(1),
      ],
    };
    const answers = {
      ...base,
      ...answer('myLandlord', pending),
      ...answer('myPaperEntryUpdated', { ok: true }),
    };
    const { calls } = renderApp({ answers, at: `/my-homes/homes/${HOME}` });
    const panel = await screen.findByRole('region', { name: 'Rental database' });
    expect(panel).toHaveTextContent('Update your entry for the');
    await userEvent.click(within(panel).getByRole('button', { name: 'I have updated it' }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        expect.objectContaining({
          path: `/v1/landlord/homes/${HOME}/papers/${id(966)}/entry-updated`,
        }),
      ]),
    );
  });

  it('offers the rental database pack, with no answers, to a home that is not on the plan', async () => {
    renderApp({ answers: base, at: `/my-homes/homes/${EMPTY_HOME}` });
    const panel = await screen.findByRole('region', { name: 'Rental database' });
    expect(panel).toHaveTextContent('is part of the landlord plan');
    expect(within(panel).queryByRole('list', { name: 'Rental database answers' })).toBeNull();
    expect(within(panel).getByRole('link', { name: 'See the plan' })).toHaveAttribute(
      'href',
      '/my-homes/plan',
    );
  });

  it('keeps a made-safe night visit on the home with its times and photos, and says so while one is still under way', async () => {
    const visit: MyHome['nightVisits'][number] = {
      visitId: id(970),
      state: 'safe',
      handyman: 'Sam',
      pricePence: 9000,
      reportedAt: '2026-12-04T22:30:00.000Z',
      acceptedAt: '2026-12-04T22:36:00.000Z',
      arrivalAt: '2026-12-04T23:15:00.000Z',
      reachedAt: '2026-12-04T23:12:00.000Z',
      safeAt: '2026-12-04T23:40:00.000Z',
      photos: [
        { photoId: id(971), kind: 'before', url: 'https://files.invalid/before.jpg' },
        { photoId: id(972), kind: 'after', url: 'https://files.invalid/after.jpg' },
      ],
    };
    const withVisits = (nightVisits: MyHome['nightVisits']) =>
      answer('myLandlord', {
        ...view,
        homes: [{ ...view.homes[0]!, nightVisits }, view.homes[1]!],
      });
    const done = renderApp({ answers: { ...base, ...withVisits([visit]) }, at: `/my-homes/homes/${HOME}` });
    const section = await screen.findByRole('region', { name: 'Night visits' });
    expect(section).toHaveTextContent(
      'Sam made this home safe after an emergency was reported. Charged £90.',
    );
    expect(within(section).getByRole('list', { name: 'Times' })).toHaveTextContent('Made safe');
    expect(within(section).getByAltText('Before the visit')).toHaveAttribute(
      'src',
      'https://files.invalid/before.jpg',
    );
    expect(within(section).getByAltText('After the visit')).toBeVisible();
    done.unmount();

    renderApp({
      answers: {
        ...base,
        ...withVisits([{ ...visit, state: 'accepted', reachedAt: null, safeAt: null, photos: [] }]),
      },
      at: `/my-homes/homes/${HOME}`,
    });
    const under = await screen.findByRole('region', { name: 'Night visits' });
    expect(under).toHaveTextContent('Sam is dealing with an emergency reported at this home.');
    expect(under).not.toHaveTextContent('made this home safe');
  });

  it('adds a home with its tenant and marks it new', async () => {
    const added = {
      propertyId: NEW_HOME,
      address: '3 Test Street, Beeston, NG9 2AB',
      ownerName: null,
      bedrooms: null,
      letRooms: null,
      dwellingType: null,
      noGas: false,
      rental: null,
      tenants: [{ name: 'Tom Example', mobile: '+447700900963' }],
      openRepairs: 0,
      papers: [],
      yearPence: 0,
      nightVisits: [],
      file: { access: { getting_in: null, parking: null }, places: [], inventory: [] },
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

  // The owner's note on round 1 of these pages: fold the home file away on a home's page until it is opened.
  it('keeps the home file shut on a home’s page until the landlord opens it, and says what it holds', async () => {
    renderApp({ answers: base, at: `/my-homes/homes/${HOME}` });
    const section = await screen.findByRole('region', { name: 'Home file' });
    const stopcock = within(section).getByDisplayValue('Under the kitchen sink');
    expect(stopcock).not.toBeVisible();
    await userEvent.click(within(section).getByText('1 of 9 places on file, 1 item listed'));
    expect(stopcock).toBeVisible();
  });

  it("shows the home file and saves where a thing is from the home's page", async () => {
    const answers = { ...base, ...answer('myHomeSetPlace', { ok: true }) };
    const { calls } = renderApp({ answers, at: `/my-homes/homes/${HOME}` });
    const file = await openHomeFile();
    expect(within(file).getByDisplayValue('Under the kitchen sink')).toBeInTheDocument();
    expect(within(file).getByText('Boiler, Worcester Greenstar 30i, 2019')).toBeInTheDocument();
    await userEvent.type(within(file).getByLabelText('Fuse box'), 'Hall cupboard');
    await userEvent.click(within(file).getByRole('button', { name: 'Save Fuse box' }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        expect.objectContaining({
          path: `/v1/landlord/homes/${HOME}/places`,
          body: { kind: 'fuse_box', where: 'Hall cupboard', note: '' },
        }),
      ]),
    );
  });

  it('adds an inventory item with its make, model and year, and takes one off', async () => {
    const answers = {
      ...base,
      ...answer('myHomeAddItem', { ok: true }),
      ...answer('myHomeRemoveItem', { ok: true }),
    };
    const { calls } = renderApp({ answers, at: `/my-homes/homes/${HOME}` });
    const file = await openHomeFile();
    await userEvent.type(within(file).getByLabelText('Item'), 'Oven');
    await userEvent.type(within(file).getByLabelText('Make'), 'Bosch');
    await userEvent.type(within(file).getByLabelText('Year'), '2021');
    await userEvent.click(within(file).getByRole('button', { name: 'Add to inventory' }));
    await userEvent.click(within(file).getByRole('button', { name: 'Remove Boiler' }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.method === 'POST').map(({ path, body }) => ({ path, body })),
      ).toEqual([
        {
          path: `/v1/landlord/homes/${HOME}/items`,
          body: { item: 'Oven', make: 'Bosch', model: '', year: 2021, photoDocumentId: null },
        },
        { path: `/v1/landlord/homes/${HOME}/items/${id(967)}/remove`, body: {} },
      ]),
    );
  });

  it('sends the note already held with a place when only its words change', async () => {
    const { calls } = renderApp({
      answers: { ...base, ...answer('myHomeSetPlace', { ok: true }) },
      at: `/my-homes/homes/${HOME}`,
    });
    const file = await openHomeFile();
    expect(within(file).getByDisplayValue('Turn clockwise')).toBeInTheDocument();
    const where = within(file).getByDisplayValue('Under the kitchen sink');
    await userEvent.clear(where);
    await userEvent.type(where, 'Behind the washing machine');
    await userEvent.click(within(file).getByRole('button', { name: 'Save Stopcock (water shut-off)' }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'POST')).toEqual([
        expect.objectContaining({
          path: `/v1/landlord/homes/${HOME}/places`,
          body: { kind: 'stopcock', where: 'Behind the washing machine', note: 'Turn clockwise' },
        }),
      ]),
    );
  });

  it('shows the home’s own access notes in its file', async () => {
    renderApp({ answers: base, at: `/my-homes/homes/${HOME}` });
    const section = await screen.findByRole('region', { name: 'Home file' });
    expect(section).toHaveTextContent('Getting in: Key safe by the gate');
  });

  it('keeps what was typed for an item when it could not be saved', async () => {
    const failing = {
      ...base,
      [`POST /v1/landlord/homes/${HOME}/items`]: refusal(500, 'unavailable'),
    };
    renderApp({ answers: failing, at: `/my-homes/homes/${HOME}` });
    const file = await openHomeFile();
    await userEvent.type(within(file).getByLabelText('Item'), 'Oven');
    await userEvent.click(within(file).getByRole('button', { name: 'Add to inventory' }));
    expect(await within(file).findByRole('alert')).toHaveTextContent('That was not saved');
    expect(within(file).getByLabelText('Item')).toHaveValue('Oven');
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

const homes = [
  {
    propertyId: HOME,
    address: ADDRESS,
    onPlan: false,
    monthlyPence: 3000,
    letRooms: null,
    freeMonthUsed: false,
  },
  {
    propertyId: EMPTY_HOME,
    address: '8 Test Close, Beeston, NG9 2AB',
    onPlan: false,
    monthlyPence: 3000,
    letRooms: null,
    freeMonthUsed: false,
  },
];
const notJoined: MyPlan = {
  open: true,
  monthlyFeePence: 3000,
  noVisitsFeePence: null,
  visits: true,
  foundingHomesLeft: 0,
  agreementVersion: 1,
  status: 'none',
  joinedOn: null,
  nextCharge: null,
  endsOn: null,
  card: null,
  owed: null,
  spendingLimitPence: 15_000,
  emergencyLimitPence: 25_000,
  homes,
  leaving: null,
  payments: [],
};
const onPlan: MyPlan = {
  ...notJoined,
  status: 'active',
  joinedOn: '2026-12-04',
  nextCharge: { on: '2027-01-04', pence: 6000 },
  card: { brand: 'visa', last4: '4242' },
  homes: homes.map((home) => ({ ...home, onPlan: true, freeMonthUsed: false })),
  leaving: { endsOn: '2026-12-04', refundPence: 6000 },
};
const planPage = (plan: MyPlan) =>
  renderApp({ at: '/my-homes/plan', answers: { ...base, ...answer('myPlan', plan) } });
const posted = (calls: ReturnType<typeof renderApp>['calls'], path: string) =>
  calls.filter((call) => call.method === 'POST' && call.path === path).map((call) => call.body);

describe('a landlord’s plan', () => {
  it('is joined only once the terms are agreed, for the homes left ticked, then goes to the card page', async () => {
    const { calls } = renderApp({
      at: '/my-homes/plan',
      answers: {
        ...base,
        ...answer('myPlan', notJoined),
        ...answer('myPlanJoin', { url: '#card-page' }),
      },
    });
    const form = await screen.findByRole('form', { name: 'Join the plan' });
    expect(form).toHaveTextContent('£60 today');
    await userEvent.click(within(form).getByRole('checkbox', { name: /8 Test Close/ }));
    expect(form).toHaveTextContent('£30 today');

    const pay = within(form).getByRole('button', { name: 'Save my card and pay' });
    await userEvent.click(pay);
    expect(within(form).getByRole('status')).toHaveTextContent('Tick the box to agree to the terms.');
    expect(posted(calls, '/v1/landlord/plan')).toEqual([]);

    await userEvent.click(within(form).getByRole('checkbox', { name: 'I agree to these terms' }));
    await userEvent.click(pay);
    await waitFor(() =>
      expect(posted(calls, '/v1/landlord/plan')).toEqual([{ agreementVersion: 1, propertyIds: [HOME] }]),
    );
  });

  it('says which homes have their first month free and takes only the rest today', async () => {
    renderApp({
      at: '/my-homes/plan',
      answers: { ...base, ...answer('myPlan', { ...notJoined, foundingHomesLeft: 1 }) },
    });
    const form = await screen.findByRole('form', { name: 'Join the plan' });

    expect(form).toHaveTextContent('One home has their first month free');
    expect(form).toHaveTextContent('its first visit is booked once that month is paid');
    expect(form).toHaveTextContent('£30 today');
    await userEvent.click(within(form).getByRole('checkbox', { name: /8 Test Close/ }));
    expect(form).toHaveTextContent('£0 today');
  });

  it('promises no free month for homes that have had theirs, however many are left', async () => {
    renderApp({
      at: '/my-homes/plan',
      answers: {
        ...base,
        ...answer('myPlan', {
          ...notJoined,
          foundingHomesLeft: 5,
          // A shared house of 6 let rooms, priced above a single let.
          homes: notJoined.homes.map((home, i) => ({
            ...home,
            freeMonthUsed: true,
            monthlyPence: i === 0 ? 3000 : 5500,
            letRooms: i === 0 ? null : 6,
          })),
        }),
      },
    });
    const form = await screen.findByRole('form', { name: 'Join the plan' });

    expect(form).not.toHaveTextContent(/homes? ha(s|ve) their first month free/);
    const homes = within(within(form).getByRole('group', { name: 'Homes to put on the plan' }));
    expect(homes.getByRole('checkbox', { name: /8 Test Close/ })).toHaveAccessibleName(
      /£55 a month for 6 let rooms/,
    );
    expect(homes.getByRole('checkbox', { name: /£30 a month$/ })).toBeVisible();
    expect(form).toHaveTextContent('£85 today');
  });

  it('says joining is not open while the terms are not approved', async () => {
    planPage({ ...notJoined, open: false });
    expect(
      await screen.findByText('Joining is not open yet. We will tell you when you can join.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save my card and pay' })).toBeNull();
  });

  it('shows the next charge and saves a new spending limit in pence', async () => {
    const { calls } = planPage(onPlan);
    expect(await screen.findByRole('heading', { name: '£60 on 4 January 2027' })).toBeVisible();
    const limit = screen.getByRole('textbox', { name: 'Spending limit for a repair, in pounds' });
    expect(limit).toHaveValue('150');
    await userEvent.clear(limit);
    await userEvent.type(limit, '200');
    await userEvent.click(screen.getByRole('button', { name: 'Save limits' }));
    await waitFor(() =>
      expect(posted(calls, '/v1/landlord/plan/limits')).toEqual([
        { spendingLimitPence: 20_000, emergencyLimitPence: 25_000 },
      ]),
    );
  });

  it('shows what each home on the plan pays a month, with the let rooms it is charged for (agreement version 4)', async () => {
    planPage({
      ...onPlan,
      nextCharge: { on: '2027-01-04', pence: 7500 },
      homes: [{ ...onPlan.homes[0]!, monthlyPence: 4500, letRooms: 4 }, onPlan.homes[1]!],
    });
    const list = within(await screen.findByRole('list', { name: 'Homes on the plan' }));
    const [shared, single] = list.getAllByRole('listitem');

    expect(within(shared!).getByText('On the plan, £45 a month for 4 let rooms')).toBeVisible();
    expect(within(single!).getByText('On the plan, £30 a month')).toBeVisible();
  });

  it('tells a landlord whose card failed what is taken after the month that did not go through', async () => {
    planPage({
      ...onPlan,
      owed: { pence: 6000, state: 'failed', nextTryOn: null, later: { months: 2, pence: 12_000 } },
    });
    expect(await screen.findByText('£60 has not gone through')).toBeVisible();
    expect(
      screen.getByText('The 2 months after it (£120) will be taken from your card once it is paid.'),
    ).toBeVisible();
  });

  it('is left only after the landlord is told what is paid back and says yes', async () => {
    const { calls } = planPage(onPlan);
    await userEvent.click(await screen.findByRole('button', { name: 'Leave the plan' }));
    expect(screen.getByText('Your plan ends today and we pay back £60.')).toBeVisible();
    expect(posted(calls, '/v1/landlord/plan/leave')).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, leave' }));
    await waitFor(() => expect(posted(calls, '/v1/landlord/plan/leave')).toEqual([{ leave: true }]));
  });

  it('says plainly that the limits were not saved when saving fails', async () => {
    renderApp({
      at: '/my-homes/plan',
      answers: {
        ...base,
        ...answer('myPlan', onPlan),
        'POST /v1/landlord/plan/limits': refusal(500, 'unavailable'),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Save limits' }));
    expect(await screen.findByText('That was not saved. Check your connection and try again.')).toBeVisible();
  });

  it('puts the card, the limits and leaving within reach of the keyboard on a joined plan', async () => {
    const { calls } = planPage(onPlan);
    const reach = async (name: string) => {
      const target = await screen.findByRole('button', { name });
      for (let presses = 0; presses < 60 && document.activeElement !== target; presses++)
        await userEvent.tab();
      expect(target).toHaveFocus();
    };
    await reach('Change card');
    await reach('Save limits');
    await reach('Leave the plan');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByText('Your plan ends today and we pay back £60.')).toBeVisible();
    await reach('Yes, leave');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(posted(calls, '/v1/landlord/plan/leave')).toEqual([{ leave: true }]));
  });
});

/**
 * Change 3 of the approved landlord offer plan: Home counts the issues tenants put right with the
 * desk's safe fix, each home's page lists them and the requests that can wait, and a wish goes in the
 * next visit's hour or is priced. No landlord page says AI, and no figure here is money.
 */
const sorted = (n: number, title: string, at: string, reopened = false) => ({
  issueId: id(970 + n),
  propertyId: HOME,
  address: ADDRESS,
  title,
  tenant: 'Maya',
  sortedAt: at,
  reopened,
});
const wish = (n: number, title: string, state: 'wished' | 'next_visit' | 'priced' = 'wished') => ({
  issueId: id(980 + n),
  propertyId: HOME,
  address: ADDRESS,
  title,
  tenant: 'Maya',
  askedAt: '2026-12-02T09:00:00.000Z',
  state,
  jobId: null,
});

describe('what tenants put right or asked for', () => {
  const now = new Date();
  const thisYear = `${now.getUTCFullYear()}-06-01T09:00:00.000Z`;
  const lastYear = `${now.getUTCFullYear() - 1}-06-01T09:00:00.000Z`;
  const withIssues = (extra: Partial<MyLandlordView>) => ({
    ...answer('me', meAs('landlord')),
    ...answer('myLandlord', { ...view, ...extra }),
  });

  it('counts only this year’s sorted issues that held, lists them and never says AI or a price in its panel', async () => {
    renderApp({
      at: '/my-homes',
      answers: withIssues({
        sorted: [
          sorted(1, 'Boiler pressure low', thisYear),
          sorted(2, 'Sink slow to drain', lastYear),
          sorted(3, 'Window would not lock', thisYear, true),
        ],
      }),
    });
    const panel = await screen.findByRole('region', { name: 'Sorted without a call-out' });
    expect(within(panel).getByRole('heading', { level: 2 })).toHaveTextContent(
      '1 sorted without a call-out this year, across your 2 homes',
    );
    expect(panel).toHaveTextContent('Boiler pressure low');
    expect(panel).not.toHaveTextContent('Sink slow to drain');
    expect(panel).not.toHaveTextContent('Window would not lock');
    expect(document.body.textContent).not.toMatch(/\bAI\b/);
    expect(panel.textContent).not.toContain('£');
  });

  it('shows no panel while nothing was sorted', async () => {
    renderApp({ at: '/my-homes', answers: withIssues({}) });
    await screen.findByRole('heading', { level: 2, name: /needs you|Nothing needs you/ });
    expect(screen.queryByRole('region', { name: 'Sorted without a call-out' })).toBeNull();
  });

  it('puts a wish on the next visit from the home’s page, and says why when the hour is full', async () => {
    const answers = {
      ...withIssues({ wishes: [wish(1, 'Sticking bedroom window')] }),
      ...answer('myWishNextVisit', { ok: true }, { issueId: id(981) }),
    };
    const { calls } = renderApp({ at: `/my-homes/homes/${HOME}`, answers });
    const list = await screen.findByRole('region', { name: 'Wish list' });
    expect(list).toHaveTextContent('Sticking bedroom window');
    await userEvent.click(within(list).getByRole('button', { name: 'Next visit' }));
    await waitFor(() => expect(posted(calls, `/v1/landlord/wishes/${id(981)}/next-visit`)).toEqual([{}]));
  });

  it('asks for a price for a wish with one tap, and shows a wish sent for a price as being priced', async () => {
    const answers = {
      ...withIssues({ wishes: [wish(1, 'Sticking bedroom window'), wish(2, 'Loose shelf', 'priced')] }),
      ...answer('myIssueRepair', { ok: true }, { issueId: id(981) }),
    };
    const { calls } = renderApp({ at: `/my-homes/homes/${HOME}`, answers });
    const list = await screen.findByRole('region', { name: 'Wish list' });
    expect(list).toHaveTextContent('Handy is pricing it');
    await userEvent.click(within(list).getByRole('button', { name: 'Get a price' }));
    await waitFor(() => expect(posted(calls, `/v1/landlord/issues/${id(981)}/repair`)).toEqual([{}]));
  });

  it('says the visit’s hour is full when the API refuses Next visit for it', async () => {
    const answers = {
      ...withIssues({ wishes: [wish(1, 'Sticking bedroom window')] }),
      [`POST /v1/landlord/wishes/${id(981)}/next-visit`]: refusal(422, 'hour_full'),
    };
    renderApp({ at: `/my-homes/homes/${HOME}`, answers });
    await userEvent.click(await screen.findByRole('button', { name: 'Next visit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('hour is full');
  });
});

/** The captain's pick for piece 5 of the landlord offer plan: the tenant's upkeep, 1 to 5, shown to the landlord. */
describe('the last visit on a landlord’s page', () => {
  const visited = (upkeep: number | null): MyLandlordView => ({
    ...view,
    visits: [
      {
        propertyId: HOME,
        address: ADDRESS,
        open: null,
        last: {
          finishedAt: '2026-12-01T10:00:00.000Z',
          upkeep,
          checks: [{ kind: 'room', name: 'Kitchen', state: 'good', note: '' }],
        },
      },
    ],
  });

  it('shows the latest visit recap on that home’s page (HAO-568)', async () => {
    renderApp({
      answers: { ...answer('me', meAs('landlord')), ...answer('myLandlord', visited(null)) },
      at: `/my-homes/homes/${HOME}`,
    });
    expect(await screen.findByRole('heading', { name: 'Visit recap' })).toBeInTheDocument();
    expect(screen.getByText('Nothing was marked as needing further work.')).toBeInTheDocument();
  });

  it('shows the tenant’s upkeep score, out of five', async () => {
    renderApp({
      answers: { ...answer('me', meAs('landlord')), ...answer('myLandlord', visited(4)) },
      at: '/my-homes/visits',
    });
    const list = await screen.findByRole('list', { name: 'Home visits' });
    expect(within(list).getByText('Upkeep 4 of 5')).toBeInTheDocument();
  });

  it('shows no score where there is none to show', async () => {
    renderApp({
      answers: { ...answer('me', meAs('landlord')), ...answer('myLandlord', visited(null)) },
      at: '/my-homes/visits',
    });
    const list = await screen.findByRole('list', { name: 'Home visits' });
    expect(within(list).getByText(/Visited/)).toBeInTheDocument();
    expect(within(list).queryByText(/Upkeep/)).not.toBeInTheDocument();
  });
});

describe('the limit line on Home and Repairs (HAO-2065 pick 4)', () => {
  const lineAt = async (at: string, plan: MyPlan | null) => {
    renderApp({ answers: { ...base, ...(plan ? answer('myPlan', plan) : {}) }, at });
    return screen.findByRole('heading', { level: 1 });
  };

  it('reads the saved limits of £150 and £250 and links to Plan', async () => {
    for (const at of ['/my-homes', '/my-homes/repairs']) {
      const { unmount } = renderApp({ answers: { ...base, ...answer('myPlan', onPlan) }, at });
      const line = await screen.findByText(
        /Repairs up to £150, emergencies up to £250, go ahead without asking you/,
      );
      expect(within(line.parentElement!).getByRole('link', { name: 'Change' })).toHaveAttribute(
        'href',
        '/my-homes/plan',
      );
      unmount();
    }
  });

  it('says it asks before every repair when the repair limit is 0', async () => {
    renderApp({
      answers: { ...base, ...answer('myPlan', { ...onPlan, spendingLimitPence: 0 }) },
      at: '/my-homes',
    });
    expect(await screen.findByText(/We ask you before every repair/)).toBeVisible();
    expect(screen.queryByText(/go ahead without asking you/)).toBeNull();
  });

  it('shows no line to a landlord who is not on the plan', async () => {
    await lineAt('/my-homes', notJoined);
    expect(screen.queryByText(/Repairs up to/)).toBeNull();
    expect(screen.queryByText(/We ask you before every repair/)).toBeNull();
  });
});

/** Picks 5 to 8 of the landlord-pages review: a home's page summary first, Visits titled, warnings amber, a first-day Home. */
describe('the landlord pages’ tidy-up', () => {
  it('opens a home with one summary line and hides the empty sections, folding the rental database', async () => {
    renderApp({ answers: base, at: `/my-homes/homes/${HOME}` });
    expect(await screen.findByRole('heading', { level: 1, name: ADDRESS })).toBeVisible();
    expect(
      screen.getByText(
        'Maya Example · 2 repairs open · Gas check due 15 January 2027 · £43 paid for repairs this year',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Wish list' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Sorted without a call-out' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Home visits here' })).toBeNull();
    const rental = screen.getByRole('region', { name: 'Rental database' });
    expect(within(rental).getByText('Answers ready to copy').closest('details')).not.toHaveAttribute('open');
    await userEvent.click(within(rental).getByText('Answers ready to copy'));
    expect(within(rental).getByRole('list', { name: 'Rental database answers' })).toBeVisible();
  });

  it('titles the visits page Visits, with a way back to Homes', async () => {
    renderApp({ answers: base, at: '/my-homes/visits' });
    expect(await screen.findByRole('heading', { level: 1, name: 'No home visits yet.' })).toBeVisible();
    expect(screen.getByText('Visits', { selector: '.bk-pill' })).toBeVisible();
    const back = screen
      .getAllByRole('link', { name: 'Homes' })
      .find((link) => link.classList.contains('hs-mine-backlink'));
    expect(back).toHaveAttribute('href', '/my-homes/homes');
  });

  it('marks a paper that is due with the warning chip, and one in date with none', async () => {
    const inDate = { ...view.homes[0]!.papers[0]!, due: false };
    renderApp({
      answers: {
        ...base,
        ...answer('myLandlord', {
          ...view,
          homes: [{ ...view.homes[0]!, papers: [inDate] }, view.homes[1]!],
        }),
      },
      at: `/my-homes/homes/${HOME}`,
    });
    expect(await screen.findByText('In date')).not.toHaveClass('hs-chip-warn');
    cleanup();
    renderApp({ answers: base, at: `/my-homes/homes/${HOME}` });
    expect(await screen.findByText('Due soon')).toHaveClass('hs-chip-a', 'hs-chip-warn');
  });

  it('tells a landlord off the plan with nothing waiting or booked what will land, and offers the plan', async () => {
    renderApp({
      answers: { ...base, ...answer('myLandlord', { ...view, repairs: [], homes: [view.homes[1]!] }) },
      at: '/my-homes',
    });
    expect(
      await screen.findByRole('heading', { name: 'When a tenant reports a repair, its price lands here.' }),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Nothing needs you right now' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Put your homes on the plan' })).toHaveAttribute(
      'href',
      '/my-homes/plan',
    );
  });

  it('offers no plan button to a landlord already on the plan', async () => {
    const onPlan: MyVisit = { propertyId: HOME, address: ADDRESS, open: null, last: null };
    renderApp({
      answers: {
        ...base,
        ...answer('myLandlord', { ...view, repairs: [], homes: [view.homes[1]!], visits: [onPlan] }),
      },
      at: '/my-homes',
    });
    expect(
      await screen.findByRole('heading', { name: 'When a tenant reports a repair, its price lands here.' }),
    ).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Put your homes on the plan' })).toBeNull();
  });
});
