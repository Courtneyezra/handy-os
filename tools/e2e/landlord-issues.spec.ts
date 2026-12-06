/**
 * What tenants put right or asked for, on the landlord's pages on an iPhone: Home counts the issues the
 * desk sorted without a call-out, and a home's page lists them with the wish list. With no visit planned
 * Next visit is refused in words. Invented people on Ofcom's drama numbers; nothing here is fabricated:
 * the issues are written through the same service the desk's tool uses.
 */
import { expect, test } from '@playwright/test';

test('a landlord sees what was sorted without a call-out and the wishes on a home', async ({
  page,
}, info) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'landlord'));
  await page.goto('/my-homes');
  const sorted = page.getByText(/2 sorted without a call-out this year/);
  await expect(sorted).toBeVisible();
  await expect(page.getByText('Dripping tap under the kitchen sink')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/\bAI\b/);
  await page.screenshot({ path: info.outputPath('home-sorted.png') });

  await page.getByRole('navigation', { name: 'Your homes' }).getByRole('link', { name: 'Homes' }).tap();
  await page
    .getByRole('link', { name: /14 Elm Road/ })
    .first()
    .tap();
  await expect(page.getByText('Re-grout the bathroom')).toBeVisible();
  await expect(page.getByText('Fit a curtain pole in the back bedroom')).toHaveCount(0);
  await expect(page.getByText('Dripping tap under the kitchen sink')).toBeVisible();
  await page.screenshot({ path: info.outputPath('home-page-wishes.png') });
  await page.getByRole('heading', { name: 'Sorted without a call-out' }).scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -80));
  await page.screenshot({ path: info.outputPath('home-page-sorted.png') });

  await page.getByRole('button', { name: 'Next visit' }).first().tap();
  await expect(page.getByText(/no visit/i)).toBeVisible();
  await page.getByRole('heading', { name: 'Wish list' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('home-page-no-visit.png') });
});
