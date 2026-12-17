// @vitest-environment jsdom
/**
 * The record screens of the desk hub plan, piece 4 (homes, photos, notes, recordings and the home
 * record), with invented people: a customer's Homes, Photos and Notes tabs, a call's Play and
 * transcript, and the home record that opens from them and from the Landlords view.
 */
import type {
  DeskCustomerRecordView,
  DeskCustomerView,
  DeskHomeRecordView,
  PipelineCard,
} from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { emptyDeskHome, job, meAs, minutesAgo, sheet, uuid } from '../test/fixtures';
import { answer, asPhone, renderApp } from '../test/harness';

const CALLER = uuid(600);
const HOME = uuid(610);
const OTHER = uuid(611);
const LANDLORD = uuid(620);
const NEIGHBOUR = uuid(621);
const TENANT = uuid(622);
const CALL = uuid(630);
const JOB_A = uuid(640);
const JOB_B = uuid(641);

const tile: PipelineCard = {
  key: 'call:one',
  place: 'calls',
  jobId: null,
  callerPartyId: CALLER,
  exceptionId: null,
  title: 'Priya Example',
  district: null,
  holder: null,
  standing: 'missed_call',
  since: minutesAgo(12),
  bookedDay: null,
  slot: null,
  hold: null,
};

const customer: DeskCustomerView = {
  partyId: CALLER,
  name: 'Priya Example',
  contact: [
    { kind: 'phone_e164', value: '+447700900931' },
    { kind: 'phone_e164', value: '+447700900932' },
    { kind: 'email', value: 'priya@example.invalid' },
  ],
  jobs: [
    {
      jobId: JOB_A,
      title: 'Fit a shelf',
      stage: 'scheduled',
      createdAt: minutesAgo(3000),
      address: '4 Example Road',
      propertyId: HOME,
      bookedDay: '2026-12-15',
      handyman: 'Sam Sample',
      acceptedPence: null,
    },
    {
      jobId: JOB_B,
      title: 'Hang a door',
      stage: 'done',
      createdAt: minutesAgo(9000),
      address: '4 Example Road',
      propertyId: HOME,
      bookedDay: null,
      handyman: 'Ravi Sample',
      acceptedPence: null,
    },
  ],
  money: { owedPence: 0, paidPence: 0 },
  stopContact: null,
  firstContact: { channel: 'whatsapp', at: '2026-11-02T09:00:00.000Z' },
  quotes: [],
  invoices: [],
  notCustomer: null,
  total: 0,
  timeline: [],
};

const record: DeskCustomerRecordView = {
  partyId: CALLER,
  homes: [
    {
      propertyId: HOME,
      address: '4 Example Road',
      as: ['job', 'tenant'],
      tenancies: [
        {
          tenancyId: uuid(650),
          landlord: { partyId: LANDLORD, name: 'Lena Landlord', landlordId: uuid(651) },
          startedAt: '2026-01-01T00:00:00.000Z',
          endedAt: null,
        },
      ],
    },
  ],
  photos: [
    {
      documentId: uuid(660),
      jobId: JOB_A,
      media: 'photo',
      from: 'customer',
      at: minutesAgo(100),
      url: 'https://files.example.invalid/shelf.jpg',
    },
    {
      documentId: uuid(661),
      jobId: null,
      media: 'video',
      from: 'customer',
      at: minutesAgo(50),
      url: 'https://files.example.invalid/wall.mp4',
    },
  ],
  notes: [{ noteId: uuid(670), text: 'Dog in the garden.', by: 'Ben', at: minutesAgo(200) }],
  calls: [
    {
      callId: CALL,
      at: minutesAgo(60),
      direction: 'inbound',
      status: 'completed',
      durationSeconds: 130,
      transcript: 'The shelf has come off the wall.',
      summary: null,
      recording: true,
    },
  ],
  emails: [],
};

