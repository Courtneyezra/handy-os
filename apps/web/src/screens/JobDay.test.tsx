// @vitest-environment jsdom
/**
 * The day's two money-touching parts. Extra or changed work is recorded on video, never priced by him: he answers
 * what Handy cannot tell, reads the changes, the time and his pay, and sends it. A receipt says which line of the job it is for, and the
 * screen says what became of it in his words.
 */
import { earlyStartWaitWords, type JobSheet as Sheet } from '@handy-os/contracts';
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { handymanQuote, job, meAs, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';
import { standInCamera } from '../test/recorder';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const JOB_ID = sheet().job.jobId;
const RECEIPT_DOC = '00000000-0000-4000-8000-000000000891';
const at = `/jobs/${JOB_ID}`;
const booked = sheet({ job: job(1, { stage: 'scheduled', title: 'Re-grout the bathroom tiles' }) });
const EXTRA_ID = '00000000-0000-4000-8000-000000000880';

const base = (): Record<string, unknown> => ({
  ...answer('me', meAs('contractor')),
  ...answer('jobSheet', booked, { jobId: JOB_ID }),
  ...answer('jobExtraWork', { extraWorkId: EXTRA_ID, status: 'pricing' }, { jobId: JOB_ID }),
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
});

const addReceipt = async (day: HTMLElement) => {
  await userEvent.click(within(day).getByText('Add a receipt', { exact: true }));
  await userEvent.type(within(day).getByRole('textbox', { name: 'Material name' }), 'Wall plugs');
  await userEvent.type(
    within(day).getByRole('textbox', { name: 'What you paid for each, in pounds' }),
    '1.20',
  );
  const file = new File([Uint8Array.from([1, 2, 3])], 'receipt.png', { type: 'image/png' });
  await userEvent.upload(within(day).getByLabelText('Receipt photo'), file);
  await userEvent.click(within(day).getByRole('button', { name: 'Add the receipt' }));
};

// The accepted plan for extra work: "Handy's AI should set the time, parts and price", and the
// handyman's answer to the check: "Yes, the handyman sees the time and pay, then taps Send".
describe('extra work on the day', () => {
  const FIND = 'Two more curtain rails are loose, in the back bedroom and the landing';
  const extraWork = (over: Partial<NonNullable<Sheet['extraWork']>>): Sheet['extraWork'] => ({
    extraWorkId: EXTRA_ID,
    status: 'checking',
    description: FIND,
    hasVideo: true,
    photoCount: 1,
    withBen: false,
    canCorrect: true,
    priced: {
      title: 'Refix two curtain rails',
      changes: [
        { change: 'added', title: 'Refix two curtain rails', minutes: 120 },
        { change: 'removed', title: 'Put up three shelves', minutes: 90 },
      ],
      minutesChange: 30,
      parts: [{ name: 'Wall plugs', quantity: 8 }],
      payChangePence: -1600,
    },
    ...over,
  });
  const answersWith = (extra: Sheet['extraWork']) => ({
    ...base(),
    ...answer('jobSheet', { ...booked, extraWork: extra }, { jobId: JOB_ID }),
    ...answer('jobExtraWorkSend', { extraWorkId: EXTRA_ID, status: 'proposed' }, { jobId: JOB_ID }),
    ...answer('jobExtraWorkNotRight', { extraWorkId: EXTRA_ID, status: 'pricing' }, { jobId: JOB_ID }),
  });
  const bodyOf = (calls: { path: string; body?: unknown }[], ending: string) =>
    calls.find((call) => call.path.endsWith(ending))?.body;

  const openForm = async () => {
    const day = await screen.findByRole('region', { name: 'On the day' });
    await userEvent.click(within(day).getByText('Extra or changed work', { exact: true }));
    return within(day).getByRole('group', { name: 'Video of the work' }).closest('form')!;
  };
  const recordVideo = async (form: HTMLElement) => {
    await userEvent.click(within(form).getByRole('button', { name: 'Record video' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Stop recording' }));
  };

  // The captain: "Extra work should have be video input and text and images as optional", and "not a
  // video upload but an in browser video recording with upload".
  it('records a video in the page, with words and photos if he likes, and sends them for a price', async () => {
    standInCamera();
    const { calls } = renderApp({ at, answers: base() });
    const form = await openForm();
    expect(within(form).queryByRole('combobox')).toBeNull();
    expect(within(form).queryByRole('spinbutton')).toBeNull();
    expect(within(form).queryByRole('searchbox')).toBeNull();
    expect(form.querySelector('input[accept^="video"]')).toBeNull();
    const ask = within(form).getByRole('button', { name: 'Get the price' });
    await userEvent.type(
      within(form).getByRole('textbox', { name: 'Anything to add in words (optional)' }),
      FIND,
    );
    expect(ask).toBeDisabled();
    await userEvent.click(within(form).getByRole('button', { name: 'Record video' }));
    expect(ask).toBeDisabled();
    await userEvent.click(within(form).getByRole('button', { name: 'Stop recording' }));
    expect(await within(form).findByText('Video added')).toBeVisible();
    await userEvent.click(ask);
    await waitFor(() => expect(bodyOf(calls, '/extra-work')).toBeDefined());
    expect(bodyOf(calls, '/extra-work')).toEqual({ videoId: RECEIPT_DOC, description: FIND });
    expect(bodyOf(calls, '/files')).toMatchObject({ kind: 'extra_work_video', contentType: 'video/mp4' });
  });

  // A recording is nowhere on the phone to choose again.
  it('keeps a recording that did not upload, and sends the same one again', async () => {
    standInCamera();
    const answers = base();
    const uploads = `POST /v1/jobs/${JOB_ID}/files`;
    const accepted = answers[uploads];
    answers[uploads] = refusal(500, 'internal');
    const { calls } = renderApp({ at, answers });
    const form = await openForm();
    await recordVideo(form);
    expect(await within(form).findByRole('alert')).toHaveTextContent('That video could not be added.');
    answers[uploads] = accepted;
    await userEvent.click(within(form).getByRole('button', { name: 'Try adding it again' }));
    expect(await within(form).findByText('Video added')).toBeVisible();
    const [first, second] = calls.filter((call) => call.path.endsWith('/files'));
    expect(second!.body).toEqual(first!.body);
  });

  it('asks him Handy’s questions and sends his answers', async () => {
    const asking = extraWork({
      status: 'asking',
      canCorrect: false,
      priced: undefined,
      questions: ['Are the rails metal or wooden?'],
    });
    const { calls } = renderApp({
      at,
      answers: {
        ...answersWith(asking),
        ...answer('jobExtraWorkReplies', { extraWorkId: EXTRA_ID, status: 'pricing' }, { jobId: JOB_ID }),
      },
    });
    const day = await screen.findByRole('region', { name: 'On the day' });
    const ask = within(day).getByRole('button', { name: 'Get the price' });
    expect(ask).toBeDisabled();
    await userEvent.type(
      within(day).getByRole('textbox', { name: 'Are the rails metal or wooden?' }),
      'Wooden',
    );
    await userEvent.click(ask);
    await waitFor(() =>
      expect(bodyOf(calls, '/extra-work/replies')).toEqual({ extraWorkId: EXTRA_ID, answers: ['Wooden'] }),
    );
  });

  it('shows the changes, the time and his pay, and sends it to the customer on one tap', async () => {
    const { calls } = renderApp({ at, answers: answersWith(extraWork({})) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    const changes = within(day).getByRole('list', { name: 'What changes' });
    expect(changes).toHaveTextContent('Add · Refix two curtain rails · 2h');
    expect(changes).toHaveTextContent('Take off · Put up three shelves');
    expect(within(day).getByText('Extra time').parentElement).toHaveTextContent('30 min');
    expect(within(day).getByText('Less pay').parentElement).toHaveTextContent('£16.00');
    expect(within(day).getByRole('list', { name: 'Parts' })).toHaveTextContent('8 × Wall plugs');
    await userEvent.click(within(day).getByRole('button', { name: 'Send to customer' }));
    await waitFor(() => expect(bodyOf(calls, '/extra-work/send')).toEqual({ extraWorkId: EXTRA_ID }));
  });

  it('takes one correction in his words', async () => {
    const { calls } = renderApp({ at, answers: answersWith(extraWork({})) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await userEvent.click(within(day).getByRole('button', { name: 'That’s not right' }));
    expect(bodyOf(calls, '/not-right')).toBeUndefined();
    const words = within(day).getByRole('textbox', { name: 'Anything to add in words (optional)' });
    expect(words).toHaveValue(FIND);
    await userEvent.clear(words);
    await userEvent.type(words, 'One curtain rail, on the landing');
    await userEvent.click(within(day).getByRole('button', { name: 'Get the price again' }));
    await waitFor(() =>
      expect(bodyOf(calls, '/not-right')).toEqual({
        extraWorkId: EXTRA_ID,
        description: 'One curtain rail, on the landing',
      }),
    );
  });

  it('passes a second "not right" straight on to Ben', async () => {
    const { calls } = renderApp({ at, answers: answersWith(extraWork({ canCorrect: false })) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(day).toHaveTextContent('If it is still not right, Ben prices it.');
    await userEvent.click(within(day).getByRole('button', { name: 'That’s not right' }));
    await waitFor(() => expect(bodyOf(calls, '/not-right')).toEqual({ extraWorkId: EXTRA_ID }));
  });

  // The goal: "a part the handyman says he will supply is charged for and his check screen shows
  // which parts the customer supplies".
  it('marks the parts the customer supplies', async () => {
    const priced = extraWork({})!.priced!;
    const parts = [
      { name: 'Thermostatic radiator valve head, M30 x 1.5', quantity: 1, customerSupplies: true as const },
      { name: 'PTFE tape, 12m roll', quantity: 1 },
    ];
    renderApp({ at, answers: answersWith(extraWork({ priced: { ...priced, parts } })) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    const [theirs, ours] = within(within(day).getByRole('list', { name: 'Parts' })).getAllByRole('listitem');
    expect(theirs).toHaveTextContent('1 × Thermostatic radiator valve head, M30 x 1.5 · customer supplies');
    expect(ours).not.toHaveTextContent('customer supplies');
  });

  // The goal: "the handyman is told it needs a Gas Safe registered engineer".
  it('tells him gas work needs a Gas Safe registered engineer, with the safety step for a smell', async () => {
    const safety = 'If you can smell gas, leave the house and ring 0800 111 999.';
    const held = extraWork({
      status: 'held',
      withBen: true,
      canCorrect: false,
      priced: undefined,
      gas: { safety },
    });
    renderApp({ at, answers: answersWith(held) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(day).toHaveTextContent('This needs a Gas Safe registered engineer');
    expect(within(day).getByRole('alert')).toHaveTextContent(safety);
    expect(day).toHaveTextContent('Handy does not price gas work. Ben has been told.');
    expect(day).toHaveTextContent('Leave the gas work alone.');
    expect(day).not.toHaveTextContent('Ben is checking it');
    expect(within(day).queryByRole('button', { name: 'Send to customer' })).toBeNull();
  });

  // The goal: "the handyman is told not to disturb it".
  it('tells him not to disturb asbestos', async () => {
    const held = extraWork({
      status: 'held',
      withBen: true,
      canCorrect: false,
      priced: undefined,
      asbestos: true,
    });
    renderApp({ at, answers: answersWith(held) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(day).toHaveTextContent('Do not disturb the asbestos');
    expect(day).toHaveTextContent('Handy does not price asbestos work. Ben has been told.');
    expect(day).not.toHaveTextContent('until she says yes');
    expect(day).not.toHaveTextContent('Gas Safe');
    expect(within(day).queryByRole('button', { name: 'Send to customer' })).toBeNull();
  });

  it.each([
    [{ status: 'pricing', withBen: false }, 'Handy is pricing it'],
    [{ status: 'pricing', withBen: true }, 'Ben is pricing it'],
    [{ status: 'held', withBen: true }, 'Ben is checking it'],
  ] as const)('says who has it while he waits (%o)', async (over, words) => {
    renderApp({ at, answers: answersWith(extraWork({ ...over, canCorrect: false, priced: undefined })) });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(day).toHaveTextContent(words);
    expect(day).toHaveTextContent('Carry on with the agreed work. Nothing changes until she says yes.');
    expect(within(day).queryByRole('button', { name: 'Send to customer' })).toBeNull();
    expect(within(day).queryByRole('button', { name: 'Get the price' })).toBeNull();
  });
});

describe('a receipt on the day', () => {
  const receipt = (body: Record<string, unknown>) =>
    answer('jobReceipt', { documentId: RECEIPT_DOC, ...body }, { jobId: JOB_ID });
  const receiptBody = (calls: { path: string; body?: unknown }[]) =>
    calls.find((call) => call.path.endsWith('/receipts'))?.body;

  it('sends the line it is for and says it goes in his pay when it is within the quote', async () => {
    const { calls } = renderApp({
      at,
      answers: {
        ...base(),
        ...answer('handymanQuote', handymanQuote(JOB_ID, { editable: false, status: 'approved' }), {
          jobId: JOB_ID,
        }),
        ...receipt({ outcome: 'repaid' }),
      },
    });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await userEvent.click(within(day).getByText('Add a receipt', { exact: true }));
    await userEvent.selectOptions(
      await within(day).findByRole('combobox', { name: 'Which part of the job is it for' }),
      'Replace the tap cartridge',
    );
    await addReceipt(day);
    expect(await within(day).findByRole('status')).toHaveTextContent(
      'Within the quote. It goes in your pay, no check needed.',
    );
    expect(receiptBody(calls)).toEqual({
      name: 'Wall plugs',
      quantity: 1,
      receiptUnitPence: 120,
      documentId: RECEIPT_DOC,
      lineKey: 'line_1',
    });
  });

  it('says the overspend and that the customer was asked', async () => {
    renderApp({
      at,
      answers: {
        ...base(),
        ...receipt({ outcome: 'overspend', overspendPence: 1250, askedCustomer: true }),
      },
    });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await addReceipt(day);
    const status = await within(day).findByRole('status');
    expect(status).toHaveTextContent(
      '£12.50 over what the quote allowed for materials. Ben will check the receipt.',
    );
    expect(status).toHaveTextContent('The customer has been asked to approve the extra before you carry on.');
    // No lines were available, so none was named.
    expect(within(day).queryByRole('combobox', { name: 'Which part of the job is it for' })).toBeNull();
  });

  it('tells him to call Ben when the customer was not asked, and keeps the old wording with no outcome', async () => {
    const answers = {
      ...base(),
      ...receipt({ outcome: 'overspend', overspendPence: 400, askedCustomer: false }),
    };
    const first = renderApp({ at, answers });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await addReceipt(day);
    expect(await within(day).findByRole('status')).toHaveTextContent('Call Ben before you carry on.');
    first.unmount();

    renderApp({ at, answers: { ...base(), ...receipt({}) } });
    const again = await screen.findByRole('region', { name: 'On the day' });
    await addReceipt(again);
    expect(await within(again).findByRole('status')).toHaveTextContent('Receipt sent. Ben will check it.');
  });
});

// Intent: HAO-1369 give-all-eligible-sick-day-bookings-the-handoff: a job booked to him inside its no-cost hour
// carries the way back on the job itself, with no Feed post to act on.
describe('handing a job back from the day', () => {
  const until = '2030-01-01T10:00:00.000Z';
  it('offers the way back while the sheet carries the hour, and sends it by the job', async () => {
    const { calls } = renderApp({
      at,
      answers: {
        ...base(),
        ...answer('jobSheet', { ...booked, handBackUntil: until }, { jobId: JOB_ID }),
        ...answer('feedJobDrop', { jobId: JOB_ID, handedBack: true }, { jobId: JOB_ID }),
      },
    });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(within(day).getByText(/and there is no penalty/)).toBeVisible();
    await userEvent.click(within(day).getByRole('button', { name: 'Hand the job back' }));
    expect(within(day).getByRole('alert')).toHaveTextContent(/It is free until/);
    await userEvent.click(within(day).getByRole('button', { name: 'Yes, hand it back' }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.path === `/v1/feed/jobs/${JOB_ID}/drop` && call.method === 'POST'),
      ).toBe(true),
    );
    expect(await within(day).findByText(/Handed back/)).toBeVisible();
  });

  it('offers nothing and names the real deadline when the sheet was open past it', async () => {
    const { calls } = renderApp({
      at,
      answers: {
        ...base(),
        ...answer('jobSheet', { ...booked, handBackUntil: '2020-01-01T10:00:00.000Z' }, { jobId: JOB_ID }),
        ...answer('feedJobDrop', { jobId: JOB_ID, handedBack: true }, { jobId: JOB_ID }),
      },
    });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await userEvent.click(within(day).getByRole('button', { name: 'Hand the job back' }));
    expect(within(day).getByRole('alert')).toHaveTextContent(/ended at .*Call Ben/);
    expect(within(day).queryByRole('button', { name: 'Yes, hand it back' })).toBeNull();
    expect(calls.some((call) => call.path.endsWith('/drop'))).toBe(false);
  });

  it('shows no way back once the sheet has no hour', async () => {
    renderApp({ at, answers: base() });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(within(day).queryByRole('button', { name: 'Hand the job back' })).toBeNull();
  });
});

// HAO-1290: the customer's early-start yes is asked at the door, and he waits for it.
describe('waiting for the customer’s early-start yes', () => {
  const onTheWay = sheet({
    job: job(1, { stage: 'in_progress', title: 'Re-grout the bathroom tiles' }),
    progress: { step: 'on_my_way', day: '2026-12-30' },
  });

  it('tells him to wait for her yes after I’m here, and keeps saying it on a fresh read', async () => {
    renderApp({
      at,
      answers: {
        ...base(),
        ...answer(
          'jobSheet',
          { ...onTheWay, waitingForYes: { customerFirstName: 'Sam' } },
          { jobId: JOB_ID },
        ),
      },
    });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(within(day).getByRole('status')).toHaveTextContent(earlyStartWaitWords('Sam'));
    expect(within(day).getByRole('button', { name: "I'm here" })).toBeEnabled();
  });

  it('says nothing of it while she has not been asked', async () => {
    renderApp({ at, answers: { ...base(), ...answer('jobSheet', onTheWay, { jobId: JOB_ID }) } });
    const day = await screen.findByRole('region', { name: 'On the day' });
    expect(within(day).queryByText(/yes before you start/)).toBeNull();
  });
});
