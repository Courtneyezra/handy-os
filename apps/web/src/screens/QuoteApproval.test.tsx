// @vitest-environment jsdom
/** The handyman checks a quote: the steps, the materials, his pay, and nothing the customer pays. */
import { webcrypto } from 'node:crypto';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handymanQuote, meAs } from '../test/fixtures';
import { answer, refusal, renderApp } from '../test/harness';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const JOB = '00000000-0000-4000-8000-000000000002';
const RECEIPT_DOC = '00000000-0000-4000-8000-000000000777';
const ME = answer('me', meAs('contractor', 'Test Handyman'));

const review = async () => {
  // The last step is reached by Next, one line at a time.
  for (;;) {
    const next = screen.queryByRole('button', { name: /^Next: / });
    if (!next) return;
    await userEvent.click(next);
  }
};
const linePage = async () => {
  await screen.findByRole('navigation', { name: 'Quote pages' });
  for (;;) {
    const back = screen.queryByRole('button', { name: 'Back one step' });
    if (!back) break;
    await userEvent.click(back);
  }
  await screen.findByRole('region', { name: /^Line 1 of \d+: / });
};
const sendQuote = async () => {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send as Test' })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: 'Send as Test' }));
};
const materials = async () => {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Edit materials for Replace the tap cartridge' }),
  );
};

