// @vitest-environment jsdom
/** The handyman checks a quote: the steps, the materials, his pay, and nothing the customer pays. */
import { webcrypto } from 'node:crypto';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { handymanQuote, meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const JOB = '00000000-0000-4000-8000-000000000002';
const ME = answer('me', meAs('contractor', 'Test Handyman'));

describe('checking a quote', () => {
  beforeAll(() => {
    if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
  });

  it('approves it unchanged, showing his pay and not the customer’s price', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 7500, sent: true },
          { jobId: JOB },
        ),
      },
    });
    expect(await screen.findByRole('heading', { name: 'Check the quote' })).toBeInTheDocument();
    expect(screen.getByText('Your pay £75.00')).toBeInTheDocument();
    expect(screen.getByText('Replace the tap cartridge')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 45m' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/deposit|VAT|total/i);
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST');
    expect(posted?.path).toBe(`/v1/jobs/${JOB}/quote`);
    expect(posted?.body).toEqual({ versionId: quote.versionId });
  });

  it('steps the time, and past one step it goes to Ben', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('handymanQuoteDecision', { status: 'held', payPence: 8000, sent: false }, { jobId: JOB }),
      },
    });
    const stepper = await screen.findByRole('group', { name: 'Replace the tap cartridge: 45m' });
    await userEvent.click(within(stepper).getByRole('button', { name: 'More time' }));
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 1h' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More time' })).toBeDisabled();
    expect(screen.queryByText('Ben will check this time.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ask Ben for more time' }));
    expect(
      await screen.findByText('Sent to Ben to check. The customer does not have it yet.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Ben will check this time.')).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST');
    expect(posted?.body).toEqual({
      versionId: quote.versionId,
      lines: [{ lineKey: 'line_1', minutes: 75 }],
    });
  });

  it('adds a price-list material and a receipt, and goes back to his work', async () => {
    const quote = handymanQuote(JOB);
    const { path, calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }),
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 7950, sent: true },
          { jobId: JOB },
        ),
      },
    });
    expect(await screen.findByText('Tap cartridge × 1')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Price list' }), 'MAT-PTFE');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('PTFE tape × 1')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Receipt name' }), 'Shop tape');
    await userEvent.clear(screen.getByRole('textbox', { name: 'Quantity' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Quantity' }), '2');
    await userEvent.type(screen.getByRole('textbox', { name: 'What you paid, in pounds' }), '4.50');
    const file = new File([Uint8Array.from([1, 2, 3, 4])], 'receipt.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText('Receipt photo'), file);
    await userEvent.click(screen.getByRole('button', { name: 'Add the receipt' }));
    expect(await screen.findByText(/Shop tape × 2/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST');
    const body = posted?.body as { lines: Array<{ materials: Array<Record<string, unknown>> }> } | undefined;
    const materials = body?.lines[0]?.materials ?? [];
    expect(materials).toEqual(
      expect.arrayContaining([
        { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
        { skuCode: 'MAT-PTFE', quantity: 1 },
      ]),
    );
    const receipt = materials.find((material) => material.name === 'Shop tape');
    expect(receipt).toMatchObject({
      quantity: 2,
      receiptUnitPence: 450,
      photo: { contentType: 'image/jpeg', byteLength: 4 },
    });
    expect(receipt?.photo).toMatchObject({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(path()).toBe('/work');
  });
});
