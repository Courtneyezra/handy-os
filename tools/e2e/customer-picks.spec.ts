import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * The customer's side of the picks model on the quote page, on an iPhone: Handy's price booked at
 * once as the first available handyman, a named handyman picked from offers that arrive, and a job
 * Handy has no price for. The picks routes are the fixture server's own (`server.ts`) until the
 * API's contract lands; the booking and the deposit behind them are the real checkout and webhook.
 * `HANDY_E2E_SHOTS=<dir>` also writes each screenshot there.
 */
interface Fixture {
  picks: { instant: { token: string }; offers: { token: string }; guide: { token: string } };
}

async function shot(page: Page, info: TestInfo, step: string, fullPage = false) {
  const body = await page.screenshot({ fullPage });
  await info.attach(step, { body, contentType: 'image/png' });
  const dir = process.env.HANDY_E2E_SHOTS;
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(`${dir}/${step}.png`, body);
  }
}
const bookBar = (page: Page) => page.getByRole('region', { name: 'Book and pay' });
const handymen = (page: Page) => page.getByRole('list', { name: 'Handymen' });

test('Handy’s price booked at once as the first available handyman', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await page.goto(`/quote/${fixture.picks.instant.token}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price).toContainText('first available handyman');
  await expect(price.getByRole('heading', { name: 'Choose your handyman' })).toBeVisible();
  await expect(handymen(page).getByRole('button', { name: /First available handyman/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await price.getByRole('heading', { name: 'Choose your handyman' }).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01-instant-no-offers-yet');

  // The existing deposit and date flow, unchanged.
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Review and pay' });
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
});

test('named offers arrive, and booking the picked handyman books him', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await page.goto(`/quote/${fixture.picks.offers.token}`);
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price).toContainText('first available handyman');
  await expect(handymen(page).getByRole('button')).toHaveCount(1);

  await request.post('/__e2e/picks/offers/arrive');
  // The page reads again by itself: no reload.
  await expect(handymen(page).getByRole('button')).toHaveCount(3, { timeout: 15_000 });
  const names = await handymen(page)
    .locator('.pk-name')
    .evaluateAll((nodes) =>
      nodes.map(
        (node) => (node as unknown as { firstChild: { textContent: string } }).firstChild.textContent,
      ),
    );
  expect(names).toEqual(['First available handyman', 'Joel', 'Dev']);
  const joel = handymen(page).getByRole('button', { name: /^Joel/ });
  await expect(joel).toContainText('New to Handy');
  await expect(joel).toContainText('ID and insurance checked');
  await expect(handymen(page).getByRole('button', { name: /^Dev/ })).toContainText('★ 4.9 · 212 jobs');
  await handymen(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-02-instant-and-offers');

  // The headline, the deposit and the bar follow the pick.
  await handymen(page).getByRole('button', { name: /^Dev/ }).tap();
  await expect(price).toContainText('Dev’s price');
  await expect(price).toContainText('£189');
  await expect(price).toContainText('Just £57 to reserve today.');
  await expect(page.getByText('Dev’s diary')).toBeVisible();
  await expect(bookBar(page)).toContainText('£57 today');
  await expect(bookBar(page)).toContainText('Wed 14 with Dev');
  await expect(page.getByRole('heading', { name: /Dev does your job/ })).toBeAttached();
  await shot(page, info, 'picks-03-dev-selected');

  await bookBar(page).getByRole('button', { name: 'Book Dev' }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
  await shot(page, info, 'picks-04-booked');
});

test('a job with no instant price: the guide, prices are coming, then a pick is booked', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await page.goto(`/quote/${fixture.picks.guide.token}`);
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price).toContainText('Handy’s guide for this job');
  await expect(price).toContainText('£185 to £225');
  await expect(price).toContainText('Prices are coming');
  await expect(price).not.toContainText(/first available/i);
  await expect(page.getByRole('button', { name: /^Book/ })).toHaveCount(0);
  await price.scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-05-guide-prices-coming');

  await request.post('/__e2e/picks/guide/arrive');
  await expect(handymen(page).getByRole('button')).toHaveCount(2, { timeout: 15_000 });
  await expect(price).not.toContainText('Prices are coming');
  await shot(page, info, 'picks-06-guide-offers');

  await handymen(page).getByRole('button', { name: /^Joel/ }).tap();
  await expect(price).toContainText('Joel’s price');
  await expect(price).toContainText('£210');
  await expect(bookBar(page)).toContainText('Tue 13 with Joel');
  await bookBar(page).getByRole('button', { name: 'Book Joel' }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
});
