import { test, expect } from '@playwright/test';
import { apiOrigin, productionOrigin } from './addresses';

// The production entry (src/main.tsx) as built and deployed, not the fixture entry the other
// journeys use. A quote link once rendered a blank page here only: a top-level await in the entry
// waited on the QuoteApp chunk, which itself waited on the entry chunk.
test.use({ baseURL: productionOrigin });

test('production build renders a customer quote link', async ({ page, request }) => {
  const fixture = (await request.get(`${apiOrigin}/__e2e/fixture`).then((response) => response.json())) as {
    productionQuote: { token: string };
  };
  await page.goto(`/quote/${fixture.productionQuote.token}`);
  await expect(page.getByRole('list', { name: 'Pick a day' }).getByRole('button').first()).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Book and pay' }).getByRole('button', { name: /^Book/ }),
  ).toBeVisible();
});

test('production build renders the signed-in app', async ({ page }) => {
  await page.goto('/');
  // This build has no login provider configured, so the app says so rather than showing nothing.
  await expect(page.getByRole('heading', { name: 'Sign-in is not set up' })).toBeVisible();
});
