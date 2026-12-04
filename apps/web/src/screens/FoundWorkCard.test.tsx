// @vitest-environment jsdom
/**
 * Ben's card for extra work Handy could not settle. The accepted plan: "Ben's card shows the words,
 * photos and Handy's estimate, and allows setting the time and parts. Ben's price goes straight to
 * the customer."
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
  await userEvent.click(await screen.findByText('Set the time and parts'));
  return rendered;
};

const sent = (calls: { path: string; body?: unknown }[]) =>
  calls.find((call) => call.path.endsWith('/found-work'))?.body;
const send = () => screen.getByRole('button', { name: 'Send my price to the customer' });

describe('extra work for Ben', () => {
  it('shows the handyman’s words and photo, and Handy’s estimate', async () => {
    await open();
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
