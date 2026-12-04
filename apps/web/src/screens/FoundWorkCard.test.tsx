// @vitest-environment jsdom
/**
 * Ben's card for extra work Handy could not settle. The accepted plan: "Ben's card shows the words,
 * photos and Handy's estimate, and allows setting the time and parts. Ben's price goes straight to
 * the customer." The captain, on it: "Video with spoken description for price generation maybe after
 * clarifying questions", and agreed work may "change or remove".
 */
import type { ExceptionItem } from '@handy-os/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { job, meAs, minutesAgo } from '../test/fixtures';
import { answer, atFor, renderApp } from '../test/harness';

const SEARCH = {
  items: [
    { ref: 'sku:MAT-PTFE', name: 'PTFE tape', unit: 'roll', unitCostPence: 120 },
    { ref: 'sku:MAT-TAP-CART-35', name: 'Tap cartridge', unit: 'each', unitCostPence: 850 },
  ],
};

const found: Extract<ExceptionItem, { kind: 'found_work' }> = {
  id: 'found_work:00000000-0000-4000-8000-000000000880',
  kind: 'found_work',
  reason: 'checks',
  job: job(1, { title: 'Re-grout the bathroom tiles', stage: 'in_progress' }),
  customerName: 'Test Customer',
  since: minutesAgo(3),
  urgency: 75,
  assignee: 'desk',
  handymanName: 'Test Handyman',
  description: 'Two more curtain rails are loose, in the back bedroom and the landing',
  video: {
    documentId: '00000000-0000-4000-8000-000000000893',
    url: 'https://files.example.invalid/rail.mp4',
  },
  videoWords: 'Said: both rails need refixing. Shown: two rails hanging loose.',
  questions: [{ question: 'Are the rails metal or wooden?', answer: 'Wooden' }],
  agreed: [
    { lineKey: 'line_1', title: 'Fix the dripping kitchen tap', pricePence: 9300 },
    { lineKey: 'line_2', title: 'Put up three shelves', pricePence: 11100 },
  ],
  removeLineKeys: [],
  photos: [
    { documentId: '00000000-0000-4000-8000-000000000891', url: 'https://files.example.invalid/rail.jpg' },
  ],
  estimate: [
    {
      lineKey: 'extra-1-0-0',
      title: 'Refix two curtain rails',
      category: 'general_fixing',
      minutes: 120,
      pricePence: 12400,
      parts: [{ name: 'Wall plugs', quantity: 8 }],
    },
  ],
};

const open = async (item: ExceptionItem = found) => {
  const answers = {
    ...answer('me', meAs('operator', 'Test Operator')),
    ...answer('deskExceptions', { items: [item] }),
    ...answer(
      'deskFoundWorkPrice',
      { versionId: '00000000-0000-4000-8000-000000000892', pricePence: 15500 },
      { exceptionId: item.id },
    ),
    ...answer('feedMaterialSearch', SEARCH),
    // The search carries its words; the answer is the same for any.
    '/v1/handyman/materials?q=tap': SEARCH,
  };
  const rendered = renderApp({ at: atFor(answers), answers });
  await userEvent.click(await screen.findByText('Set the time, parts and changes'));
  return rendered;
};

const sent = (calls: { path: string; body?: unknown }[]) =>
  calls.find((call) => call.path.endsWith('/found-work'))?.body;
const send = () => screen.getByRole('button', { name: 'Send my price to the customer' });

