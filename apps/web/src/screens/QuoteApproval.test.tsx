// @vitest-environment jsdom
/** The handyman checks a quote: the steps, the materials, his pay, and nothing the customer pays. */
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { handymanQuote, meAs, sheet } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const JOB = '00000000-0000-4000-8000-000000000002';
const RECEIPT_DOC = '00000000-0000-4000-8000-000000000777';
const ME = answer('me', meAs('contractor', 'Test Handyman'));

const review = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Quote review page' }));
};
const linePage = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Line 1: Replace the tap cartridge' }));
};
const materials = async () => {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Edit materials for Replace the tap cartridge' }),
  );
};

describe('checking a quote', () => {
  it('shows the stored intake assumptions and exclusions before the handyman sends', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        ...answer(
          'jobSheet',
          sheet({
            scope: {
              summary: 'Replace the tap cartridge.',
              version: 1,
              lines: [
                {
                  description: 'Replace the tap cartridge',
                  minutes: 45,
                  aiMinutes: 45,
                  assumptions: ['Isolation valve works'],
                  notIncluded: ['Replace the pipework'],
                },
              ],
            },
          }),
          { jobId: JOB },
        ),
      },
    });

    expect(await screen.findByRole('heading', { name: 'Check before sending' })).toBeVisible();
    expect(screen.getByText('Assumptions to check').parentElement).toHaveTextContent('Isolation valve works');
    expect(screen.getByText('Not included').parentElement).toHaveTextContent('Replace the pipework');
    await review();
    expect(screen.getByRole('button', { name: 'Send quote' })).toBeVisible();
  });

  it('does not claim there are intake checks when none were returned', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        ...answer('jobSheet', sheet(), { jobId: JOB }),
      },
    });

    await screen.findByRole('button', { name: 'Quote review page' });
    await review();
    expect(screen.queryByRole('heading', { name: 'Check before sending' })).not.toBeInTheDocument();
  });

  it('returns the visible track to the first line when sending refreshes the version', async () => {
    const quote = handymanQuote(JOB);
    const answers = {
      ...ME,
      ...answer('handymanQuote', quote, { jobId: JOB }),
      ...answer('handymanQuotePreview', { payPence: 5000, needsBen: false }, { jobId: JOB }),
      ...answer('handymanQuoteDecision', { status: 'approved', payPence: 5000, sent: true }, { jobId: JOB }),
    };
    renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    await review();
    const track = screen.getByRole('button', { name: 'Send quote' }).closest('.hs-quote-track')!;
    Object.defineProperty(track, 'clientWidth', { value: 320 });
    track.scrollLeft = 320;
    Object.assign(
      answers,
      answer(
        'handymanQuote',
        { ...quote, versionId: '00000000-0000-4000-8000-000000000999' },
        { jobId: JOB },
      ),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Send quote' }));
    await waitFor(() => expect(track.scrollLeft).toBe(0));
    expect(screen.getByRole('button', { name: 'Line 1: Replace the tap cartridge' })).toHaveAttribute(
      'aria-current',
      'step',
    );
  });

  it('removes a line through the existing decision route, and can undo before sending', async () => {
    const quote = handymanQuote(JOB);
    const other = { ...quote.lines[0]!, lineKey: 'line_2', description: 'Patch a wall' };
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, lines: [...quote.lines, other] }, { jobId: JOB }),
        ...answer('handymanQuotePreview', { payPence: 5000, needsBen: false }, { jobId: JOB }),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 5000, sent: true },
          { jobId: JOB },
        ),
      },
    });
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Not needed: remove Replace the tap cartridge from the quote',
      }),
    );
    expect(screen.getByRole('group', { name: 'Patch a wall: 45m' })).toBeInTheDocument();
    await review();
    await userEvent.click(screen.getByRole('button', { name: 'Undo removal of Replace the tap cartridge' }));
    expect(screen.queryByText('Removed: Replace the tap cartridge')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Line 1: Replace the tap cartridge' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Not needed: remove Replace the tap cartridge from the quote' }),
    );
    await review();
    await userEvent.click(screen.getByRole('button', { name: 'Send quote' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    expect(
      calls.find((call) => call.method === 'POST' && call.path === `/v1/jobs/${JOB}/quote`)?.body,
    ).toEqual({ versionId: quote.versionId, lines: [{ lineKey: 'line_1', remove: true }] });
  });
  it('restores edited drafts in original order after undoing multiple removals', async () => {
    const quote = handymanQuote(JOB);
    const other = { ...quote.lines[0]!, lineKey: 'line_2', description: 'Patch a wall' };
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, lines: [...quote.lines, other] }, { jobId: JOB }),
        ...answer('handymanQuotePreview', { payPence: 5000, needsBen: false }, { jobId: JOB }),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 5000, sent: true },
          { jobId: JOB },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    await materials();
    await userEvent.click(screen.getByRole('button', { name: 'More Tap cartridge' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Not needed: remove Replace the tap cartridge from the quote' }),
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Not needed: remove Patch a wall from the quote' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Undo removal of Replace the tap cartridge' }));
    await userEvent.click(screen.getByRole('button', { name: 'Undo removal of Patch a wall' }));
    expect(
      within(screen.getByLabelText('Your quote'))
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Replace the tap cartridgeTap cartridge × 21h', 'Patch a wallTap cartridge × 145 min']);
    await linePage();
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 1h' })).toBeInTheDocument();
    await review();
    await userEvent.click(screen.getByRole('button', { name: 'Send quote' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    expect(
      calls.find((call) => call.method === 'POST' && call.path === `/v1/jobs/${JOB}/quote`)?.body,
    ).toEqual({
      versionId: quote.versionId,
      lines: [{ lineKey: 'line_1', minutes: 60, materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 2 }] }],
    });
  });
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
    expect(await screen.findByText('Check the quote')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Your pay/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Replace the tap cartridge' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 45m' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/deposit|VAT|total/i);
    // He steps and picks; he never types a price.
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await review();
    await userEvent.click(screen.getByRole('button', { name: 'Send quote' }));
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
    await review();
    expect(screen.getByRole('button', { name: 'Send quote' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ask Ben' }));
    expect(
      await screen.findByText('Sent to Ben to check. The customer does not have it yet.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Ben will check this time.')).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST' && call.path === `/v1/jobs/${JOB}/quote`);
    expect(posted?.body).toEqual({
      versionId: quote.versionId,
      lines: [{ lineKey: 'line_1', minutes: 75 }],
    });
  });

  it('adds from the price list and a receipt with what he paid, and goes back to his work', async () => {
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
        ...answer(
          'jobFileUpload',
          {
            documentId: RECEIPT_DOC,
            uploadUrl: 'https://files.example.invalid/upload',
            headers: { 'content-type': 'image/jpeg' },
          },
          { jobId: JOB },
        ),
        ...answer(
          'jobFileStored',
          { documentId: RECEIPT_DOC, durability: 'stored', url: 'https://files.example.invalid/receipt.jpg' },
          { jobId: JOB, documentId: RECEIPT_DOC },
        ),
      },
    });
    await materials();
    expect(screen.getByText('Tap cartridge')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fewer Tap cartridge' })).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    // The price list stays shut until he searches or browses.
    expect(screen.queryByRole('button', { name: 'Add PTFE tape' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Browse the list' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add PTFE tape' }));
    expect(screen.getByRole('button', { name: 'Fewer PTFE tape' })).toBeInTheDocument();
    await userEvent.click(screen.getByText('Not on the list? Add with a receipt'));
    await userEvent.type(screen.getByRole('textbox', { name: 'Material name' }), 'Shop tape');
    await userEvent.clear(screen.getByRole('textbox', { name: 'Quantity' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Quantity' }), '2');
    await userEvent.type(screen.getByRole('textbox', { name: 'What you paid for each, in pounds' }), '4.50');
    const file = new File([Uint8Array.from([1, 2, 3, 4])], 'receipt.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText('Receipt photo'), file);
    await userEvent.click(screen.getByRole('button', { name: 'Add the receipt' }));
    expect(await screen.findByText('Shop tape × 2 · £4.50 each · £9.00 receipt photo')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(
      screen.getByRole('button', { name: 'Edit materials for Replace the tap cartridge' }),
    ).toHaveTextContent('£4.50 each · £9.00');
    await review();
    expect(screen.getByLabelText('Your quote')).toHaveTextContent('£4.50 each · £9.00');
    await userEvent.click(screen.getByRole('button', { name: 'Send quote' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    await linePage();
    expect(screen.getByRole('region', { name: /Line 1 of 1/ })).toHaveTextContent('£4.50 each · £9.00');
    const posted = calls.find((call) => call.method === 'POST' && call.path.endsWith('/quote'));
    expect(posted?.body).toEqual({
      versionId: quote.versionId,
      lines: [
        {
          lineKey: 'line_1',
          materials: [
            { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
            { skuCode: 'MAT-PTFE', quantity: 1 },
            {
              name: 'Shop tape',
              quantity: 2,
              receiptUnitPence: 450,
              receiptDocumentId: RECEIPT_DOC,
            },
          ],
        },
      ],
    });
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(path()).toBe('/work');
  });

  it('finds a material by searching, and shows the whole list only when asked', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }) },
    });
    await materials();
    await userEvent.type(screen.getByRole('textbox', { name: 'Search the price list' }), 'ptfe');
    expect(screen.getByRole('button', { name: 'Add PTFE tape' })).toBeInTheDocument();
    await userEvent.clear(screen.getByRole('textbox', { name: 'Search the price list' }));
    expect(screen.queryByRole('button', { name: 'Add PTFE tape' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Search the price list' }), 'zzz');
    expect(screen.getByText(/Nothing on the list matches/)).toBeInTheDocument();
  });

  it('updates his pay as he changes the quote, and restores the original pay when reverted', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('handymanQuotePreview', { payPence: 9000, needsBen: false }, { jobId: JOB }),
      },
    });
    await screen.findByRole('button', { name: 'More time' });
    await userEvent.click(screen.getByRole('button', { name: 'More time' }));
    await review();
    expect(await screen.findByRole('heading', { level: 1, name: 'Your pay £90.00' })).toBeInTheDocument();
    const previews = calls.filter((call) => call.path === `/v1/jobs/${JOB}/quote/preview`);
    expect(previews).toHaveLength(1);
    expect(previews[0]?.method).toBe('POST');
    expect(previews[0]?.body).toEqual({
      versionId: quote.versionId,
      lines: [{ lineKey: 'line_1', minutes: 60 }],
    });
    // Nothing was decided by looking.
    expect(calls.some((call) => call.path === `/v1/jobs/${JOB}/quote` && call.method === 'POST')).toBe(false);
    // Stepping back to what he was sent is no change, so it is his pay as sent again.
    await linePage();
    await userEvent.click(screen.getByRole('button', { name: 'Less time' }));
    await review();
    expect(await screen.findByRole('heading', { level: 1, name: 'Your pay £75.00' })).toBeInTheDocument();
  });

  it('shows current pay as unavailable and not final when an edited preview fails', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        [`POST /v1/jobs/${JOB}/quote/preview`]: refusal(500, 'internal'),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    await review();
    expect(await screen.findByText('Current pay is unavailable. Pay is not final.')).toBeInTheDocument();
    expect(screen.queryByText('Updating')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Your pay Unavailable' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your pay £75.00' })).not.toBeInTheDocument();
    await linePage();
    await userEvent.click(screen.getByRole('button', { name: 'Less time' }));
    await review();
    expect(screen.getByRole('heading', { level: 1, name: 'Your pay £75.00' })).toBeInTheDocument();
  });

  it('flags a line outside what he can approve in words, and says it goes to Ben first', async () => {
    const quote = handymanQuote(JOB);
    const line = quote.lines[0]!;
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, lines: [{ ...line, minutes: 90 }] }, { jobId: JOB }),
      },
    });
    expect(await screen.findByText('Goes to Ben.')).toBeInTheDocument();
    await review();
    expect(screen.getByText(/It goes to Ben first/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send quote' })).toBeInTheDocument();
  });

  it('keeps the receipt fields reachable once the disclosure is open', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }) },
    });
    await materials();
    const summary = screen.getByText('Not on the list? Add with a receipt');
    const disclosure = summary.closest('details')!;
    expect(disclosure).not.toHaveAttribute('open');
    await userEvent.click(summary);
    expect(disclosure).toHaveAttribute('open');
    expect(screen.getByLabelText('What you paid for each, in pounds')).toBeInTheDocument();
  });
});
