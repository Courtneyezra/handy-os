// @vitest-environment jsdom
/**
 * The handyman checks a quote on one screen: he sets each line's time on the tape before he sees the
 * usual range, says what is different when he is far from it, and sends with a second deliberate tap.
 * His pay is the only money on the screen.
 */
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { handymanQuote, meAs } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';
import { farFromUsual } from './QuoteApproval';
import { TAPE_STEPS, timeWords } from './QuoteTape';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const JOB = '00000000-0000-4000-8000-000000000002';
const RECEIPT_DOC = '00000000-0000-4000-8000-000000000777';
const ME = answer('me', meAs('contractor', 'Test Handyman'));
const TAP = 'Replace the tap cartridge';
const PREVIEW = (payPence = 5000, needsBen = false) =>
  answer('handymanQuotePreview', { payPence, needsBen, welcomeGift: false }, { jobId: JOB });
const APPROVED = answer(
  'handymanQuoteDecision',
  { status: 'approved', payPence: 7500, sent: true },
  { jobId: JOB },
);

/** He drags the tape from where it stands, a quarter hour a press, and lets go. */
const setTime = async (name: string, quarters: number) => {
  const slider = await screen.findByRole('slider', { name: `Time for ${name}` });
  slider.focus();
  await userEvent.keyboard(`${'{ArrowRight}'.repeat(quarters)}{Enter}`);
};
const row = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}: `) });
const openSend = async () => {
  const send = await screen.findByRole('button', { name: 'Send quote' });
  await waitFor(() => expect(send).toBeEnabled());
  await userEvent.click(send);
  return screen.getByRole('dialog', { name: 'Before it goes' });
};
const decision = (calls: { method: string; path: string; body?: unknown }[]) =>
  calls.find((call) => call.method === 'POST' && call.path === `/v1/jobs/${JOB}/quote`)?.body;
const twoLines = () => {
  const quote = handymanQuote(JOB);
  return {
    ...quote,
    lines: [...quote.lines, { ...quote.lines[0]!, lineKey: 'line_2', description: 'Patch a wall' }],
  };
};

describe('the tape and its words', () => {
  it('steps in quarter hours to four hours, then half days, and says each time in his words', () => {
    expect(TAPE_STEPS.slice(0, 3)).toEqual([0, 15, 30]);
    expect(TAPE_STEPS[16]).toBe(240);
    expect(TAPE_STEPS[17]).toBe(480);
    expect(TAPE_STEPS.at(-1)).toBe(6000);
    expect([45, 90, 60, 240, 480, 720, 960].map(timeWords)).toEqual([
      '45 min',
      '1h 30m',
      '1h',
      'Half day',
      '1 day',
      '1½ days',
      '2 days',
    ]);
  });

  it('asks what is different only outside the range and an hour or half the usual time away', () => {
    const line = { aiMinutes: 45, allowedLowMinutes: 30, allowedHighMinutes: 60 };
    expect(farFromUsual({ ...line, minutes: 60 })).toBe(false);
    // Outside the range but only 45 minutes away: under the hour.
    expect(farFromUsual({ ...line, minutes: 90 })).toBe(false);
    expect(farFromUsual({ ...line, minutes: 105 })).toBe(true);
    const long = { aiMinutes: 480, allowedLowMinutes: 420, allowedHighMinutes: 540 };
    // Half the usual time is four hours, so 600 is not far enough and 720 is.
    expect(farFromUsual({ ...long, minutes: 600 })).toBe(false);
    expect(farFromUsual({ ...long, minutes: 720 })).toBe(true);
  });
});

describe('checking a quote', () => {
  beforeEach(() => localStorage.clear());

  it('starts blind: no time, no range, no send, no customer price and no word of AI', async () => {
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', twoLines(), { jobId: JOB }) },
    });
    const slider = await screen.findByRole('slider', { name: `Time for ${TAP}` });
    expect(slider).toHaveAttribute('aria-valuetext', 'Not set');
    expect(row(TAP)).toHaveAccessibleName(`${TAP}: not set yet`);
    expect(row('Patch a wall')).toHaveTextContent('–');
    expect(document.querySelector('.hq-rail, .hq-tape-band')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
    expect(screen.queryByText(/You earn/)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/\bAI\b|deposit|VAT|total|£/);
    // No control for photos on this screen: he asks by message or call.
    expect(screen.queryByRole('button', { name: /Ask for photos/ })).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('reveals the usual range on the tape and the row only once he lets go, then moves to the next line', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', twoLines(), { jobId: JOB }), ...PREVIEW() },
    });
    const slider = await screen.findByRole('slider', { name: `Time for ${TAP}` });
    slider.focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    // Moving, not let go: his time shows, nothing else does.
    expect(slider).toHaveAttribute('aria-valuetext', '30 min');
    expect(document.querySelector('.hq-tape-band, .hq-rail')).toBeNull();
    await userEvent.keyboard('{ArrowRight}{Enter}');
    expect(row(TAP)).toHaveAccessibleName(`${TAP}: 45 min`);
    expect(document.querySelector('.hq-tape-band')).not.toBeNull();
    expect(within(row(TAP)).getByText('45 min')).toBeInTheDocument();
    expect(row(TAP).querySelector('.hq-rail')).not.toBeNull();
    // The next line he has not set comes up by itself, blind.
    const next = await screen.findByRole('slider', { name: 'Time for Patch a wall' });
    expect(next).toHaveAttribute('aria-valuetext', 'Not set');
    expect(document.querySelector('.hq-tape-band')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
    await setTime('Patch a wall', 4);
    expect(await screen.findByRole('button', { name: 'Send quote' })).toBeInTheDocument();
    // Tapping a row selects it for the tape: its time is his and its range shows.
    await userEvent.click(row(TAP));
    expect(screen.getByRole('slider', { name: `Time for ${TAP}` })).toHaveAttribute(
      'aria-valuetext',
      '45 min',
    );
  });

  it('approves it unchanged with two deliberate taps, showing his pay and not the customer’s price', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }), ...APPROVED },
    });
    await setTime(TAP, 3);
    const panel = await screen.findByRole('region', { name: 'Ready to send' });
    expect(panel).toHaveTextContent('You earn£75.00');
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    const sheet = await openSend();
    // Opening the sheet sends nothing.
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    expect(within(sheet).getByRole('region', { name: 'Not included' })).toHaveTextContent('A new tap');
    expect(document.body).not.toHaveTextContent(/deposit|VAT|total/i);
    expect(sheet.textContent?.match(/£/g) ?? []).toHaveLength(0);
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to the customer' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    expect(decision(calls)).toEqual({ versionId: quote.versionId });
  });

  // The captain's choice on review of the either-or lines: "Let the handyman time and approve the
  // option like any line, repriced and floor-checked with it".
  it('has him time the either-or option under its line before he sends, and sends its time', async () => {
    const quote = handymanQuote(JOB);
    const option = {
      ...quote.lines[0]!,
      lineKey: 'line_9',
      description: 'Replace the whole tap',
      insteadOfLineKey: quote.lines[0]!.lineKey,
    };
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, alternatives: [option] }, { jobId: JOB }),
        ...PREVIEW(),
        ...APPROVED,
      },
    });
    await setTime(TAP, 3);
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
    await setTime('Or: Replace the whole tap', 6);
    const dialog = await openSend();
    await userEvent.click(within(dialog).getByRole('button', { name: /^Send to/ }));
    await waitFor(() =>
      expect(decision(calls)).toEqual({
        versionId: quote.versionId,
        lines: [{ lineKey: 'line_9', minutes: 90 }],
      }),
    );
  });

  // The same choice: an option read in a sheet or a line picker is still told apart from the line
  // it would replace.
  it('names the either-or option as one in its sheets and the line pickers', async () => {
    const quote = handymanQuote(JOB);
    const option = {
      ...quote.lines[0]!,
      lineKey: 'line_9',
      description: 'Replace the whole tap',
      insteadOfLineKey: quote.lines[0]!.lineKey,
    };
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, alternatives: [option] }, { jobId: JOB }),
        ...PREVIEW(),
      },
    });
    await setTime(TAP, 3);
    // Two hours is far from the usual time, so he is asked about the option.
    await setTime('Or: Replace the whole tap', 8);
    const ask = await screen.findByRole('dialog', { name: "What's different?" });
    expect(within(ask).getByText('Or: Replace the whole tap')).toBeInTheDocument();
    await userEvent.click(within(ask).getByRole('button', { name: /^Nothing, use the usual time/ }));
    await userEvent.click(
      screen.getByRole('button', { name: /^Details and materials for Or: Replace the whole tap/ }),
    );
    const details = screen.getByRole('dialog', { name: 'Or: Replace the whole tap' });
    await userEvent.click(within(details).getByRole('button', { name: 'Done' }));
    for (const [action, title] of [
      ['Send back with a note', "What's wrong?"],
      ['Need to see it first?', 'Need to see it first?'],
    ] as const) {
      await userEvent.click(screen.getByRole('button', { name: 'More' }));
      await userEvent.click(screen.getByRole('button', { name: action }));
      const sheet = screen.getByRole('dialog', { name: title });
      expect(
        within(within(sheet).getByLabelText('Which line'))
          .getAllByRole('option')
          .map((item) => item.textContent),
      ).toEqual([TAP, 'Or: Replace the whole tap', expect.stringMatching(/^The whole/)]);
      await userEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    }
  });

  it('sends only the lines whose time or materials changed, with his pay from the engine', async () => {
    const quote = twoLines();
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }), ...PREVIEW(9000), ...APPROVED },
    });
    await setTime(TAP, 4);
    await setTime('Patch a wall', 3);
    // The basket opens the line's sheet, materials first.
    await userEvent.click(
      screen.getByRole('button', { name: `Details and materials for ${TAP}: 1 materials` }),
    );
    const lineSheet = screen.getByRole('dialog', { name: TAP });
    await userEvent.click(within(lineSheet).getByRole('button', { name: 'More Tap cartridge' }));
    await userEvent.click(within(lineSheet).getByRole('button', { name: 'Done' }));
    const ready = await screen.findByRole('region', { name: 'Ready to send' });
    await waitFor(() => expect(ready).toHaveTextContent('£90.00'));
    const preview = calls.filter((call) => call.path === `/v1/jobs/${JOB}/quote/preview`).at(-1);
    expect(preview?.body).toEqual({
      versionId: quote.versionId,
      lines: [{ lineKey: 'line_1', minutes: 60, materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 2 }] }],
    });
    // Nothing was decided by looking.
    expect(decision(calls)).toBeUndefined();
    const sheet = await openSend();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to the customer' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    expect(decision(calls)).toEqual(preview?.body);
  });

  it('shows an allowance read-only and never sends it back in an edit of the same line', async () => {
    const base = handymanQuote(JOB);
    const quote = {
      ...base,
      lines: [
        {
          ...base.lines[0]!,
          materials: [
            ...base.lines[0]!.materials,
            {
              skuCode: null,
              name: 'Sealant and fixings',
              quantity: 1,
              receipt: false,
              estimate: true as const,
            },
            {
              skuCode: 'MAT-PTFE',
              name: 'PTFE tape',
              quantity: 1,
              receipt: false,
              customerSupplies: true as const,
            },
          ],
        },
      ],
    };
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }), ...PREVIEW(9000), ...APPROVED },
    });
    await setTime(TAP, 4);
    await userEvent.click(screen.getByRole('button', { name: /^Details and materials for / }));
    const lineSheet = screen.getByRole('dialog', { name: TAP });
    const allowance = within(lineSheet).getByText(/Sealant and fixings/);
    expect(allowance).toHaveTextContent('Allowance (estimate)');
    expect(within(allowance).queryByRole('button')).not.toBeInTheDocument();
    expect(within(lineSheet).queryByRole('button', { name: /Sealant and fixings/ })).not.toBeInTheDocument();
    const supplied = within(lineSheet)
      .getAllByRole('listitem')
      .find((item) => item.textContent?.includes('PTFE tape'));
    expect(supplied).toHaveTextContent('Customer supplies');
    await userEvent.click(within(lineSheet).getByRole('button', { name: 'More Tap cartridge' }));
    await userEvent.click(within(lineSheet).getByRole('button', { name: 'Done' }));
    const ready = await screen.findByRole('region', { name: 'Ready to send' });
    await waitFor(() => expect(ready).toHaveTextContent('£90.00'));
    const preview = calls.filter((call) => call.path === `/v1/jobs/${JOB}/quote/preview`).at(-1);
    expect(preview?.body).toEqual({
      versionId: quote.versionId,
      lines: [
        {
          lineKey: 'line_1',
          minutes: 60,
          materials: [
            { skuCode: 'MAT-TAP-CART-35', quantity: 2 },
            { skuCode: 'MAT-PTFE', quantity: 1 },
          ],
        },
      ],
    });
  });

  it('does not send a line as changed when only its allowance is on it', async () => {
    const base = handymanQuote(JOB);
    const quote = {
      ...base,
      lines: [
        {
          ...base.lines[0]!,
          materials: [
            {
              skuCode: null,
              name: 'Sealant and fixings',
              quantity: 1,
              receipt: false,
              estimate: true as const,
            },
          ],
        },
      ],
    };
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }), ...PREVIEW(), ...APPROVED },
    });
    await setTime(TAP, 3);
    const send = await openSend();
    await userEvent.click(within(send).getByRole('button', { name: 'Send to the customer' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    expect(decision(calls)).toEqual({ versionId: quote.versionId });
  });

  it('asks what is different only when he is far from the usual time, and records his answer', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }), ...PREVIEW(), ...APPROVED },
    });
    // An hour and a half: outside the range, but under an hour from the usual time. Nothing is asked.
    await setTime(TAP, 6);
    expect(await screen.findByRole('button', { name: 'Send quote' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: "What's different?" })).not.toBeInTheDocument();
    // Two hours is far: he is asked, and Send waits for his answer.
    await setTime(TAP, 2);
    const ask = await screen.findByRole('dialog', { name: "What's different?" });
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
    const icons = within(ask)
      .getAllByRole('button')
      .filter((button) => button.closest('.hq-differences'));
    expect(icons.map((button) => button.textContent)).toEqual([
      'Access',
      'Surface',
      'More work',
      'Materials',
      'Other',
      'Usual',
    ]);
    await userEvent.click(within(ask).getByRole('button', { name: 'Access is awkward' }));
    const sheet = await openSend();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to the customer' }));
    await screen.findByText('Approved. The customer has the link.');
    expect(decision(calls)).toEqual({
      versionId: quote.versionId,
      lines: [{ lineKey: 'line_1', minutes: 120 }],
      timeReasons: [{ lineKey: 'line_1', reason: 'access' }],
    });
    // His pay does not depend on why: the preview is asked without it.
    const previews = calls.filter((call) => call.path.endsWith('/quote/preview'));
    expect(previews.every((call) => !JSON.stringify(call.body).includes('timeReasons'))).toBe(true);
  });

  it('puts the line back to the usual time when he says nothing is different', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }), ...APPROVED },
    });
    await setTime(TAP, 16);
    const ask = await screen.findByRole('dialog', { name: "What's different?" });
    await userEvent.click(within(ask).getByRole('button', { name: 'Nothing, use the usual time of 45 min' }));
    expect(row(TAP)).toHaveAccessibleName(`${TAP}: 45 min`);
    const sheet = await openSend();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to the customer' }));
    await screen.findByText('Approved. The customer has the link.');
    expect(decision(calls)).toEqual({ versionId: quote.versionId });
  });

  it('says it goes to Ben when the engine says the time is outside what he may send himself', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        ...PREVIEW(9000, true),
      },
    });
    await setTime(TAP, 5);
    const sheet = await openSend();
    expect(within(sheet).getByText(/Ben finishes this quote and sends it/)).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Send to Ben' })).toBeEnabled();
  });

  it('gives a line with no estimate no tape: it goes to Ben, and so does the quote', async () => {
    const quote = handymanQuote(JOB);
    const line = quote.lines[0]!;
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer(
          'handymanQuote',
          {
            ...quote,
            lines: [
              {
                ...line,
                aiMinutes: null,
                stepMinutes: null,
                allowedLowMinutes: null,
                allowedHighMinutes: null,
              },
            ],
          },
          { jobId: JOB },
        ),
      },
    });
    expect(await screen.findByText('There is no estimate to measure this time against.')).toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(row(TAP)).toHaveAccessibleName(`${TAP}: goes to Ben`);
    const sheet = await openSend();
    expect(within(sheet).getByRole('button', { name: 'Send to Ben' })).toBeInTheDocument();
  });

  it('passes a line to Ben from its sheet, and lets him take it back', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('handymanQuoteDecision', { status: 'held', payPence: 7500, sent: false }, { jobId: JOB }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: /^Details and materials for / }));
    await userEvent.click(screen.getByRole('button', { name: 'Pass this line to Ben' }));
    expect(
      within(screen.getByRole('dialog', { name: TAP })).getByText('You sent this line to Ben.'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    // A line for Ben needs no time from him.
    expect(row(TAP)).toHaveAccessibleName(`${TAP}: goes to Ben`);
    let sheet = await openSend();
    expect(within(sheet).getByRole('button', { name: 'Send to Ben' })).toBeEnabled();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await userEvent.click(screen.getByRole('button', { name: /^Details and materials for / }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep this line myself' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Details and materials for / }));
    await userEvent.click(screen.getByRole('button', { name: 'Pass this line to Ben' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    sheet = await openSend();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to Ben' }));
    expect(
      await screen.findByText('Sent to Ben to check. The customer does not have it yet.'),
    ).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({ versionId: quote.versionId, sendToBen: ['line_1'] });
  });

  it('shows the line’s materials first, then its assumptions, steps and what is not included', async () => {
    const quote = handymanQuote(JOB);
    quote.lines[0]!.steps = ['Isolate water', 'Fit new cartridge'];
    quote.lines[0]!.changedInRedraft = true;
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, redraftOf: { versionNo: 1 } }, { jobId: JOB }),
      },
    });
    expect(await screen.findByText(/Redrafted from your note on version 1/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Details and materials for / }));
    const sheet = screen.getByRole('dialog', { name: TAP });
    expect(within(sheet).getByText('Changed in the redraft')).toBeInTheDocument();
    const sections = within(sheet)
      .getAllByRole('region')
      .map((section) => section.getAttribute('aria-label'));
    expect(sections).toEqual([
      `Materials for ${TAP}`,
      'Assumptions',
      'What we’ll do',
      'Not included on this line',
    ]);
    expect(within(sheet).getByText('Isolate water')).toBeInTheDocument();
    // He changes times and materials only: nothing adds, removes or rewords a line, and no rate shows.
    expect(
      screen.queryByRole('button', { name: /remove .* from the quote|add (a )?line/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /assumption|not included/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(sheet).not.toHaveTextContent(/an hour|markup/);
  });

  it('adds from the price list and with a price photo, and goes back to his work', async () => {
    const quote = handymanQuote(JOB);
    const { path, calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }),
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...PREVIEW(7950),
        ...APPROVED,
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
    await setTime(TAP, 3);
    await userEvent.click(screen.getByRole('button', { name: /^Details and materials for / }));
    expect(screen.queryByRole('button', { name: 'Add PTFE tape' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Browse the list' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add PTFE tape' }));
    await userEvent.click(screen.getByText('Not on the list? Add it with a price photo'));
    await userEvent.type(screen.getByRole('textbox', { name: 'Material name' }), 'Shop tape');
    await userEvent.clear(screen.getByRole('textbox', { name: 'Quantity' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Quantity' }), '2');
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Price each, as the photo shows, in pounds' }),
      '4.50',
    );
    const file = new File([Uint8Array.from([1, 2, 3, 4])], 'shelf.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText('Shelf price or web page photo'), file);
    await userEvent.click(screen.getByRole('button', { name: 'Add it' }));
    expect(
      await screen.findByText('Shop tape × 2 · £4.50 each · £9.00 price photo · receipt owed'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(
      screen.getByRole('button', { name: /^Details and materials for .*: 3 materials$/ }),
    ).toBeInTheDocument();
    const sheet = await openSend();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to the customer' }));
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    expect(decision(calls)).toEqual({
      versionId: quote.versionId,
      lines: [
        {
          lineKey: 'line_1',
          materials: [
            { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
            { skuCode: 'MAT-PTFE', quantity: 1 },
            { name: 'Shop tape', quantity: 2, receiptUnitPence: 450, receiptDocumentId: RECEIPT_DOC },
          ],
        },
      ],
    });
    await userEvent.click(screen.getByRole('button', { name: 'Back to my work' }));
    expect(await screen.findByRole('heading', { name: 'My work' })).toBeInTheDocument();
    expect(path()).toBe('/work');
  });

  it('shows current pay as unavailable when an edited preview fails, with a retry', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        [`POST /v1/jobs/${JOB}/quote/preview`]: refusal(500, 'internal'),
      },
    });
    await setTime(TAP, 4);
    const panel = await screen.findByRole('region', { name: 'Ready to send' });
    await waitFor(() => expect(panel).toHaveTextContent('Unavailable'));
    expect(within(panel).getByRole('button', { name: 'Retry pay preview' })).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
  });

  it('restores his times only for the same identity and version', async () => {
    const quote = handymanQuote(JOB);
    const answers = { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }), ...PREVIEW() };
    const first = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await setTime(TAP, 4);
    first.unmount();
    const reopened = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    expect(await screen.findByRole('button', { name: `${TAP}: 1h` })).toBeInTheDocument();
    reopened.unmount();
    const next = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...answers,
        ...answer(
          'handymanQuote',
          { ...quote, versionId: '00000000-0000-4000-8000-000000000888' },
          { jobId: JOB },
        ),
      },
    });
    expect(await screen.findByRole('button', { name: `${TAP}: not set yet` })).toBeInTheDocument();
    next.unmount();
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...answers,
        ...answer('me', { ...meAs('contractor'), partyId: '00000000-0000-4000-8000-000000000889' }),
      },
    });
    expect(await screen.findByRole('button', { name: `${TAP}: not set yet` })).toBeInTheDocument();
  });

  it('opens a quote that has gone with its times as they stand, read-only, and nothing to send', async () => {
    localStorage.clear();
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer(
          'handymanQuote',
          { ...handymanQuote(JOB), editable: false, status: 'approved', linkSent: true },
          { jobId: JOB },
        ),
      },
    });
    expect(await screen.findByText('This quote has gone to the customer.')).toBeInTheDocument();
    expect(row(TAP)).toHaveAccessibleName(`${TAP}: 45 min`);
    expect(screen.getByRole('slider')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: /^Send/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Done' })).toHaveAttribute('href', '/work');
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('button', { name: 'Send back with a note' })).toBeDisabled();
    // Nothing of the quote is kept; the shell's own note of whose app this is (`hs-shell`) is not the quote's.
    expect(Object.keys(localStorage).filter((key) => key !== 'hs-shell')).toEqual([]);
  });

  it('locks a draft that was sent back until its redraft stands', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...handymanQuote(JOB), sentBack: true }, { jobId: JOB }),
      },
    });
    expect(await screen.findByText(/It is being redrafted from your note/)).toBeInTheDocument();
    expect(screen.getByRole('slider')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('button', { name: 'Need to see it first?' })).toBeDisabled();
  });

  it('holds the quote while Ben decides on a visit', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...handymanQuote(JOB), visitFlagged: true }, { jobId: JOB }),
      },
    });
    expect(await screen.findByText(/Ben is deciding whether this job needs a visit/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
  });

  it('sends the draft back with his note from the quiet More action, and nothing else', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('handymanQuoteSendBack', { status: 'redrafting' }, { jobId: JOB }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'More' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send back with a note' }));
    const sheet = screen.getByRole('dialog', { name: "What's wrong?" });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Wrong fix' }));
    expect(within(sheet).getByLabelText('Which line')).toHaveValue('line_1');
    const send = within(sheet).getByRole('button', { name: 'Send back for a redraft' });
    expect(send).toBeDisabled();
    await userEvent.type(
      within(sheet).getByLabelText('Your note'),
      'The leak is the connector under the sink.',
    );
    await userEvent.click(send);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: "What's wrong?" })).not.toBeInTheDocument(),
    );
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({
      versionId: quote.versionId,
      reason: 'wrong_fix',
      lineKey: 'line_1',
      note: 'The leak is the connector under the sink.',
    });
  });

  it('keeps his note when the send back fails', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        [`POST /v1/jobs/${JOB}/quote/send-back`]: refusal(500, 'internal'),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'More' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send back with a note' }));
    const sheet = screen.getByRole('dialog', { name: "What's wrong?" });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Missing work' }));
    await userEvent.type(within(sheet).getByLabelText('Your note'), 'The waste needs resealing too.');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send back for a redraft' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Your note is still here');
    expect(within(sheet).getByLabelText('Your note')).toHaveValue('The waste needs resealing too.');
  });

  it('tells Ben he must see the job first, why and on which line', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('handymanQuoteVisit', { status: 'with_ben' }, { jobId: JOB }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'More' }));
    await userEvent.click(screen.getByRole('button', { name: 'Need to see it first?' }));
    const sheet = screen.getByRole('dialog', { name: 'Need to see it first?' });
    expect(within(sheet).getByLabelText('Which line')).toHaveValue('line_1');
    await userEvent.click(within(sheet).getByRole('button', { name: "Can't tell how big the job is" }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Tell Ben' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Need to see it first?' })).not.toBeInTheDocument(),
    );
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({ versionId: quote.versionId, why: 'extent_unknown', lineKey: 'line_1' });
  });

  it('shows the draft’s open questions without naming the AI', async () => {
    const quote = handymanQuote(JOB);
    quote.lines[0]!.confidence = 'low';
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer(
          'handymanQuote',
          {
            ...quote,
            openQuestions: [{ question: 'Where exactly is the water coming from?', impact: 'high' }],
          },
          { jobId: JOB },
        ),
      },
    });
    const banner = await screen.findByRole('region', { name: 'Open questions' });
    expect(banner).toHaveTextContent('Not settled: 1 question');
    await userEvent.click(within(banner).getByRole('button', { name: 'See it' }));
    const sheet = screen.getByRole('dialog', { name: 'Open questions' });
    expect(sheet).toHaveTextContent('Could change the quote a lot');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Answer in a note' }));
    expect(screen.getByLabelText('Which line')).toHaveValue('');
    expect(document.body).not.toHaveTextContent(/\bAI\b/);
  });

  it('keeps a refused send editable and can reload the truth without sending again', async () => {
    const quote = handymanQuote(JOB);
    const answers = {
      ...ME,
      ...answer('handymanQuote', quote, { jobId: JOB }),
      [`POST /v1/jobs/${JOB}/quote`]: refusal(500, 'internal'),
    };
    const { calls } = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await setTime(TAP, 3);
    const sheet = await openSend();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to the customer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm that change');
    expect(screen.getByRole('button', { name: 'Send quote' })).toBeEnabled();
    Object.assign(
      answers,
      answer(
        'handymanQuote',
        { ...quote, editable: false, status: 'approved', linkSent: true },
        { jobId: JOB },
      ),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Reload quote status' }));
    expect(await screen.findByText('This quote has gone to the customer.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send quote' })).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    // Nothing of the quote is kept; the shell's own note of whose app this is (`hs-shell`) is not the quote's.
    expect(Object.keys(localStorage).filter((key) => key !== 'hs-shell')).toEqual([]);
  });

  it('makes a delivery failure distinct from a sent quote', async () => {
    const { path } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 7500, sent: false },
          { jobId: JOB },
        ),
      },
    });
    await setTime(TAP, 3);
    const sheet = await openSend();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send to the customer' }));
    expect(
      await screen.findByRole('heading', { name: 'Approved · customer link not sent' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The link could not be sent');
    expect(path()).toBe(`/jobs/${JOB}/quote`);
  });

  it('does not permit another decision while the send is pending, then returns to Work', async () => {
    let finish!: (result: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const { calls, path } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        ...answer('handymanWork', { offers: [], toApprove: [], quoted: [], booked: [] }),
        [`POST /v1/jobs/${JOB}/quote`]: pending,
      },
    });
    await setTime(TAP, 3);
    const sheet = await openSend();
    const go = within(sheet).getByRole('button', { name: 'Send to the customer' });
    await userEvent.click(go);
    expect(go).toBeDisabled();
    expect(screen.getByRole('slider', { hidden: true })).toHaveAttribute('aria-disabled', 'true');
    finish({ status: 'approved', payPence: 7500, sent: true });
    expect(await screen.findByRole('heading', { name: 'Quote sent to the customer' })).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    await waitFor(() => expect(path()).toBe('/work'), { timeout: 5000 });
  });

  it('times a long line in half days', async () => {
    const quote = handymanQuote(JOB);
    Object.assign(quote.lines[0]!, {
      minutes: 960,
      aiMinutes: 960,
      stepMinutes: 240,
      allowedLowMinutes: 720,
      allowedHighMinutes: 1200,
    });
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }) },
    });
    await setTime(TAP, 19);
    expect(row(TAP)).toHaveAccessibleName(`${TAP}: 2 days`);
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '2 days');
  });
});

describe('checking a quote with no photos', () => {
  beforeEach(() => localStorage.clear());

  const noPhotos = () =>
    handymanQuote(JOB, {
      withoutMedia: true,
      lines: [
        handymanQuote(JOB).lines[0]!,
        {
          ...handymanQuote(JOB).lines[0]!,
          lineKey: 'line_2',
          description: 'Put up three shelves',
          assumptions: [],
          notIncluded: [],
          materials: [],
        },
      ],
    });

  it('says he is quoting from the description, with no photo control on the screen', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', noPhotos(), { jobId: JOB }) },
    });
    expect(await screen.findByRole('region', { name: 'No photos' })).toHaveTextContent(
      'No photos – quoting from description',
    );
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('button', { name: /photos/i })).not.toBeInTheDocument();
  });

  it('sends only once he has ticked every assumption, and the line that states none', async () => {
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', noPhotos(), { jobId: JOB }), ...APPROVED },
    });
    await setTime(TAP, 3);
    await setTime('Put up three shelves', 3);
    const sheet = await openSend();
    const confirm = within(sheet).getByRole('region', { name: 'Assumptions to confirm' });
    const go = within(sheet).getByRole('button', { name: 'Send to the customer' });
    expect(go).toBeDisabled();
    expect(within(sheet).getByText('2 left to tick')).toBeInTheDocument();
    await userEvent.click(within(confirm).getByRole('checkbox', { name: 'The isolation valve works' }));
    expect(go).toBeDisabled();
    await userEvent.click(
      within(confirm).getByRole('checkbox', { name: 'Priced from the description alone' }),
    );
    expect(go).toBeEnabled();
    await userEvent.click(go);
    expect(await screen.findByRole('heading', { name: 'Quote sent to the customer' })).toBeInTheDocument();
    expect(
      calls.filter((call) => call.method === 'POST' && call.path === `/v1/jobs/${JOB}/quote`),
    ).toHaveLength(1);
  });

  it('asks nothing to be ticked once the customer has sent photos', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB, { withoutMedia: false }), { jobId: JOB }),
      },
    });
    await setTime(TAP, 3);
    const sheet = await openSend();
    expect(screen.queryByRole('region', { name: 'No photos' })).not.toBeInTheDocument();
    expect(within(sheet).queryByRole('region', { name: 'Assumptions to confirm' })).not.toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Send to the customer' })).toBeEnabled();
  });
});
