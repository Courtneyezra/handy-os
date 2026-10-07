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

  it('adds from the price list, files a receipt photo with no price, and goes back to his work', async () => {
    const quote = handymanQuote(JOB);
    const { path, calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }),
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('jobReceipt', { documentId: '00000000-0000-4000-8000-000000000099' }, { jobId: JOB }),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 7950, sent: true },
          { jobId: JOB },
        ),
      },
    });
    expect(await screen.findByText('Tap cartridge')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fewer Tap cartridge' })).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /paid|pounds/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add PTFE tape' }));
    expect(screen.getByRole('button', { name: 'Fewer PTFE tape' })).toBeInTheDocument();
    const file = new File([Uint8Array.from([1, 2, 3, 4])], 'receipt.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText('Receipt photo'), file);
    expect(await screen.findByText(/Receipt photo added/)).toBeInTheDocument();
    const receipt = calls.find((call) => call.path.endsWith('/receipts'));
    expect(receipt?.body).toMatchObject({
      contentType: 'image/jpeg',
      byteLength: 4,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(receipt?.body).not.toHaveProperty('receiptUnitPence');
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST' && call.path.endsWith('/quote'));
    expect(posted?.body).toEqual({
      versionId: quote.versionId,
      lines: [
        {
          lineKey: 'line_1',
          materials: [
            { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
            { skuCode: 'MAT-PTFE', quantity: 1 },
          ],
        },
      ],
    });
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(path()).toBe('/work');
  });
});