const home: DeskHomeRecordView = {
  propertyId: HOME,
  address: '4 Example Road',
  letRooms: null,
  letRoomsSeen: null,
  accessNotes: 'Key safe by the door',
  parkingNotes: null,
  landlord: { partyId: LANDLORD, name: 'Lena Landlord', landlordId: uuid(651) },
  tenants: [
    {
      partyId: CALLER,
      name: 'Priya Example',
      tenancyId: uuid(650),
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: null,
    },
    {
      partyId: TENANT,
      name: 'Old Tenant',
      tenancyId: uuid(652),
      startedAt: '2024-01-01T00:00:00.000Z',
      endedAt: '2025-12-31T00:00:00.000Z',
    },
  ],
  jobs: [
    {
      id: JOB_A,
      title: 'Fit a shelf',
      who: { partyId: CALLER, name: 'Priya Example' },
      stage: 'scheduled' as const,
    },
    {
      id: JOB_B,
      title: 'Fix a tap',
      who: { partyId: NEIGHBOUR, name: 'Nia Neighbour' },
      stage: 'done' as const,
    },
  ].map((one) => ({
    jobId: one.id,
    title: one.title,
    stage: one.stage,
    createdAt: minutesAgo(3000),
    customer: one.who,
    quotes: [
      {
        jobId: one.id,
        title: one.title,
        versionId: uuid(680),
        versionNo: 1,
        state: 'paid' as const,
        fromOldApp: false,
        totalPence: 12000,
        depositPence: 3000,
        sentAt: minutesAgo(3000),
        channel: 'whatsapp' as const,
        openedAt: null,
        priceHeldUntil: null,
        followUps: 0,
        paid: null,
        handyman: 'Sam Sample',
        invoice: null,
      },
    ],
    invoices: [],
    photos: [],
    leftovers: [],
  })),
  file: { access: { getting_in: null, parking: null }, places: [], inventory: [] },
  visits: { open: null, done: [] },
  papers: [],
  notes: [],
};

const base = () => ({
  ...answer('me', meAs('operator', 'Test Operator')),
  ...answer('deskExceptions', { items: [] }),
  ...answer('deskHome', emptyDeskHome({ pipeline: [tile] })),
  ...answer('settingProposals', { proposals: [] }),
  ...answer('deskCustomer', customer, { partyId: CALLER }),
  ...answer('deskCustomerRecord', record, { partyId: CALLER }),
  ...answer('deskHomeRecord', home, { propertyId: HOME }),
});

const openCustomer = async () => {
  await userEvent.click(await screen.findByRole('button', { name: /Priya Example/ }));
  return screen.findByRole('region', { name: 'Customer' });
};

it('lists every number and how they first reached us, and opens a home from the Homes tab', async () => {
  renderApp({ at: '/desk/pipeline', answers: base() });
  const card = await openCustomer();
  expect(await within(card).findByText(/\+447700900932/)).toBeVisible();
  expect(within(card).getByText(/First reached us by WhatsApp/)).toBeVisible();

  await userEvent.click(within(card).getByRole('tab', { name: /Homes/ }));
  expect(await within(card).findByText('A job here · Tenant of Lena Landlord')).toBeVisible();
  await userEvent.click(within(card).getByRole('button', { name: /4 Example Road/ }));

  const opened = await screen.findByRole('region', { name: 'Home' });
  // Two customers' jobs stand at the one address, each with where its quote stands.
  expect(await within(opened).findByText('Fit a shelf')).toBeVisible();
  expect(within(opened).getByText('Fix a tap')).toBeVisible();
  expect(within(opened).getByText(/Priya Example · Booked/)).toBeVisible();
  expect(within(opened).getByText(/Nia Neighbour · Done/)).toBeVisible();
  expect(within(opened).getAllByText('Quote 1, £120.00: Paid')).toHaveLength(2);
  expect(within(opened).getByRole('link', { name: 'Lena Landlord' })).toHaveAttribute(
    'href',
    `/desk/landlords/${uuid(651)}`,
  );
  expect(within(opened).getByText('Old Tenant')).toBeVisible();
  expect(within(opened).getByText(/Tenant, .* to /)).toBeVisible();
});

it('names the handymen on live jobs above the notes, and saves a new one against the customer', async () => {
  const { calls } = renderApp({
    at: '/desk/pipeline',
    answers: {
      ...base(),
      // A job only accepted has no door the handyman reads notes at yet, so its handyman is not named.
      ...answer(
        'deskCustomer',
        {
          ...customer,
          jobs: [
            ...customer.jobs,
            { ...customer.jobs[0]!, jobId: uuid(642), stage: 'accepted', handyman: 'Ana Sample' },
          ],
        },
        { partyId: CALLER },
      ),
      ...answer('deskCustomerNote', { noteId: uuid(671) }, { partyId: CALLER }),
    },
  });
  const card = await openCustomer();
  await userEvent.click(within(card).getByRole('tab', { name: /Notes/ }));
  expect(
    await within(card).findByText(
      'Every handyman on this customer’s jobs reads these notes. On a live job now: Sam.',
    ),
  ).toBeVisible();
  expect(within(card).getByText('Dog in the garden.')).toBeVisible();
  await userEvent.type(within(card).getByRole('textbox', { name: 'Note' }), 'Ring before coming');
  await userEvent.click(within(card).getByRole('button', { name: 'Add note' }));
  await waitFor(() =>
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: `/v1/desk/customers/${CALLER}/notes`,
      body: { text: 'Ring before coming' },
    }),
  );
});