describe('extra work for Ben', () => {
  it('shows the handyman’s video, words, answers and photo, and Handy’s estimate', async () => {
    await open();
    expect(screen.getByRole('button', { name: /video of the work/i })).toBeInTheDocument();
    expect(screen.getByText(found.videoWords!)).toBeVisible();
    expect(screen.getByText('Are the rails metal or wooden?').nextElementSibling).toHaveTextContent('Wooden');
    expect(screen.getByText(found.description)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Enlarge photo 1 of 1' })).toBeVisible();
    expect(screen.getByRole('list', { name: 'Handy’s estimate' })).toHaveTextContent(
      'Refix two curtain rails: 2h, £124.00 (8 × Wall plugs)',
    );
    expect(screen.getByRole('button', { name: 'Turn it down' })).toBeVisible();
  });

  it('sends the time he set and the materials he chose, with their trade cost shown', async () => {
    const { calls } = await open();
    const minutes = screen.getByRole('spinbutton', { name: 'Minutes' });
    await userEvent.clear(minutes);
    await userEvent.type(minutes, '90');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Add a material' }), 'tap');
    const result = (await screen.findByRole('button', { name: 'Add Tap cartridge' })).closest('li');
    expect(result).toHaveTextContent('£8.50 each');
    await userEvent.click(screen.getByRole('button', { name: 'Add Tap cartridge' }));
    await userEvent.click(screen.getByRole('button', { name: 'More Tap cartridge' }));
    const chosen = screen.getByRole('region', { name: 'Materials for work found' });
    expect(chosen).toHaveTextContent('£8.50 each · £17.00');
    // Quantity never goes below one.
    await userEvent.click(screen.getByRole('button', { name: 'Fewer Tap cartridge' }));
    expect(screen.getByRole('button', { name: 'Fewer Tap cartridge' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'More Tap cartridge' }));
    await userEvent.click(send());
    await waitFor(() => expect(sent(calls)).toBeDefined());
    expect(sent(calls)).toEqual({
      lines: [
        {
          lineKey: 'extra-1-0-0',
          title: 'Refix two curtain rails',
          category: 'general_fixing',
          minutes: 90,
          parts: [
            { name: 'Wall plugs', quantity: 8 },
            { skuCode: 'MAT-TAP-CART-35', quantity: 2 },
          ],
        },
      ],
    });
  });

  it('lets him remove a material, Handy’s or his own', async () => {
    const { calls } = await open();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Add a material' }), 'tap');
    await userEvent.click(await screen.findByRole('button', { name: 'Add Tap cartridge' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Tap cartridge' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Wall plugs' }));
    expect(screen.getByText('No materials added.')).toBeInTheDocument();
    await userEvent.click(send());
    await waitFor(() => expect(sent(calls)).toBeDefined());
    expect(sent(calls)).toMatchObject({ lines: [{ parts: [] }] });
  });

  it('sends a line that redoes agreed work, and the agreed work to take off', async () => {
    const { calls } = await open({ ...found, removeLineKeys: ['line_2'] });
    expect(screen.getByRole('list', { name: 'Handy’s estimate' })).toHaveTextContent(
      'Take off Put up three shelves',
    );
    expect(screen.getByRole('checkbox', { name: 'Put up three shelves, £111.00' })).toBeChecked();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'New work, or a change' }), 'line_1');
    expect(screen.getByRole('checkbox', { name: 'Fix the dripping kitchen tap, £93.00' })).toBeDisabled();
    await userEvent.click(send());
    await waitFor(() => expect(sent(calls)).toBeDefined());
    expect(sent(calls)).toMatchObject({
      lines: [{ lineKey: 'extra-1-0-0', replaces: 'line_1' }],
      removeLineKeys: ['line_2'],
    });
  });

  it('takes agreed work off with no new line', async () => {
    const { calls } = await open({ ...found, estimate: [], removeLineKeys: ['line_2'] });
    expect(screen.queryByRole('group', { name: 'Work' })).toBeNull();
    await userEvent.click(send());
    await waitFor(() => expect(sent(calls)).toBeDefined());
    expect(sent(calls)).toEqual({ lines: [], removeLineKeys: ['line_2'] });
  });

  it('asks him for the work, its kind and its time when Handy has none', async () => {
    const { calls } = await open({ ...found, reason: 'no_price', estimate: [], photos: [] });
    expect(screen.getByText('Handy has no price for it.')).toBeVisible();
    const form = within(screen.getByRole('group', { name: 'Work' }));
    await userEvent.type(form.getByRole('textbox', { name: 'What the work is' }), 'Refix two curtain rails');
    await userEvent.selectOptions(form.getByRole('combobox', { name: 'Category' }), 'general_fixing');
    expect(send()).toBeDisabled();
    await userEvent.type(form.getByRole('spinbutton', { name: 'Minutes' }), '60');
    await userEvent.click(send());
    await waitFor(() => expect(sent(calls)).toBeDefined());
    expect(sent(calls)).toEqual({
      lines: [{ title: 'Refix two curtain rails', category: 'general_fixing', minutes: 60, parts: [] }],
    });
  });
});
