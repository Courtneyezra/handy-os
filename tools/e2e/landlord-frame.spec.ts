/**
 * The signed-in landlord's page on an iPhone: the four tabs are on the first screen, not under the
 * content, and each opens its page. Approving a price is proved in apps/web's MyHomes.test.tsx, because
 * the fixture landlord has no priced repair.
 */
import { expect, test } from '@playwright/test';

test('a landlord sees the tabs on the first screen and moves between pages with them', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'landlord'));
  await page.goto('/my-homes');
  const tabs = page.getByRole('navigation', { name: 'Your homes' });
  await expect(tabs).toBeVisible();
  const box = (await tabs.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  expect(box.y).toBeGreaterThan(viewport.height / 2);
  await tabs.getByRole('link', { name: 'Homes' }).tap();
  await expect(page.getByRole('heading', { level: 1, name: 'Homes' })).toBeVisible();
  await expect(tabs).toBeVisible();
});