describe('checking a quote', () => {
  beforeEach(() => localStorage.clear());

  it('restores edited time and position only for the same identity and version', async () => {
    const quote = handymanQuote(JOB);
    const answers = {
      ...ME,
      ...answer('handymanQuote', quote, { jobId: JOB }),
      ...answer(
        'handymanQuotePreview',
        { payPence: 5000, needsBen: false, welcomeGift: false },
        { jobId: JOB },
      ),
    };
    const first = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    first.unmount();
    const reopened = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    expect(await screen.findByRole('group', { name: 'Replace the tap cartridge: 1h' })).toBeInTheDocument();
    await waitFor(() =>
      expect(
        reopened.calls.some(
          (call) => call.path.endsWith('/preview') && JSON.stringify(call.body).includes('minutes'),
        ),
      ).toBe(true),
    );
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
    expect(await screen.findByRole('group', { name: 'Replace the tap cartridge: 45m' })).toBeInTheDocument();
    next.unmount();
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...answers,
        ...answer('me', { ...meAs('contractor'), partyId: '00000000-0000-4000-8000-000000000889' }),
      },
    });
    expect(await screen.findByRole('group', { name: 'Replace the tap cartridge: 45m' })).toBeInTheDocument();
  });
  it('discards device-local review edits when reopening a quote approved unchanged elsewhere', async () => {
    const quote = handymanQuote(JOB);
    const answers = { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }) };
    const first = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 1h' })).toBeInTheDocument();
    first.unmount();
    Object.assign(
      answers,
      answer(
        'handymanQuote',
        { ...quote, editable: false, status: 'approved', linkSent: true },
        { jobId: JOB },
      ),
    );
    renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await screen.findByText('This quote has gone to the customer.');
    await review();
    expect(screen.getByLabelText('Your quote')).toHaveTextContent('Replace the tap cartridge');
    expect(screen.getByLabelText('Your quote')).toHaveTextContent('45 min');
    expect(localStorage.length).toBe(0);
  });

  it('discards active edits on a same-version approval refetch', async () => {
    const quote = handymanQuote(JOB);
    const answers = {
      ...ME,
      ...answer('handymanQuote', quote, { jobId: JOB }),
      ...answer(
        'handymanQuotePreview',
        { payPence: 5000, needsBen: false, welcomeGift: false },
        { jobId: JOB },
      ),
      [`POST /v1/jobs/${JOB}/quote`]: refusal(500, 'internal'),
    };
    const { calls } = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    await review();
    await sendQuote();
    await screen.findByRole('alert');
    Object.assign(
      answers,
      answer(
        'handymanQuote',
        { ...quote, editable: false, status: 'approved', linkSent: true },
        { jobId: JOB },
      ),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Reload quote status' }));
    await screen.findByText('This quote has gone to the customer.');
    await review();
    expect(screen.getByLabelText('Your quote')).toHaveTextContent('45 min');
    expect(localStorage.length).toBe(0);
    expect(
      calls.filter((call) => call.path === `/v1/jobs/${JOB}/quote` && call.method === 'POST'),
    ).toHaveLength(1);
  });

  it('shows stored assumptions on the line and stored exclusions on the quote document', async () => {
    const quote = handymanQuote(JOB);
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
      },
    });
    await linePage();
    expect(
      within(screen.getByRole('region', { name: 'Assumptions' })).getByText('The isolation valve works'),
    ).toBeInTheDocument();
    await review();
    expect(screen.getByRole('region', { name: 'Not included' })).toHaveTextContent('A new tap');
  });

  it('shows each line’s steps, as the customer will read them, beside its assumptions on the quote document', async () => {
    const quote = handymanQuote(JOB);
    const steps = [
      'Isolate water: turn off the supply at the valve under the sink',
      'Fit new cartridge: swap the worn cartridge for a new one',
      'Test and tidy: check for drips and clear away',
    ];
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer(
          'handymanQuote',
          { ...quote, lines: quote.lines.map((line) => ({ ...line, steps })) },
          { jobId: JOB },
        ),
      },
    });
    await linePage();
    await review();
    const line = screen.getByRole('list', { name: 'Your quote' });
    expect(within(line).getByText('What we’ll do')).toBeInTheDocument();
    for (const step of steps) expect(within(line).getByText(step)).toBeInTheDocument();
    expect(within(line).getByText('Assumptions')).toBeInTheDocument();
  });

  it('does not show scope notes when none were returned', async () => {
    const quote = handymanQuote(JOB);
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer(
          'handymanQuote',
          {
            ...quote,
            lines: quote.lines.map((line) => ({ ...line, assumptions: [], notIncluded: [] })),
          },
          { jobId: JOB },
        ),
      },
    });

    await linePage();
    expect(screen.queryByRole('region', { name: 'Assumptions' })).not.toBeInTheDocument();
    await review();
    expect(screen.queryByRole('region', { name: 'Not included' })).not.toBeInTheDocument();
    expect(screen.queryByText('What we’ll do')).not.toBeInTheDocument();
  });

  it('keeps the confirmed send outcome when sending refreshes the version', async () => {
    const quote = handymanQuote(JOB);
    const answers = {
      ...ME,
      ...answer('handymanQuote', quote, { jobId: JOB }),
      ...answer(
        'handymanQuotePreview',
        { payPence: 5000, needsBen: false, welcomeGift: false },
        { jobId: JOB },
      ),
      ...answer('handymanQuoteDecision', { status: 'approved', payPence: 5000, sent: true }, { jobId: JOB }),
    };
    renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    await review();
    const track = document.querySelector('.hs-quote-track')!;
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
    await sendQuote();
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send as Test' })).not.toBeInTheDocument();
  });

  it('changes times and materials only: no control adds, removes or rewords a line, and his rates are read-only (PRD 17)', async () => {
    const quote = handymanQuote(JOB);
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }) },
    });
    const line = await screen.findByRole('region', { name: 'Line 1 of 1: Replace the tap cartridge' });
    expect(within(line).getByRole('button', { name: 'More time' })).toBeEnabled();
    expect(
      within(line).getByRole('button', { name: 'Edit materials for Replace the tap cartridge' }),
    ).toBeEnabled();
    expect(screen.queryByRole('button', { name: /remove .* from the quote/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add (a )?line|add work/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /assumption|not included/i })).not.toBeInTheDocument();
    expect(within(line).queryByText(/an hour|markup/)).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: /rate|markup/i })).not.toBeInTheDocument();
  });

  it('sends only the lines whose time or materials changed', async () => {
    const quote = handymanQuote(JOB);
    const other = { ...quote.lines[0]!, lineKey: 'line_2', description: 'Patch a wall' };
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, lines: [...quote.lines, other] }, { jobId: JOB }),
        ...answer(
          'handymanQuotePreview',
          { payPence: 5000, needsBen: false, welcomeGift: false },
          { jobId: JOB },
        ),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 5000, sent: true },
          { jobId: JOB },
        ),
      },
    });
    await userEvent.click((await screen.findAllByRole('button', { name: 'More time' }))[0]!);
    await materials();
    await userEvent.click(screen.getByRole('button', { name: 'More Tap cartridge' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await review();
    expect(
      within(screen.getByLabelText('Your quote'))
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Replace the tap cartridgeTap cartridge × 21h', 'Patch a wallTap cartridge × 145 min']);
    await sendQuote();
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
    expect(await screen.findByRole('navigation', { name: 'Quote pages' })).toHaveTextContent('1 of 2');
    expect(screen.queryByRole('heading', { name: /Your pay/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Replace the tap cartridge' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 45m' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/deposit|VAT|total/i);
    // He steps and picks; he never types a price.
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await review();
    await sendQuote();
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST');
    expect(posted?.path).toBe(`/v1/jobs/${JOB}/quote`);
    expect(posted?.body).toEqual({ versionId: quote.versionId });
  });

  it('steps the time one step either way himself: the rabbit takes 15 minutes off, the turtle adds 15', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer(
          'handymanQuotePreview',
          { payPence: 8000, needsBen: false, welcomeGift: false },
          { jobId: JOB },
        ),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 8000, sent: true },
          { jobId: JOB },
        ),
      },
    });
    const stepper = await screen.findByRole('group', { name: 'Replace the tap cartridge: 45m' });
    // The step is the line's own, and each control says which way it goes.
    expect(within(stepper).getByRole('button', { name: 'Less time' })).toHaveAttribute(
      'title',
      '15 minutes less',
    );
    expect(within(stepper).getByRole('button', { name: 'More time' })).toHaveAttribute(
      'title',
      '15 minutes more',
    );
    await userEvent.click(within(stepper).getByRole('button', { name: 'Less time' }));
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 30m' })).toBeInTheDocument();
    expect(screen.queryByText('Goes to Ben.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More time' }));
    await userEvent.click(screen.getByRole('button', { name: 'More time' }));
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 1h' })).toBeInTheDocument();
    // One step up is still his: nothing is flagged, and he sends it in his own name.
    expect(screen.queryByText('Goes to Ben.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More time' })).toBeEnabled();
    await review();
    expect(screen.queryByText('For Ben')).not.toBeInTheDocument();
    await sendQuote();
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST' && call.path === `/v1/jobs/${JOB}/quote`);
    expect(posted?.body).toEqual({
      versionId: quote.versionId,
      lines: [{ lineKey: 'line_1', minutes: 60 }],
    });
  });

  it.each([
    [180, 30],
    [420, 60],
  ])('uses 15-minute taps, and no time he sets hands a %i minute line to Ben', async (minutes, allowance) => {
    const quote = handymanQuote(JOB);
    Object.assign(quote.lines[0]!, {
      minutes,
      aiMinutes: minutes,
      stepMinutes: allowance,
      allowedLowMinutes: minutes - allowance,
      allowedHighMinutes: minutes + allowance,
    });
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer(
          'handymanQuotePreview',
          { payPence: 8000, needsBen: false, welcomeGift: false },
          { jobId: JOB },
        ),
      },
    });
    const more = await screen.findByRole('button', { name: 'More time' });
    const less = screen.getByRole('button', { name: 'Less time' });
    expect(more).toHaveAttribute('title', '15 minutes more');
    expect(less).toHaveAttribute('title', '15 minutes less');
    // Past the old one-step range either way, the line stays his.
    for (let i = 0; i < allowance / 15 + 2; i += 1) {
      await userEvent.click(more);
      expect(screen.queryByText('Goes to Ben.')).not.toBeInTheDocument();
    }
    for (let i = 0; i < (allowance / 15 + 2) * 2; i += 1) {
      await userEvent.click(less);
      expect(screen.queryByText('Goes to Ben.')).not.toBeInTheDocument();
    }
  });

  it('lets him step a line well past the estimate and still send the quote himself', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer(
          'handymanQuotePreview',
          { payPence: 8500, needsBen: false, welcomeGift: false },
          { jobId: JOB },
        ),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 8500, sent: true },
          { jobId: JOB },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    expect(screen.queryByText('Goes to Ben.')).not.toBeInTheDocument();
    // The second step used to be Ben's. The time is his to set now: nothing is flagged.
    await userEvent.click(screen.getByRole('button', { name: 'More time' }));
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 1h 15m' })).toBeInTheDocument();
    expect(screen.queryByText('Goes to Ben.')).not.toBeInTheDocument();
    await review();
    const ready = screen.getByRole('region', { name: 'Ready to send' });
    expect(within(ready).queryByText('For Ben')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to Ben' })).not.toBeInTheDocument();
    await sendQuote();
    expect(await screen.findByRole('heading', { name: 'Quote sent to the customer' })).toBeInTheDocument();
    const posted = calls.find((call) => call.method === 'POST' && call.path === `/v1/jobs/${JOB}/quote`);
    expect(posted?.body).toEqual({
      versionId: quote.versionId,
      lines: [{ lineKey: 'line_1', minutes: 75 }],
    });
  });

  it('stops the time before it runs out, and never flags a shorter time for Ben', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
        ...answer(
          'handymanQuotePreview',
          { payPence: 7000, needsBen: false, welcomeGift: false },
          { jobId: JOB },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Less time' }));
    await userEvent.click(screen.getByRole('button', { name: 'Less time' }));
    expect(screen.getByRole('group', { name: 'Replace the tap cartridge: 15m' })).toBeInTheDocument();
    expect(screen.queryByText('Goes to Ben.')).not.toBeInTheDocument();
    // He cannot step to nothing: minus stops before the time runs out.
    expect(screen.getByRole('button', { name: 'Less time' })).toBeDisabled();
    await review();
    expect(await screen.findByRole('button', { name: 'Send as Test' })).toBeInTheDocument();
  });

  it('sends a line to Ben from the card, marks it, and lets him take it back', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('handymanQuoteDecision', { status: 'held', payPence: 7500, sent: false }, { jobId: JOB }),
      },
    });
    // Problem is the one route: he passes the line to Ben there, and carries on to the last step.
    await linePage();
    await userEvent.click(screen.getByRole('button', { name: 'Problem' }));
    await userEvent.click(screen.getByRole('button', { name: 'Pass this line to Ben' }));
    expect(screen.getByText('You sent this line to Ben.')).toBeInTheDocument();
    await review();
    const ready = screen.getByRole('region', { name: 'Ready to send' });
    expect(within(ready).getByText('For Ben')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send to Ben' })).toBeEnabled();
    expect(screen.getByText(/Ben finishes this quote and sends it/)).toBeInTheDocument();
    // Back on the line, the same sheet takes it back; Next alone does not.
    await linePage();
    await userEvent.click(screen.getByRole('button', { name: 'Problem' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep this line myself' }));
    await review();
    expect(screen.getByRole('button', { name: 'Send as Test' })).toBeInTheDocument();
    await linePage();
    await userEvent.click(screen.getByRole('button', { name: 'Problem' }));
    await userEvent.click(screen.getByRole('button', { name: 'Pass this line to Ben' }));
    await review();
    await userEvent.click(screen.getByRole('button', { name: 'Send to Ben' }));
    expect(
      await screen.findByText('Sent to Ben to check. The customer does not have it yet.'),
    ).toBeInTheDocument();
    // Nothing on the quote changed: the decision carries only the line he sent over.
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.path).toBe(`/v1/jobs/${JOB}/quote`);
    expect(posts[0]!.body).toEqual({ versionId: quote.versionId, sendToBen: ['line_1'] });
  });

  it('shows the customer’s version, the welcome gift and his pay on the last card, and no price', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer(
          'handymanQuote',
          {
            ...handymanQuote(JOB),
            customerVersion: { detail: 'concise', leadWith: 'timing' },
            welcomeGift: true,
          },
          { jobId: JOB },
        ),
      },
    });
    await screen.findByRole('group', { name: 'Replace the tap cartridge: 45m' });
    await review();
    const ready = screen.getByRole('region', { name: 'Ready to send' });
    expect(screen.getByRole('heading', { level: 2, name: 'Send quote' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Your pay £75.00' })).toBeInTheDocument();
    expect(within(ready).getByText('The short version')).toBeInTheDocument();
    expect(within(ready).getByText('Leads with when it can be done.')).toBeInTheDocument();
    expect(within(ready).getByText('Welcome gift on')).toBeInTheDocument();
    expect(within(ready).getByText(/Handy pays you for it/)).toBeInTheDocument();
    // His pay, above the quote, is the only money on the last step.
    expect(ready.closest('.hq-finished')?.textContent?.match(/£/g)).toHaveLength(1);
    expect(document.body).not.toHaveTextContent(/deposit|VAT|total/i);
  });

  it('says the welcome gift is off and names the standard version when that is what the quote carries', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer(
          'handymanQuote',
          {
            ...handymanQuote(JOB),
            customerVersion: { detail: 'standard', leadWith: 'standard' },
            welcomeGift: false,
          },
          { jobId: JOB },
        ),
      },
    });
    await screen.findByRole('group', { name: 'Replace the tap cartridge: 45m' });
    await review();
    const ready = screen.getByRole('region', { name: 'Ready to send' });
    expect(within(ready).getByText('The standard version')).toBeInTheDocument();
    expect(within(ready).getByText('Welcome gift off')).toBeInTheDocument();
    expect(within(ready).getByText('Not on offer with this quote.')).toBeInTheDocument();
  });

  it.each([true, false])('uses the edited gift state instead of the original %s state', async (original) => {
    const quote = { ...handymanQuote(JOB), welcomeGift: original };
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer(
          'handymanQuotePreview',
          { payPence: 8000, needsBen: false, welcomeGift: !original },
          { jobId: JOB },
        ),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'More time' }));
    await review();
    expect(await screen.findByText(original ? 'Welcome gift off' : 'Welcome gift on')).toBeInTheDocument();
    expect(screen.queryByText(original ? 'Welcome gift on' : 'Welcome gift off')).not.toBeInTheDocument();
    await linePage();
    await userEvent.click(screen.getByRole('button', { name: 'Less time' }));
    await review();
    expect(screen.getByText(original ? 'Welcome gift on' : 'Welcome gift off')).toBeInTheDocument();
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
          'handymanQuotePreview',
          { payPence: 7950, needsBen: false, welcomeGift: false },
          { jobId: JOB },
        ),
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
    // Not bought yet: a photo of the shelf price, and the price it shows. The receipt is owed later.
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
      await within(screen.getByRole('dialog', { name: 'Materials' })).findByText(
        'Shop tape × 2 · £4.50 each · £9.00 price photo · receipt owed',
      ),
    ).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'POST' && call.path.endsWith('/files'))?.body).toMatchObject({
      kind: 'price_photo',
    });
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(
      screen.getByRole('button', { name: 'Shop tape × 2 · £4.50 each · £9.00 price photo · receipt owed' }),
    ).toBeInTheDocument();
    await review();
    expect(screen.getByLabelText('Your quote')).toHaveTextContent('£4.50 each · £9.00');
    await sendQuote();
    expect(await screen.findByText('Approved. The customer has the link.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More time' })).not.toBeInTheDocument();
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
    await userEvent.click(screen.getByRole('button', { name: 'Back to my work' }));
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
        ...answer(
          'handymanQuotePreview',
          { payPence: 9000, needsBen: false, welcomeGift: false },
          { jobId: JOB },
        ),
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

  it('does not flag a line that arrives far from its estimate: the quote is still his to send', async () => {
    const quote = handymanQuote(JOB);
    const line = quote.lines[0]!;
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, lines: [{ ...line, minutes: 90 }] }, { jobId: JOB }),
      },
    });
    await screen.findByRole('group', { name: 'Replace the tap cartridge: 1h 30m' });
    expect(screen.queryByText('Goes to Ben.')).not.toBeInTheDocument();
    await review();
    expect(screen.getByRole('button', { name: 'Send as Test' })).toBeInTheDocument();
  });

  it('sends a line with no estimate to Ben: there is nothing to step from', async () => {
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
    expect(screen.getByRole('button', { name: 'More time' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Less time' })).toBeDisabled();
    await review();
    expect(screen.getByRole('button', { name: 'Send to Ben' })).toBeInTheDocument();
  });

  it('keeps the receipt fields reachable once the disclosure is open', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }) },
    });
    await materials();
    const summary = screen.getByText('Not on the list? Add it with a price photo');
    const disclosure = summary.closest('details')!;
    expect(disclosure).not.toHaveAttribute('open');
    await userEvent.click(summary);
    expect(disclosure).toHaveAttribute('open');
    expect(screen.getByLabelText('Price each, as the photo shows, in pounds')).toBeInTheDocument();
    expect(screen.getByLabelText('Shelf price or web page photo')).toBeInTheDocument();
  });
  it('sends the draft back with his note when the fix is wrong, and nothing else', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('handymanQuoteSendBack', { status: 'redrafting' }, { jobId: JOB }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Problem' }));
    const sheet = screen.getByRole('dialog', { name: "What's wrong?" });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Wrong fix' }));
    expect(within(sheet).getByRole('button', { name: 'Wrong fix' })).toHaveAttribute('aria-pressed', 'true');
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
    expect(posts[0]!.path).toBe(`/v1/jobs/${JOB}/quote/send-back`);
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
    await userEvent.click(await screen.findByRole('button', { name: 'Problem' }));
    const sheet = screen.getByRole('dialog', { name: "What's wrong?" });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Missing work' }));
    await userEvent.type(within(sheet).getByLabelText('Your note'), 'The waste needs resealing too.');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Send back for a redraft' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Your note is still here');
    expect(within(sheet).getByLabelText('Your note')).toHaveValue('The waste needs resealing too.');
  });

  it('opens a quote that has gone on its last page, with nothing left to send', async () => {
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
    // He is not walked through the check again: the summary shows, and the bar offers only Done.
    expect(await screen.findByRole('navigation', { name: 'Quote pages' })).toHaveTextContent('2 of 2');
    expect(screen.getByText('This quote has gone to the customer.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Next: / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Send/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Done' })).toHaveAttribute('href', '/work');
    expect(screen.getByRole('button', { name: 'Problem' })).toBeDisabled();
  });

  it('locks a draft that was sent back until its redraft stands', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...handymanQuote(JOB), sentBack: true }, { jobId: JOB }),
      },
    });
    expect(await screen.findByText(/The AI is redrafting from your note/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Problem' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'More time' })).toBeDisabled();
    await review();
    expect(screen.getByRole('button', { name: 'Send as Test' })).toBeDisabled();
  });

  it("shows the AI's open questions and how sure it was of each line", async () => {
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
    expect(await screen.findByText('The AI was unsure of this line')).toBeInTheDocument();
    const banner = screen.getByRole('region', { name: "The AI's questions" });
    expect(banner).toHaveTextContent("The AI wasn't sure: 1 question");
    await userEvent.click(within(banner).getByRole('button', { name: 'See it' }));
    const sheet = screen.getByRole('dialog', { name: "The AI's questions" });
    expect(sheet).toHaveTextContent('Where exactly is the water coming from?');
    expect(sheet).toHaveTextContent('Could change the quote a lot');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Answer in a note' }));
    expect(screen.getByLabelText('Which line')).toHaveValue('');
  });

  it('says a redraft was made from his note and marks the lines it changed', async () => {
    const quote = handymanQuote(JOB);
    quote.lines[0]!.changedInRedraft = true;
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', { ...quote, redraftOf: { versionNo: 1 } }, { jobId: JOB }),
      },
    });
    expect(await screen.findByText(/Redrafted from your note on version 1/)).toBeInTheDocument();
    expect(screen.getByText('Changed in the redraft')).toBeInTheDocument();
  });

  it('tells Ben he must see the job first, why and on which line, and nothing else', async () => {
    const quote = handymanQuote(JOB);
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer('handymanQuoteVisit', { status: 'with_ben' }, { jobId: JOB }),
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Problem' }));
    await userEvent.click(screen.getByRole('button', { name: 'I need to see it first' }));
    const sheet = screen.getByRole('dialog', { name: 'Need to see it first?' });
    expect(within(sheet).getByLabelText('Which line')).toHaveValue('line_1');
    const tell = within(sheet).getByRole('button', { name: 'Tell Ben' });
    expect(tell).toBeDisabled();
    await userEvent.click(within(sheet).getByRole('button', { name: "Can't tell how big the job is" }));
    await userEvent.click(tell);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Need to see it first?' })).not.toBeInTheDocument(),
    );
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.path).toBe(`/v1/jobs/${JOB}/quote/visit`);
    expect(posts[0]!.body).toEqual({ versionId: quote.versionId, why: 'extent_unknown', lineKey: 'line_1' });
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
    expect(screen.getByRole('button', { name: 'Problem' })).toBeDisabled();
    await review();
    expect(screen.getByRole('button', { name: 'Send as Test' })).toBeDisabled();
  });

  it('caps long assumptions and shows every note on request without inventing photo evidence', async () => {
    const quote = handymanQuote(JOB);
    quote.lines[0]!.assumptions = ['First check', 'Second check', 'Third check', 'Fourth check'];
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }) },
    });
    await screen.findByRole('button', { name: 'First check. Check assumption' });
    expect(screen.queryByRole('button', { name: 'Third check. Check assumption' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '+2 more' }));
    expect(
      within(screen.getByRole('dialog', { name: 'Assumptions to check' })).getByText('Fourth check'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/guarantee|Show the photo of it/)).not.toBeInTheDocument();
  });

  it('does not celebrate or permit another decision while send is pending, then returns to Work', async () => {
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
    await linePage();
    await review();
    await sendQuote();
    expect(screen.getByRole('button', { name: 'Send as Test' })).toBeDisabled();
    expect(screen.queryByRole('region', { name: 'Quote decision' })).not.toBeInTheDocument();
    await linePage();
    expect(screen.getByRole('button', { name: 'More time' })).toBeDisabled();
    finish({ status: 'approved', payPence: 7500, sent: true });
    expect(await screen.findByRole('heading', { name: 'Quote sent to the customer' })).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    await waitFor(() => expect(path()).toBe('/work'), { timeout: 5000 });
    expect(screen.getByRole('status')).toHaveTextContent('Quote sent to the customer');
  });

  it('keeps a refused send editable and makes delivery failure distinct from send success', async () => {
    const answers = {
      ...ME,
      ...answer('handymanQuote', handymanQuote(JOB), { jobId: JOB }),
      [`POST /v1/jobs/${JOB}/quote`]: refusal(500, 'internal'),
    };
    const { path } = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await linePage();
    await review();
    await sendQuote();
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm that change');
    expect(screen.getByRole('button', { name: 'Send as Test' })).toBeEnabled();
    Object.assign(
      answers,
      answer('handymanQuoteDecision', { status: 'approved', payPence: 7500, sent: false }, { jobId: JOB }),
    );
    await sendQuote();
    expect(
      await screen.findByRole('heading', { name: 'Approved · customer link not sent' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The link could not be sent');
    expect(screen.queryByRole('heading', { name: 'Quote sent to the customer' })).not.toBeInTheDocument();
    expect(path()).toBe(`/jobs/${JOB}/quote`);
  });
  it('uses a counter for seven long lines and day words for a two-day line', async () => {
    const quote = handymanQuote(JOB);
    const base = quote.lines[0]!;
    quote.lines = Array.from({ length: 7 }, (_, i) => ({
      ...base,
      lineKey: `line_${i + 1}`,
      description: `Long synthetic task ${i + 1}`,
      minutes: 960,
      aiMinutes: 960,
      stepMinutes: 240,
      allowedLowMinutes: 720,
      allowedHighMinutes: 1200,
    }));
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: { ...ME, ...answer('handymanQuote', quote, { jobId: JOB }) },
    });
    expect(await screen.findByText('1 of 8')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Long synthetic task 1: 16h' })).toHaveTextContent('2 days');
    await userEvent.click(screen.getByRole('button', { name: 'Next: Long synthetic task 1' }));
    expect(screen.getByText('2 of 8')).toBeInTheDocument();
    await review();
    expect(screen.getByRole('navigation', { name: 'Quote pages' })).toHaveTextContent('8 of 8');
  });
  it('can reload delivery truth after an unconfirmed reply without sending the quote again', async () => {
    const quote = handymanQuote(JOB);
    const answers = {
      ...ME,
      ...answer('handymanQuote', quote, { jobId: JOB }),
      [`POST /v1/jobs/${JOB}/quote`]: refusal(500, 'internal'),
    };
    const { calls } = renderApp({ at: `/jobs/${JOB}/quote`, answers });
    await linePage();
    await review();
    await sendQuote();
    await screen.findByRole('alert');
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
    expect(screen.queryByRole('button', { name: 'Send as Test' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });
});

describe('checking a quote with no photos', () => {
  beforeEach(() => localStorage.clear());

  const twoLines = () =>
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
      rates: {
        source: 'business',
        materialsMarkupPercent: 15,
        lines: [
          { lineKey: 'line_1', payPencePerHour: 2500 },
          { lineKey: 'line_2', payPencePerHour: 2500 },
        ],
      },
    });

  it('says he is quoting from the description and asks for photos once for this version', async () => {
    const quote = twoLines();
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', quote, { jobId: JOB }),
        ...answer(
          'handymanMessage',
          {
            outcome: 'sent',
            turnId: RECEIPT_DOC,
            channel: 'whatsapp',
            fellBackToSms: false,
            body: 'Photos?',
          },
          { jobId: JOB },
        ),
      },
    });
    const banner = await screen.findByRole('region', { name: 'No photos' });
    expect(banner).toHaveTextContent('No photos – quoting from description');
    await userEvent.click(within(banner).getByRole('button', { name: 'Ask for photos' }));
    expect(await within(banner).findByRole('status')).toHaveTextContent('Asked.');
    expect(within(banner).getByRole('button', { name: 'Asked for photos' })).toBeDisabled();
    expect(calls.filter((call) => call.method === 'POST')).toEqual([
      expect.objectContaining({
        path: `/v1/jobs/${JOB}/messages`,
        body: { preset: 'ask_for_photos', idempotencyKey: `ask_for_photos:${quote.versionId}` },
      }),
    ]);
  });

  it('says when the ask has gone to Ben because WhatsApp is closed', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', twoLines(), { jobId: JOB }),
        ...answer(
          'handymanMessage',
          {
            outcome: 'blocked',
            explanations: [
              'WhatsApp is closed until they message, so the ask for photos has gone to Ben to send another way.',
            ],
            presets: [],
          },
          { jobId: JOB },
        ),
      },
    });
    const banner = await screen.findByRole('region', { name: 'No photos' });
    await userEvent.click(within(banner).getByRole('button', { name: 'Ask for photos' }));
    expect(await within(banner).findByRole('status')).toHaveTextContent('has gone to Ben');
    expect(within(banner).getByRole('button', { name: 'Ask for photos' })).toBeEnabled();
  });

  it('sends only once he has ticked every assumption, and the line that states none', async () => {
    const { calls } = renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', twoLines(), { jobId: JOB }),
        ...answer(
          'handymanQuoteDecision',
          { status: 'approved', payPence: 7500, sent: true },
          { jobId: JOB },
        ),
      },
    });
    await linePage();
    // He ticks an assumption on the card; the last page then lists only what is still unticked.
    await userEvent.click(screen.getByRole('checkbox', { name: 'The isolation valve works' }));
    await review();
    const confirm = screen.getByRole('region', { name: 'Assumptions to confirm' });
    const send = screen.getByRole('button', { name: 'Send as Test' });
    expect(send).toBeDisabled();
    expect(screen.getByText('1 left to tick')).toBeInTheDocument();
    expect(within(confirm).queryByRole('checkbox', { name: 'The isolation valve works' })).toBeNull();
    expect(within(confirm).getByRole('group', { name: 'Put up three shelves' })).toBeInTheDocument();
    await userEvent.click(
      within(confirm).getByRole('checkbox', { name: 'Priced from the description alone' }),
    );
    expect(screen.queryByRole('region', { name: 'Assumptions to confirm' })).not.toBeInTheDocument();
    await sendQuote();
    expect(await screen.findByRole('heading', { name: 'Quote sent to the customer' })).toBeInTheDocument();
    expect(
      calls.filter((call) => call.method === 'POST' && call.path === `/v1/jobs/${JOB}/quote`),
    ).toHaveLength(1);
  });

  it('asks nothing extra once the customer has sent photos', async () => {
    renderApp({
      at: `/jobs/${JOB}/quote`,
      answers: {
        ...ME,
        ...answer('handymanQuote', handymanQuote(JOB, { withoutMedia: false }), { jobId: JOB }),
      },
    });
    await linePage();
    expect(screen.queryByRole('region', { name: 'No photos' })).not.toBeInTheDocument();
    await review();
    expect(screen.queryByRole('region', { name: 'Assumptions to confirm' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send as Test' })).toBeEnabled());
  });
});
