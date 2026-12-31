import { expect, test } from '@playwright/test';

// Intent: HAO-1774 part operate-live. Ben opens Operate on his phone beside today's desk, takes the
// complaint that needs a person, and records his decision in his own words; the card leaves his list
// and today's desk is still there.
test('Ben takes a complaint on Operate and records his decision, on his phone', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk/operate');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('What needs a person');

  const needs = page.getByRole('listitem').filter({ hasText: /Needs you$/ });
  const count = async () => Number((await needs.locator('b').textContent())!);
  const before = await count();
  expect(before).toBeGreaterThan(0);

  const lead = page.getByRole('article').first();
  await expect(lead).toContainText('Complaint');
  await expect(lead).toContainText('rule H1 of the desk rulebook');

  const width = page.viewportSize()!.width;
  const box = (await lead.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(width);

  await lead.getByRole('button', { name: 'Take it' }).tap();
  await expect(lead.getByRole('button', { name: 'Take it' })).toHaveCount(0);
  await expect(lead).toContainText('A person at the desk');

  await lead.getByRole('button', { name: 'Record my decision' }).tap();
  const save = lead.getByRole('button', { name: 'Save decision' });
  await expect(save).toBeDisabled();
  await lead.getByRole('textbox').fill('Rang them and rebooked the visit.');
  await save.tap();

  await expect(async () => expect(await count()).toBe(before - 1)).toPass();

  await page.goto('/desk');
  await expect(page.getByRole('region', { name: 'Needs you', exact: true })).toBeVisible();
});
