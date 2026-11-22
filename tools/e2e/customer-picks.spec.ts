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
  customerPage: {
    instant: { token: string };
    fastTrack: { token: string };
    offers: { token: string };
    guide: { token: string };
  };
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
/** The fixture API keeps its own clock; the page's is held at it so the fifteen minutes are open. */
const fixtureClock = (page: Page) => page.clock.setFixedTime(new Date('2026-10-07T10:00:30Z'));
const bookBar = (page: Page) => page.getByRole('region', { name: 'Book and pay' });
const handymen = (page: Page) => page.getByRole('list', { name: 'Handymen' });

test('Handy’s price booked at once as the first available handyman', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.instant.token}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price.getByRole('button', { name: /^Instant price/ })).toBeVisible();
  await expect(price.getByRole('heading', { name: 'How would you like it done?' })).toBeVisible();
  await expect(handymen(page).getByRole('button', { name: /^Instant price/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await price.getByRole('heading', { name: 'How would you like it done?' }).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01-instant-no-offers-yet');

  // The existing deposit and date flow, unchanged.
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Review and pay' });
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const booked = page.getByRole('region', { name: 'Your booking' });
  await expect(booked).toContainText('You’re booked in');
  await expect(booked).toContainText('first available handyman');
  await shot(page, info, 'picks-01b-instant-booked');
});

test('the same job sold fast-track: the fast-track price, and waiting saves', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.fastTrack.token}`);
  const price = page.getByRole('region', { name: 'Your price' });
  const fast = handymen(page).getByRole('button', { name: /^Fast-track price/ });
  await expect(fast).toBeVisible();
  await expect(fast).toContainText('Priced by Handy AI');
  await expect(price.getByRole('button', { name: /^Instant price/ })).toHaveCount(0);
  expect(await request.post('/__e2e/customer-picks/fastTrack/arrive').then((r) => r.text())).toContain('ok');
  await expect(handymen(page).locator('.pk-pick')).toHaveCount(3, { timeout: 15_000 });
  await expect(handymen(page)).toContainText('Prices from the Handy team');
  await handymen(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01c-fast-track-and-offers');
});

test('named offers arrive, and booking the picked handyman books him', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.offers.token}`);
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price.getByRole('button', { name: /^Instant price/ })).toBeVisible();
  await expect(handymen(page).locator('.pk-pick')).toHaveCount(1);

  expect(await request.post('/__e2e/customer-picks/offers/arrive').then((r) => r.text())).toContain('ok');
  // The page reads again by itself: no reload.
  await expect(handymen(page).locator('.pk-pick')).toHaveCount(3, { timeout: 15_000 });
  const names = (
    await handymen(page)
      .locator('.pk-pick')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          (node as unknown as { getAttribute(n: string): string }).getAttribute('aria-label'),
        ),
      )
  ).map((name) => name.split(',')[0]);
  expect(names).toEqual(['Instant price', 'Joel', 'Dev']);
  const joel = handymen(page).getByRole('button', { name: /^Joel/ });
  // His name line carries his stars; a new handyman's read "★ New", with no chip.
  await expect(joel).toContainText('★ New');
  await expect(joel).not.toContainText('New to Handy');
  await expect(joel).not.toContainText('ID-checked');
  await expect(handymen(page)).toContainText(
    'Every handyman is ID-checked, insured and backed by Handy’s guarantee',
  );
  const dev = handymen(page).getByRole('button', { name: /^Dev/ });
  await expect(dev).toContainText('★ 4.9');
  await expect(dev).not.toContainText(' mi');
  await handymen(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-02-instant-and-offers');

  // "Price held till" sits in the bar's own flow: it grows the bar and never floats over the cards.
  await page.evaluate(() =>
    (globalThis as unknown as { scrollTo(x: number, y: number): void }).scrollTo(0, 1e6),
  );
  const nudge = page.locator('.ex-nudge');
  await expect(nudge).toBeVisible();
  expect(
    await nudge.evaluate(
      (el) =>
        (globalThis as unknown as { getComputedStyle(e: unknown): { position: string } }).getComputedStyle(el)
          .position,
    ),
  ).toBe('static');
  await handymen(page).scrollIntoViewIfNeeded();
  // The headline, the deposit and the bar follow the pick.
  await expect(page.locator('header').first()).not.toContainText('Dev');
  await handymen(page).getByRole('button', { name: /^Dev/ }).tap();
  await expect(price).not.toContainText('Dev’s price');
  await expect(price).toContainText('£194');
  await expect(price).toContainText(/Just £\d+ to reserve today\./);
  // The header and "Checked by" follow the pick; they are Handy Services until one is made.
  await expect(page.locator('header').first()).toContainText('Dev');
  await expect(bookBar(page)).toContainText(/£\d+ deposit today/);
  await expect(bookBar(page)).toContainText('Wed 14 with Dev');
  await expect(page.getByRole('heading', { name: /Dev does your job/ })).toBeAttached();
  await shot(page, info, 'picks-03-dev-selected');

  await bookBar(page).getByRole('button', { name: 'Book Dev' }).tap();
  await page.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
  await shot(page, info, 'picks-04-booked');
});

test('a job with no instant price: the guide, prices are coming, then a pick is booked', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.guide.token}`);
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price).toContainText('Handy’s guide for this job');
  await expect(price).toContainText('£184 to £224');
  await expect(price).toContainText('Prices are coming');
  await expect(price).not.toContainText(/first available/i);
  await expect(page.getByRole('button', { name: /^Book/ })).toHaveCount(0);
  await price.scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-05-guide-prices-coming');

  expect(await request.post('/__e2e/customer-picks/guide/arrive').then((r) => r.text())).toContain('ok');
  await expect(handymen(page).locator('.pk-pick')).toHaveCount(2, { timeout: 15_000 });
  await expect(price).not.toContainText('Prices are coming');
  await shot(page, info, 'picks-06-guide-offers');

  await handymen(page).getByRole('button', { name: /^Joel/ }).tap();
  await expect(price).not.toContainText('Joel’s price');
  await expect(price).toContainText('£210');
  await expect(bookBar(page)).toContainText('Thu 15 with Joel');
  await bookBar(page).getByRole('button', { name: 'Book Joel' }).tap();
  await page.getByRole('button', { name: /^Pay £\d+ deposit · book Joel/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
});