it('plays a call from the timeline and shows what was said', async () => {
  renderApp({
    at: '/desk/pipeline',
    answers: {
      ...base(),
      ...answer('deskCallRecording', { url: 'https://files.example.invalid/call.mp3' }, { callId: CALL }),
    },
  });
  const card = await openCustomer();
  expect(await within(card).findByText('The shelf has come off the wall.')).toBeInTheDocument();
  await userEvent.click(within(card).getByRole('button', { name: 'Play' }));
  expect(await within(card).findByLabelText('Call recording')).toHaveAttribute(
    'src',
    'https://files.example.invalid/call.mp3',
  );
});

it('shows each photo full size and a video to play, those waiting in messages too', async () => {
  renderApp({ at: '/desk/pipeline', answers: base() });
  const card = await openCustomer();
  await userEvent.click(within(card).getByRole('tab', { name: /Photos/ }));
  expect(await within(card).findByRole('link', { name: 'Open the photo full size' })).toHaveAttribute(
    'href',
    'https://files.example.invalid/shelf.jpg',
  );
  expect(within(card).getByLabelText('Video')).toHaveAttribute(
    'src',
    'https://files.example.invalid/wall.mp4',
  );
  expect(within(card).getByText('Waiting in their messages')).toBeVisible();
});

it('saves a home’s getting-in words in place', async () => {
  const { calls } = renderApp({
    at: `/desk/homes/${HOME}`,
    answers: {
      ...base(),
      ...answer('deskHomeAccess', { accessNotes: 'Side gate', parkingNotes: 'Drive' }, { propertyId: HOME }),
    },
  });
  const opened = await screen.findByRole('region', { name: 'Home' });
  const getting = await within(opened).findByRole('textbox', { name: 'Getting in' });
  expect(getting).toHaveValue('Key safe by the door');
  await userEvent.clear(getting);
  await userEvent.type(getting, 'Side gate');
  await userEvent.type(within(opened).getByRole('textbox', { name: 'Parking' }), 'Drive');
  await userEvent.click(
    within(within(opened).getByRole('form', { name: 'Getting in and parking' })).getByRole('button', {
      name: 'Save',
    }),
  );
  await waitFor(() =>
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      path: `/v1/desk/homes/${HOME}/access`,
      body: { accessNotes: 'Side gate', parkingNotes: 'Drive' },
    }),
  );
});

it('names the handymen on live jobs at this home above the home’s notes', async () => {
  renderApp({ at: `/desk/homes/${HOME}`, answers: base() });
  expect(
    await screen.findByText('Every handyman on this home’s jobs reads these notes. On a live job now: Sam.'),
  ).toBeVisible();
});

it('says so when a home cannot be opened', async () => {
  renderApp({
    at: `/desk/homes/${OTHER}`,
    answers: base(),
  });
  expect(await screen.findByText('This home could not be loaded.')).toBeVisible();
});

