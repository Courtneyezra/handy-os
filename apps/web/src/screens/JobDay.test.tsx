// @vitest-environment jsdom
/**
 * The day's two money-touching forms. Extra work can carry materials from the price list, each with
 * its trade cost and never a customer price. A receipt says which line of the job it is for, and the
 * screen says what became of it in his words.
 */
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { handymanQuote, job, meAs, sheet } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const JOB_ID = sheet().job.jobId;
const RECEIPT_DOC = '00000000-0000-4000-8000-000000000891';
const at = `/jobs/${JOB_ID}`;
const booked = sheet({ job: job(1, { stage: 'scheduled', title: 'Re-grout the bathroom tiles' }) });
const SEARCH = {
  items: [
    { ref: 'sku:MAT-PTFE', name: 'PTFE tape', unit: 'roll', unitCostPence: 120 },
    { ref: 'sku:MAT-TAP-CART-35', name: 'Tap cartridge', unit: 'each', unitCostPence: 850 },
  ],
};
const EXTRA = {
  extraWorkId: '00000000-0000-4000-8000-000000000880',
  status: 'proposed' as const,
  lineKey: 'line_extra',
};

const base = (): Record<string, unknown> => ({
  ...answer('me', meAs('contractor')),
  ...answer('jobSheet', booked, { jobId: JOB_ID }),
  ...answer('jobExtraWork', EXTRA, { jobId: JOB_ID }),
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
  ...answer('feedMaterialSearch', SEARCH),
  // The search carries its words; the answer is the same for any.
  '/v1/handyman/materials?q=tap': SEARCH,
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

describe('extra work on the day', () => {
  it('sends the materials he chose, with their trade cost shown and no customer price', async () => {
    const { calls } = renderApp({ at, answers: base() });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await userEvent.click(within(day).getByText('Found more work', { exact: true }));
    await userEvent.type(within(day).getByRole('textbox', { name: 'What else is needed' }), 'Swap the tap');
    await userEvent.type(within(day).getByRole('searchbox', { name: 'Add a material' }), 'tap');
    const found = (await within(day).findByRole('button', { name: 'Add Tap cartridge' })).closest('li');
    expect(found).toHaveTextContent('£8.50 each');
    await userEvent.click(await within(day).findByRole('button', { name: 'Add Tap cartridge' }));
    await userEvent.click(within(day).getByRole('button', { name: 'More Tap cartridge' }));
    const chosen = within(day).getByRole('region', { name: 'Materials for the extra work' });
    expect(chosen).toHaveTextContent('£8.50 each · £17.00');
    // Quantity never goes below one.
    await userEvent.click(within(day).getByRole('button', { name: 'Fewer Tap cartridge' }));
    expect(within(day).getByRole('button', { name: 'Fewer Tap cartridge' })).toBeDisabled();
    await userEvent.click(within(day).getByRole('button', { name: 'More Tap cartridge' }));
    await userEvent.click(within(day).getByRole('button', { name: 'Send the extra work' }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/extra-work'))).toBe(true));
    expect(calls.find((call) => call.path.endsWith('/extra-work'))?.body).toEqual({
      title: 'Swap the tap',
      category: 'general_fixing',
      minutes: 30,
      materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 2 }],
    });
  });

  it('omits materials when he added none, and lets him remove one', async () => {
    const { calls } = renderApp({ at, answers: base() });
    const day = await screen.findByRole('region', { name: 'On the day' });
    await userEvent.click(within(day).getByText('Found more work', { exact: true }));
    await userEvent.type(within(day).getByRole('textbox', { name: 'What else is needed' }), 'Swap the tap');
    await userEvent.type(within(day).getByRole('searchbox', { name: 'Add a material' }), 'tap');
    await userEvent.click(await within(day).findByRole('button', { name: 'Add Tap cartridge' }));
    await userEvent.click(within(day).getByRole('button', { name: 'Remove Tap cartridge' }));
    expect(within(day).getByText('No materials added.')).toBeInTheDocument();
    await userEvent.click(within(day).getByRole('button', { name: 'Send the extra work' }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/extra-work'))).toBe(true));
    expect(calls.find((call) => call.path.endsWith('/extra-work'))?.body).toEqual({
      title: 'Swap the tap',
      category: 'general_fixing',
      minutes: 30,
    });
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
