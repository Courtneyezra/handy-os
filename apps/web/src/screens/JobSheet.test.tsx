// @vitest-environment jsdom
/** The job sheet, for each of the three people who can open one. */
import { webcrypto } from 'node:crypto';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { pathOf } from '../api/client';
import { handymanQuote, job, meAs, minutesAgo, sheet, trail } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const JOB_ID = sheet().job.jobId;
const RECEIPT_DOC = '00000000-0000-4000-8000-000000000891';
const at = `/jobs/${JOB_ID}`;
const section = (name: string) => screen.getByRole('region', { name });
const open = (role: 'contractor' | 'operator', body = sheet()) =>
  renderApp({ at, answers: { ...answer('me', meAs(role)), ...answer('jobSheet', body, { jobId: JOB_ID }) } });

describe('the job sheet', () => {
  it('gives the job’s handyman the scope, the materials to bring, the photos, and the door', async () => {
    open('contractor');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Re-grout the bathroom tiles' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Quoted')).toBeInTheDocument();

    const scope = section('Scope');
    expect(scope).toHaveTextContent('Rake out and re-grout the tiles round the bath.');
    expect(
      within(scope)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Rake out the old grout1h 30m', 'Re-grout and seal2h']);

    const materials = section('Materials');
    expect(materials).toHaveTextContent('What to bring or pick up');
    expect(
      within(materials)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Grout, white2 kg£6.50 each · £13.00', 'Sanitary silicone1 tube']);

    // On record, and this fixture has no file address: each photo says it cannot be viewed yet.
    expect(
      within(section('Photos'))
        .getAllByRole('img')
        .map((img) => img.getAttribute('aria-label')),
    ).toEqual([
      'Photo 1: From the customer, not available to view yet',
      'Photo 2: From the customer, not available to view yet',
    ]);

    const visit = section('The visit');
    expect(visit).toHaveTextContent('Test Customer');
    expect(visit).toHaveTextContent('3 Example Road');
    expect(visit).toHaveTextContent('Nottingham NG3 1AA');
    expect(visit).toHaveTextContent('Getting in: Side gate is unlocked.');
    expect(visit).toHaveTextContent('Parking: On the street, outside.');
    // The chain, the record, and Ben's complaint and refund are the desk's.
    expect(screen.queryByRole('region', { name: 'For Ben' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Offers' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'What has happened' })).not.toBeInTheDocument();
  });

  // The approved plan for quotes to send themselves (December 2026): a job paid on an unsure scope is
  // its handyman's to check against the photos.
  it('asks the booked handyman to check the photos of a job sold before the work was certain', async () => {
    open('contractor', { ...sheet(), checkFirst: true });
    const check = await screen.findByRole('region', { name: 'Check the photos first' });
    expect(check).toHaveTextContent('Look at the photos before you go.');
    expect(check).toHaveTextContent('record the extra work on video');
  });

  it('does not send the handyman to photos a job sold before the work was certain does not have', async () => {
    open('contractor', sheet({ checkFirst: true, photos: [] }));
    const check = await screen.findByRole('region', { name: 'Check the work first' });
    expect(check).toHaveTextContent('There are no photos, so check the work before you start.');
    expect(check).not.toHaveTextContent('Look at the photos');
  });

  // Piece 4 of the approved landlord offer plan: the job sheet shows a handyman where things are in
  // the home and what is in it.
  describe("the home's file", () => {
    const access = { getting_in: null, parking: null };
    const itemId = '00000000-0000-4000-8000-000000000892';

    it('lists where things are and what is in the home, with its photo', async () => {
      open(
        'contractor',
        sheet({
          homeFile: {
            access,
            places: [
              {
                kind: 'stopcock',
                where: 'Behind the washing machine',
                note: 'Turn clockwise',
                updatedAt: '2026-12-01T09:00:00.000Z',
              },
            ],
            inventory: [
              {
                itemId,
                item: 'Boiler',
                make: 'Worcester',
                model: 'Greenstar 30i',
                year: 2019,
                photoUrl: 'https://files.example.invalid/boiler.png',
              },
            ],
          },
        }),
      );
      const card = await screen.findByLabelText('Home file');
      expect(card).toHaveTextContent(
        'Stopcock (water shut-off): Behind the washing machine (Turn clockwise)',
      );
      expect(card).toHaveTextContent('Boiler, Worcester Greenstar 30i, 2019');
      expect(within(card).getByRole('img', { name: 'Photo of Boiler' })).toHaveAttribute(
        'src',
        'https://files.example.invalid/boiler.png',
      );
    });

    it('has no Where things are heading when only the inventory is on file', async () => {
      open(
        'contractor',
        sheet({
          homeFile: {
            access,
            places: [],
            inventory: [{ itemId, item: 'Oven', make: '', model: '', year: null, photoUrl: null }],
          },
        }),
      );
      const card = await screen.findByLabelText('Home file');
      expect(card).toHaveTextContent('Oven');
      expect(within(card).queryByText('Where things are')).not.toBeInTheDocument();
    });

    it('shows no card for a home with nothing on file', async () => {
      open('contractor', sheet({ homeFile: { access, places: [], inventory: [] } }));
      await screen.findByRole('heading', { level: 1, name: 'Re-grout the bathroom tiles' });
      expect(screen.queryByLabelText('Home file')).not.toBeInTheDocument();
    });
  });

  it('shows a photo once it has an address to load from', async () => {
    const [first, second] = sheet().photos;
    open(
      'contractor',
      sheet({ photos: [{ ...first!, url: 'https://files.example.invalid/a.jpg' }, second!] }),
    );
    const photos = within(await screen.findByRole('region', { name: 'Photos' })).getAllByRole('img');
    expect(photos[0]).toHaveAttribute('src', 'https://files.example.invalid/a.jpg');
    expect(photos[0]).toHaveAttribute('alt', 'Photo 1: From the customer');
  });

  it('opens a stored customer video with the existing media strip and keeps an unavailable video explicit', async () => {
    open(
      'contractor',
      sheet({
        photos: [
          {
            documentId: RECEIPT_DOC,
            kind: 'customer_video',
            url: 'https://files.example.invalid/customer.mp4',
          },
          { documentId: '00000000-0000-4000-8000-000000000892', kind: 'customer_video', url: null },
        ],
      }),
    );
    const thumb = await screen.findByRole('button', { name: 'Enlarge video 1 from the customer' });
    expect(screen.getByText('Customer video, not available to view yet')).toBeInTheDocument();
    await userEvent.click(thumb);
    const viewer = screen.getByRole('dialog', { name: 'Video 1 from the customer' });
    const video = within(viewer).getByLabelText('Video 1 from the customer');
    expect(video.tagName).toBe('VIDEO');
    expect(video).toHaveAttribute('src', 'https://files.example.invalid/customer.mp4');
    expect(video).toHaveAttribute('controls');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(thumb).toHaveFocus();
  });

  it('gives a handyman who has only been offered the job the work, and says when he will see the rest', async () => {
    open(
      'contractor',
      sheet({
        viewer: 'offered',
        visit: null,
        lead: null,
        job: job(1, { title: 'Hang three internal doors' }),
      }),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Hang three internal doors' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Offered to you')).toBeInTheDocument();
    expect(
      screen.getByText('You see the customer and the address once the job is yours.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Nottingham NG2')).toBeInTheDocument();
    expect(section('Materials')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'The visit' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Test Customer');
  });

  it('gives the job’s handyman the scope and his record, without the door, once the job is finished', async () => {
    open(
      'contractor',
      sheet({ visit: null, job: job(1, { title: 'Fit a new kitchen worktop', stage: 'done' }) }),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Fit a new kitchen worktop' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(section('Scope')).toHaveTextContent('Rake out and re-grout the tiles round the bath.');
    expect(section('Materials')).toBeInTheDocument();
    expect(
      screen.getByText('The customer and the address are not shown once the job is finished.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'The visit' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Test Customer');
    expect(document.body).not.toHaveTextContent('Side gate');
  });

  it('gives the desk who holds it, who was offered it, and what has happened', async () => {
    open(
      'operator',
      sheet({
        viewer: 'desk',
        lead: null,
        offers: [
          trail(1),
          trail(2, { response: 'timed_out' }),
          trail(3, {
            contractorName: 'Test Handyman Three',
            response: null,
            respondedAt: null,
            offeredAt: minutesAgo(5),
            expiresAt: minutesAgo(-25),
          }),
        ],
        timeline: [
          { type: 'job.created', at: minutesAgo(26 * 60), actor: 'system' },
          { type: 'offer.responded', at: minutesAgo(130), actor: 'person' },
          { type: 'job.stage_changed', at: minutesAgo(60), actor: 'agent' },
        ],
      }),
    );
    expect(await screen.findByRole('region', { name: 'Who holds it' })).toHaveTextContent('Nobody yet.');
    expect(
      within(section('Offers'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      '1. Test Handymandeclined, 09:10',
      '2. Test Handyman Twono answer, 09:40',
      '3. Test Handyman Threeoffered 10:55, not answered yet',
    ]);
    expect(
      within(section('What has happened'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Job createdMon 5 Oct, 09:00, by the system',
      'Offer responded08:50, by a person',
      'Job stage changed10:00, by the desk',
    ]);
    expect(section('The visit')).toHaveTextContent('3 Example Road');
    expect(section('For Ben')).toBeInTheDocument();
  });

  it('lets the desk open a complaint and ask for a refund', async () => {
    const { calls } = renderApp({
      at,
      answers: {
        ...answer('me', meAs('operator')),
        ...answer('jobSheet', sheet({ viewer: 'desk', lead: null }), { jobId: JOB_ID }),
        ...answer('raiseJobComplaint', { id: 'complaint:raised', assignee: 'desk' }, { jobId: JOB_ID }),
        ...answer('raiseJobRefund', { id: 'refund:raised', assignee: 'founder' }, { jobId: JOB_ID }),
      },
    });
    const refund = await screen.findByRole('button', { name: 'Ask for a refund' });
    expect(refund).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Open a complaint' }));
    await userEvent.type(screen.getByLabelText('Refund, in pounds'), '300');
    // A refund is asked for with its reason (WP9; PRD 26).
    expect(refund).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Why the refund is given'), 'work_not_done');
    await userEvent.click(refund);
    expect(await screen.findByText('Above £250, so it is with the founder.')).toBeInTheDocument();
    expect(calls.map((call) => [call.path, call.body])).toEqual([
      ['/v1/me', undefined],
      [pathOf('jobSheet', { jobId: JOB_ID }), undefined],
      [pathOf('deskJobThread', { jobId: JOB_ID }), undefined],
      [pathOf('deskJobContext', { jobId: JOB_ID }), undefined],
      [pathOf('deskJobEvents', { jobId: JOB_ID }), undefined],
      [pathOf('raiseJobComplaint', { jobId: JOB_ID }), {}],
      [pathOf('raiseJobRefund', { jobId: JOB_ID }), { amountPence: 30_000, reason: 'work_not_done' }],
    ]);
  });

  it('says there is no such job when the API says it is none of his, without saying which', async () => {
    renderApp({
      at,
      answers: { ...answer('me', meAs('contractor')), [`/v1/jobs/${JOB_ID}`]: refusal(404, 'not_found') },
    });
    expect(await screen.findByText('No such job')).toBeInTheDocument();
    expect(screen.getByText('It does not exist, or it is not one of yours.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/work');
  });

  it('says it could not load the job when the API fails', async () => {
    renderApp({
      at,
      answers: { ...answer('me', meAs('operator')), [`/v1/jobs/${JOB_ID}`]: refusal(500, 'internal') },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the job.');
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/desk');
  });

  it('gives the booked job directions, a call, a message, and his pay', async () => {
    const body = sheet({ job: job(1, { title: 'Re-grout the bathroom tiles', stage: 'scheduled' }) });
    renderApp({
      at,
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('jobSheet', body, { jobId: JOB_ID }),
        // A booked job's quote is already approved, so it is not his to check any more.
        ...answer(
          'handymanQuote',
          handymanQuote(JOB_ID, { payPence: 8800, editable: false, status: 'approved' }),
          {
            jobId: JOB_ID,
          },
        ),
        ...answer(
          'handymanThread',
          {
            jobId: JOB_ID,
            customerName: 'Test Customer',
            banner: 'She sees the business number, never yours. This thread is kept on the job.',
            window: { state: 'open', channel: 'whatsapp', opensUntil: null, notice: null },
            presets: [],
            messages: [],
            events: [],
          },
          { jobId: JOB_ID },
        ),
      },
    });
    const visit = await screen.findByRole('region', { name: 'The visit' });
    expect(within(visit).getByRole('link', { name: 'Directions' })).toHaveAttribute(
      'href',
      'https://maps.google.com/maps?q=3%20Example%20Road%2C%20Nottingham%2C%20NG3%201AA',
    );
    expect(within(visit).getByRole('link', { name: 'Message' })).toHaveAttribute(
      'href',
      `/jobs/${JOB_ID}/messages`,
    );
    expect(within(visit).getByRole('button', { name: 'Call' })).toBeInTheDocument();
    expect(await screen.findByText('This job pays you £88.00.')).toBeInTheDocument();
    expect(
      within(section('Materials'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Grout, white2 kg£6.50 each · £13.00', 'Sanitary silicone1 tube']);
    expect(screen.getByRole('checkbox', { name: 'Packed Grout, white' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Message' }));
    expect(await screen.findByRole('textbox', { name: /^Message / })).toBeInTheDocument();
    expect(screen.getByText(/never yours/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('3 Example Road');
  });

  // HAO-965: the allocated handyman sees the quote the customer accepted, as the approved plan sets out.
  const line = {
    lineKey: 'line_1',
    description: 'Put up three shelves',
    minutes: 90,
    included: ['Fix three shelves to the wall'],
    notIncluded: ['Painting the wall'],
    supply: 'Customer supplies: shelves',
    checkOnArrival: ['Is the wall plasterboard?'],
  };
  const openAgreed = (agreed: NonNullable<ReturnType<typeof handymanQuote>['agreed']>) =>
    renderApp({
      at,
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer(
          'jobSheet',
          // The intake's own list of assumptions, which the agreed lines replace.
          sheet({
            scope: {
              ...sheet().scope,
              lines: [
                {
                  description: 'Shelves',
                  minutes: 90,
                  aiMinutes: 90,
                  assumptions: ['The wall is brick'],
                  notIncluded: [],
                },
              ],
            },
          }),
          { jobId: JOB_ID },
        ),
        ...answer('handymanQuote', handymanQuote(JOB_ID, { agreed }), { jobId: JOB_ID }),
      },
    });

  it('shows the handyman what was agreed, line by line, and marks what a later agreement changed', async () => {
    openAgreed({
      agreedOn: '2026-12-03T10:00:00.000Z',
      waitingForCustomer: false,
      versionNo: 2,
      lines: [
        { ...line, changed: { on: '2026-12-05T10:00:00.000Z', added: false, was: 'Put up two shelves' } },
      ],
      removed: [{ description: 'Hang a mirror', on: '2026-12-05T10:00:00.000Z' }],
    });
    const agreed = await screen.findByRole('region', { name: 'What was agreed' });
    expect(agreed).toHaveTextContent('Agreed Thu 3 Dec');
    expect(agreed).toHaveTextContent('Version 2');
    expect(agreed).toHaveTextContent('Put up three shelves1h 30m');
    expect(agreed).toHaveTextContent('Changed Sat 5 Dec');
    expect(agreed).toHaveTextContent('Was: Put up two shelves');
    expect(agreed).toHaveTextContent('Included: Fix three shelves to the wall');
    expect(agreed).toHaveTextContent('Not included: Painting the wall');
    expect(agreed).toHaveTextContent('Customer supplies: shelves');
    expect(agreed).toHaveTextContent('Check on arrival: Is the wall plasterboard?');
    expect(agreed).toHaveTextContent('Taken off Sat 5 Dec: Hang a mirror');
    expect(screen.queryByRole('region', { name: 'What the price assumes' })).not.toBeInTheDocument();
  });

  it('says a quoted job nobody has booked is waiting for the customer, above the same lines', async () => {
    openAgreed({ agreedOn: null, waitingForCustomer: true, versionNo: 1, lines: [line], removed: [] });
    const quoted = await screen.findByRole('region', { name: 'The quoted work' });
    expect(quoted).toHaveTextContent('Waiting for the customer to book');
    expect(quoted).toHaveTextContent('Put up three shelves');
    expect(quoted).not.toHaveTextContent('Agreed');
  });

  it('shows the real progress result after each job action', async () => {
    const tasks = sheet().tasks;
    const photos = tasks.flatMap((task, index) => [
      {
        documentId: `00000000-0000-4000-8000-${String(410 + index * 2).padStart(12, '0')}`,
        kind: 'before' as const,
        url: 'https://files.example.invalid/photo.jpg',
        taskId: task.taskId,
      },
      {
        documentId: `00000000-0000-4000-8000-${String(411 + index * 2).padStart(12, '0')}`,
        kind: 'after' as const,
        url: 'https://files.example.invalid/photo.jpg',
        taskId: task.taskId,
      },
    ]);
    const booked = sheet({
      job: job(1, { title: 'Re-grout the bathroom tiles', stage: 'scheduled' }),
      progress: { step: 'arrived', day: '2026-10-12' },
      photos,
    });
    const { calls } = renderApp({
      at,
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer('jobSheet', booked, { jobId: JOB_ID }),
        ...answer(
          'jobComplete',
          { step: 'complete', words: 'Test Handyman has finished the work.' },
          { jobId: JOB_ID },
        ),
        ...answer('jobRunningLate', { told: 2, toMove: 1 }, { jobId: JOB_ID }),
      },
    });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(day).not.toHaveTextContent('She gets, from Handy Services:');
    expect(day).not.toHaveTextContent('Test Handyman has finished the work.');
    expect(day).toHaveTextContent('Paid after sign-off.');
    const finish = within(day).getByRole('button', { name: 'Finish job' });
    expect(finish).toBeDisabled();
    await userEvent.click(within(day).getByRole('checkbox', { name: 'I confirm the work is complete' }));
    expect(finish).toBeEnabled();
    await userEvent.click(finish);
    const completed = calls.find((call) => call.path.endsWith('/complete'));
    expect(completed?.body).toEqual({ nothingToReport: true });
    // The page keeps one live region mounted for announcements; the result is the status that speaks.
    expect(
      screen
        .getAllByRole('status')
        .some((status) => status.textContent?.includes('Test Handyman has finished the work.')),
    ).toBe(true);

    // The accepted plan for a late job: the tap asks how late, and the app tells today's customers.
    await userEvent.click(screen.getByRole('button', { name: 'Running late' }));
    const how = within(day).getByRole('group', { name: 'How late are you' });
    expect(
      within(how)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['15 min', '30 min', '60 min', 'More']);
    await userEvent.click(within(how).getByRole('button', { name: 'More' }));
    await userEvent.click(within(how).getByRole('button', { name: '1 hr 30' }));
    expect(calls.find((call) => call.path.endsWith('/running-late'))?.body).toEqual({ minutes: 90 });
    expect(
      await within(day).findByText(
        '2 customers are being told the new time. 1 customer is being told the visit no longer fits the day.',
      ),
    ).toBeInTheDocument();

    await userEvent.click(within(day).getByText('Extra or changed work', { exact: true }));
    await userEvent.click(within(day).getByText('Add a receipt', { exact: true }));
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /paid|pounds|price/i })).toHaveAccessibleName(
      'What you paid for each, in pounds',
    );
  });

  it('sends on my way, and keeps the button when she has not been told', async () => {
    const { calls } = renderApp({
      at,
      answers: {
        ...answer('me', meAs('contractor')),
        ...answer(
          'jobSheet',
          sheet({ job: job(1, { stage: 'in_progress', title: 'Re-grout the bathroom tiles' }) }),
          { jobId: JOB_ID },
        ),
        ...answer(
          'jobProgress',
          { step: 'on_my_way', words: 'Test Handyman is on the way.' },
          { jobId: JOB_ID },
        ),
      },
    });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(day).not.toHaveTextContent('Test Handyman is on the way.');
    await userEvent.click(within(day).getByRole('button', { name: "I'm on my way" }));
    expect(calls.find((call) => call.path.endsWith('/progress'))?.body).toEqual({ step: 'on_my_way' });
    expect(await within(day).findByRole('status')).toHaveTextContent('Test Handyman is on the way.');
  });

  it('sends a receipt from the day to Ben, not to the quote, and keeps the form when it fails', async () => {
    const answers: Record<string, unknown> = {
      ...answer('me', meAs('contractor')),
      ...answer(
        'jobSheet',
        sheet({ job: job(1, { stage: 'scheduled', title: 'Re-grout the bathroom tiles' }) }),
        { jobId: JOB_ID },
      ),
      ...answer(
        'jobFileUpload',
        {
          documentId: RECEIPT_DOC,
          uploadUrl: 'https://files.example.invalid/upload',
          headers: { 'content-type': 'image/png' },
        },
        { jobId: JOB_ID },
      ),
      ...answer(
        'jobFileStored',
        { documentId: RECEIPT_DOC, durability: 'stored', url: null },
        { jobId: JOB_ID, documentId: RECEIPT_DOC },
      ),
    };
    const { calls } = renderApp({ at, answers });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await userEvent.click(within(day).getByText('Add a receipt', { exact: true }));
    await userEvent.type(within(day).getByRole('textbox', { name: 'Material name' }), 'Wall plugs');
    await userEvent.clear(within(day).getByRole('textbox', { name: 'Quantity' }));
    await userEvent.type(within(day).getByRole('textbox', { name: 'Quantity' }), '3');
    await userEvent.type(
      within(day).getByRole('textbox', { name: 'What you paid for each, in pounds' }),
      '1.20',
    );
    const file = new File([Uint8Array.from([1, 2, 3])], 'receipt.png', { type: 'image/png' });
    await userEvent.upload(within(day).getByLabelText('Receipt photo'), file);
    await userEvent.click(within(day).getByRole('button', { name: 'Add the receipt' }));
    expect(await within(day).findByRole('alert')).toHaveTextContent('That receipt was not added. Try again.');
    expect(within(day).getByRole('textbox', { name: 'Material name' })).toHaveValue('Wall plugs');
    expect(within(day).getByRole('textbox', { name: 'What you paid for each, in pounds' })).toHaveValue(
      '1.20',
    );

    answers[`POST /v1/jobs/${JOB_ID}/receipts`] = refusal(409, 'already_checked');
    await userEvent.click(within(day).getByRole('button', { name: 'Add the receipt' }));
    expect(await within(day).findByText('Ben has already checked this receipt.')).toHaveAttribute(
      'role',
      'alert',
    );
    expect(within(day).queryByText('Receipt sent. Ben will check it.')).not.toBeInTheDocument();

    Object.assign(
      answers,
      answer('jobReceipt', { documentId: '00000000-0000-4000-8000-000000000891' }, { jobId: JOB_ID }),
    );
    await userEvent.click(within(day).getByRole('button', { name: 'Add the receipt' }));
    expect(await within(day).findByText('Receipt sent. Ben will check it.')).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    const uploadPath = `/v1/jobs/${JOB_ID}/files`;
    const storedPath = `/v1/jobs/${JOB_ID}/files/${RECEIPT_DOC}`;
    const receiptPath = `/v1/jobs/${JOB_ID}/receipts`;
    expect(posts.map((call) => call.path)).toEqual([
      uploadPath,
      storedPath,
      receiptPath,
      uploadPath,
      storedPath,
      receiptPath,
      uploadPath,
      storedPath,
      receiptPath,
    ]);
    expect(posts[8]?.body).toEqual({
      name: 'Wall plugs',
      quantity: 3,
      receiptUnitPence: 120,
      documentId: RECEIPT_DOC,
    });
    expect(within(day).getByRole('textbox', { name: 'Material name' })).toHaveValue('');
  });
});

it('shows Ben the exact event record and filters by event type and actor', async () => {
  const ids = ['00000000-0000-4000-8000-000000000881', '00000000-0000-4000-8000-000000000882'];
  renderApp({
    at,
    answers: {
      ...answer('me', meAs('operator')),
      ...answer('jobSheet', sheet({ viewer: 'desk' }), { jobId: JOB_ID }),
      ...answer(
        'deskJobEvents',
        {
          events: [
            {
              id: ids[0]!,
              type: 'job.created',
              actor: 'system:intake',
              subject: 'jobs',
              subjectId: JOB_ID,
              at: '2026-11-04T10:00:00.000Z',
              payload: {},
            },
            {
              id: ids[1]!,
              type: 'quote.auto_send_decided',
              actor: 'agent:sku-auto-send',
              subject: 'quote_versions',
              subjectId: ids[1]!,
              at: '2026-11-04T10:01:00.000Z',
              payload: { quoteId: ids[0]! },
            },
          ],
        },
        { jobId: JOB_ID },
      ),
    },
  });
  const record = await screen.findByRole('region', { name: 'Why: event record' });
  expect(within(record).getAllByRole('listitem')).toHaveLength(2);
  expect(record).toHaveTextContent('agent:sku-auto-send');
  expect(record).toHaveTextContent('2026-11-04T10:01:00.000Z');
  await userEvent.selectOptions(within(record).getByLabelText('Event type'), 'quote.auto_send_decided');
  expect(within(record).getAllByRole('listitem')).toHaveLength(1);
  await userEvent.selectOptions(within(record).getByLabelText('Actor'), 'system:intake');
  expect(record).toHaveTextContent('No matching events');
});

// The approved payer-name plan: Ben changes the name on a quote by hand from the job page.
describe('the name on the quote', () => {
  const SET_NAME = pathOf('deskSetQuoteName', { jobId: JOB_ID });
  const named = (quoteName: NonNullable<ReturnType<typeof sheet>['quoteName']>) =>
    sheet({ viewer: 'desk', quoteName });
  const openAs = (body: ReturnType<typeof sheet>, more = {}) =>
    renderApp({
      at,
      answers: { ...answer('me', meAs('operator')), ...answer('jobSheet', body, { jobId: JOB_ID }), ...more },
    });
  const panel = () => screen.findByRole('group', { name: 'Name on the quote' });

  it('sends the payer’s name, and says it is a company when Ben ticks that', async () => {
    const { calls } = openAs(
      named({ name: null, organisation: false, locked: null }),
      answer('deskSetQuoteName', { changed: true }, { jobId: JOB_ID }),
    );
    const group = await panel();
    expect(group).toHaveTextContent("the customer's own");
    await userEvent.click(within(group).getByRole('button', { name: 'Change the name' }));
    await userEvent.type(
      within(group).getByLabelText('Who the quote and invoice are for'),
      'Penhallow Lettings',
    );
    await userEvent.click(within(group).getByRole('checkbox', { name: 'A company or organisation' }));
    await userEvent.click(within(group).getByRole('button', { name: 'Save name' }));
    await within(group).findByRole('button', { name: 'Change the name' });
    expect(calls.filter((call) => call.path === SET_NAME).map((call) => call.body)).toEqual([
      { name: 'Penhallow Lettings', organisation: true },
    ]);
  });

  it('goes back to the customer’s name in one press', async () => {
    const { calls } = openAs(
      named({ name: 'Orla Penhallow', organisation: false, locked: null }),
      answer('deskSetQuoteName', { changed: true }, { jobId: JOB_ID }),
    );
    await userEvent.click(within(await panel()).getByRole('button', { name: "Use the customer's name" }));
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.path === SET_NAME).map((call) => call.body)).toEqual([
        { name: null },
      ]),
    );
  });

  it('keeps the form open and says why a name was refused', async () => {
    openAs(named({ name: null, organisation: false, locked: null }), {
      [SET_NAME]: refusal(409, 'not_a_name'),
    });
    const group = await panel();
    await userEvent.click(within(group).getByRole('button', { name: 'Change the name' }));
    await userEvent.type(within(group).getByLabelText('Who the quote and invoice are for'), '07700 900963');
    await userEvent.click(within(group).getByRole('button', { name: 'Save name' }));
    expect(await within(group).findByRole('alert')).toHaveTextContent('That is not a name.');
    expect(within(group).getByRole('button', { name: 'Save name' })).toBeInTheDocument();
  });

  it('offers no change once the invoice has been issued', async () => {
    openAs(named({ name: 'Orla Penhallow', organisation: false, locked: 'invoiced' }));
    const group = await panel();
    expect(group).toHaveTextContent('The invoice has been issued, so the name on it stays.');
    expect(within(group).queryByRole('button')).toBeNull();
  });
});