it('goes back to the cards from a home on a phone', async () => {
  asPhone();
  renderApp({ at: `/desk/homes/${HOME}`, answers: base() });
  await userEvent.click(await screen.findByRole('button', { name: 'Back to cards' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Home' })).toBeNull());
});

const MAIL = uuid(690);

it('puts a call on its own timeline line, once, with how it ended', async () => {
  renderApp({
    at: '/desk/pipeline',
    answers: {
      ...base(),
      ...answer(
        'deskCustomer',
        {
          ...customer,
          timeline: [
            {
              id: uuid(700),
              type: 'turn.recorded',
              at: minutesAgo(61),
              by: 'them',
              outcome: 'called',
              jobId: null,
            },
          ],
          total: 1,
        },
        { partyId: CALLER },
      ),
      ...answer(
        'deskCustomerRecord',
        { ...record, calls: [{ ...record.calls[0]!, status: 'no_answer', durationSeconds: 0 }] },
        { partyId: CALLER },
      ),
    },
  });
  const card = await openCustomer();
  const lines = await within(card).findAllByRole('listitem');
  expect(lines).toHaveLength(1);
  expect(lines[0]).toHaveTextContent('Rang us');
  expect(lines[0]).toHaveTextContent('They rang, not answered');
  expect(within(lines[0]!).getByRole('button', { name: 'Play' })).toBeVisible();
  expect(within(card).queryByText('Nothing recorded yet.')).toBeNull();
});

it('says a call still going is in progress, not unanswered', async () => {
  renderApp({
    at: '/desk/pipeline',
    answers: {
      ...base(),
      ...answer(
        'deskCustomer',
        {
          ...customer,
          timeline: [
            {
              id: uuid(700),
              type: 'turn.recorded',
              at: minutesAgo(61),
              by: 'them',
              outcome: 'called',
              jobId: null,
            },
          ],
          total: 1,
        },
        { partyId: CALLER },
      ),
      ...answer(
        'deskCustomerRecord',
        { ...record, calls: [{ ...record.calls[0]!, status: 'in_progress', durationSeconds: null }] },
        { partyId: CALLER },
      ),
    },
  });
  const card = await openCustomer();
  const lines = await within(card).findAllByRole('listitem');
  expect(lines).toHaveLength(1);
  expect(lines[0]).toHaveTextContent('Rang us');
  expect(lines[0]).toHaveTextContent('They rang, in progress');
  expect(within(lines[0]!).getByRole('button', { name: 'Play' })).toBeVisible();
  expect(within(card).queryByText('Nothing recorded yet.')).toBeNull();
});

it('lists a team email among the timeline lines, marks an unverified one and opens it on the stage', async () => {
  renderApp({
    at: '/desk/pipeline',
    answers: {
      ...base(),
      ...answer(
        'deskCustomerRecord',
        {
          ...record,
          calls: [],
          emails: [
            {
              emailId: MAIL,
              from: 'priya@example.invalid',
              subject: 'Shelf photos',
              receivedAt: minutesAgo(30),
              unverified: true,
            },
          ],
        },
        { partyId: CALLER },
      ),
      ...answer(
        'deskEmailOne',
        {
          id: MAIL,
          from: 'priya@example.invalid',
          fromName: null,
          to: ['maintenance@example.invalid'],
          subject: 'Shelf photos',
          receivedAt: minutesAgo(30),
          unread: false,
          unverified: true,
          attachmentCount: 0,
          cc: [],
          text: 'The shelf is on the floor.',
          attachments: [],
          customer: null,
        },
        { emailId: MAIL },
      ),
    },
  });
  const card = await openCustomer();
  expect(await within(card).findByText('priya@example.invalid · Unverified')).toBeVisible();
  await userEvent.click(within(card).getByRole('button', { name: 'Shelf photos' }));
  expect(await screen.findByText('The shelf is on the floor.')).toBeVisible();
});

it('lists only the contacts the header leaves out', async () => {
  renderApp({ at: '/desk/pipeline', answers: base() });
  const card = await openCustomer();
  expect(await within(card).findByText(/Also \+447700900932\./)).toBeVisible();
  expect(within(card).queryByText(/Also .*priya@example\.invalid/)).toBeNull();
});

it('opens the home from a job’s address on the Jobs tab and on the job card', async () => {
  const withHome = {
    ...answer(
      'jobSheet',
      sheet({
        viewer: 'desk',
        job: job(7, { title: 'Fit a shelf', stage: 'scheduled' }),
        desk: {
          versions: [],
          quote: null,
          paidPence: 0,
          refundedPence: 0,
          leftPence: null,
          home: { propertyId: HOME, address: '4 Example Road' },
        },
      }),
      { jobId: uuid(7) },
    ),
  };
  renderApp({ at: `/desk/jobs/${uuid(7)}`, answers: { ...base(), ...withHome } });
  const job7 = await screen.findByRole('region', { name: 'Job' });
  await userEvent.click(await within(job7).findByRole('button', { name: '4 Example Road' }));
  expect(await screen.findByRole('region', { name: 'Home' })).toBeVisible();
});

it('opens the home from a job’s address on the customer’s Jobs tab', async () => {
  renderApp({ at: '/desk/pipeline', answers: base() });
  const card = await openCustomer();
  await userEvent.click(within(card).getByRole('tab', { name: /Jobs/ }));
  const address = (await within(card).findAllByRole('button', { name: '4 Example Road' }))[0]!;
  // The job detail line starts with the address; the row must name it once, as the button.
  expect(address.closest('li')!.textContent!.split('4 Example Road')).toHaveLength(2);
  await userEvent.click(address);
  expect(await screen.findByRole('region', { name: 'Home' })).toBeVisible();
});
