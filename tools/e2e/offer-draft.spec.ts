import { expect, test, type Page } from '@playwright/test';
import { OFFER_DRAFT } from './growth-fixtures';

async function person(page: Page, name: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
}

// Intent (HAO-1317): one offer draft the Handy agent saved shows on Ben's Offers page, dashed and
// marked Draft, and in the founder's Waiting for your yes, where Ben cannot answer it.
test('the same saved offer draft waits on Ben’s Offers page and in the founder’s panel', async ({ page }) => {
  await person(page, 'operator');
  await page.goto('/desk/offers');
  const offers = page.getByRole('region', { name: 'Settings', exact: true });
  const card = offers.getByRole('listitem', { name: `Draft: ${OFFER_DRAFT.name}` });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Draft');
  expect(await card.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('dashed');
  const cell = offers
    .locator('[data-draft]')
    .filter({ hasText: `Draft: ${OFFER_DRAFT.name}` })
    .first();
  await expect(cell).toContainText(`Draft: ${OFFER_DRAFT.name}`);
  expect(await cell.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('dashed');
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  await person(page, 'owner');
  await page.goto('/founder');
  const waiting = page.getByRole('region', { name: 'Waiting for your yes' });
  const draft = waiting.getByRole('listitem', { name: 'Offer draft' }).filter({ hasText: OFFER_DRAFT.name });
  await expect(draft).toContainText(OFFER_DRAFT.name);
  await expect(draft.getByRole('button', { name: /Approve/ })).toBeVisible();
});
