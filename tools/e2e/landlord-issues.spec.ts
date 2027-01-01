/**
 * What tenants put right or asked for, on the landlord's pages on an iPhone: Home counts the issues the
 * desk sorted without a call-out, and a home's page lists them with the wish list. With no visit planned
 * Next visit is refused in words. Invented people on Ofcom's drama numbers; nothing here is fabricated:
 * the issues are written through the same service the desk's tool uses.
 */
import { expect, test } from '@playwright/test';

test('a landlord sees what was sorted without a call-out and the wishes on a home', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as {
    landlord: { seededAt: string };
  };
  await page.clock.setFixedTime(fixture.landlord.seededAt);
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'landlord'));
  await page.goto('/my-homes');
  const sorted = page.getByRole('heading', { name: /^2 sorted without a call-out this year/ });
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
  await page.getByRole('region', { name: 'Sorted without a call-out' }).evaluate((el) =>
    (el as unknown as { scrollIntoView(to: { block: 'center' }): void }).scrollIntoView({
      block: 'center',
    }),
  );
  await page.screenshot({ path: info.outputPath('home-page-sorted.png') });

  await page.getByRole('button', { name: 'Next visit' }).first().tap();
  await expect(page.getByText(/no visit/i)).toBeVisible();
  await page.screenshot({ path: info.outputPath('home-page-no-visit.png') });
});
