import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { TEST_CARDS, typeTestCard } from './pay';

/**
 * The customer's side of the picks model on the quote page, on an iPhone: Handy's price booked at
 * once as the first available handyman, a named handyman picked from offers that arrive, and a job
 * Handy has no price for. The picks routes are the fixture server's own (`server.ts`) until the
 * API's contract lands; the booking and the deposit behind them are the real checkout and webhook,
 * paid in place on the page with Stripe's published test cards in the fake provider's fields.
 * `HANDY_E2E_SHOTS=<dir>` also writes each screenshot there.
 */
interface Fixture {
  customerPage: {
    instant: { token: string };
    fastTrack: { token: string };
    offers: { token: string };
    guide: { token: string };
    unsure: { token: string };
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

// First, before any other test books `instant` or brings it prices.
test('the lobby promises no time, stays after the window, and shows her own photos', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await page.setViewportSize({ width: 375, height: 812 });
  // An hour past the fifteen minutes: the lobby stands while nobody has priced.
  await page.clock.setFixedTime(new Date('2026-10-07T11:00:30Z'));
  const words = 'Our handymen send their prices between jobs, usually the same day.';
  for (const [name, token, own] of [
    ['picks-07-lobby-no-photos', fixture.customerPage.instant.token, 0],
    ['picks-08-lobby-her-photos', fixture.customerPage.unsure.token, 3],
  ] as const) {
    await page.goto(`/quote/${token}`);
    const lobby = page.getByRole('status', { name: 'Handymen are pricing your job' });
    await expect(lobby).toBeVisible();
    await expect(lobby).toContainText(words);
    await expect(
      page.getByRole('region', { name: 'How would you like it done?' }).getByRole('timer'),
    ).toHaveCount(0);
    await expect(lobby.locator('.pk-review-frame img, .pk-review-frame video')).toHaveCount(own);
    await lobby.scrollIntoViewIfNeeded();
    await shot(page, info, name);
  }
  // Her photos under the job list: a tap opens one full size.
  const strip = page.getByRole('region', { name: 'Your photos' });
  await expect(strip.getByRole('button')).toHaveCount(4);
  await strip.scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-09-your-photos');
  await strip.getByRole('button', { name: 'Photo 1 of 4, view full size' }).tap();
  await expect(page.getByRole('dialog', { name: 'Photo 1 of 4' })).toBeVisible();
  await shot(page, info, 'picks-10-your-photo-full-size');
});

test('Handy’s price booked at once as the first available handyman', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.instant.token}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price.getByRole('button', { name: /^Handy AI/ })).toBeVisible();
  await expect(price.getByRole('heading', { name: 'How would you like it done?' })).toBeVisible();
  await expect(handymen(page).getByRole('button', { name: /^Handy AI/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await price.getByRole('heading', { name: 'How would you like it done?' }).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01-instant-no-offers-yet');

  // The deposit and date flow, paid in place: the wallet's button, the card fields beneath, and she
  // never leaves the page. A declined card is said in the sheet, and she tries again.
  // Still frames: the sheet's slide-in is off, so each shot is the sheet as it rests.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Review and pay' });
  await expect(review).toBeVisible();
  const payByCard = review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ });
  await expect(review.getByRole('button', { name: /Book with test wallet/ })).toBeVisible();
  await expect(review.getByLabel('Card number')).toBeVisible();
  await review.getByLabel('Card number').scrollIntoViewIfNeeded();
  await shot(page, info, 'pay-01-handy-ai-card-and-wallet');
  await typeTestCard(review, TEST_CARDS.declined);
  await payByCard.tap();
  await expect(review.getByRole('alert')).toContainText(
    'Your card was declined. Nothing was taken. Please try again, or use another card.',
  );
  await expect(page).toHaveURL(new RegExp(`/quote/${fixture.customerPage.instant.token}$`));
  await review.getByRole('alert').scrollIntoViewIfNeeded();
  await shot(page, info, 'pay-02-handy-ai-declined');
  await typeTestCard(review, TEST_CARDS.visa);
  await payByCard.tap();
  const booked = page.getByRole('region', { name: /^You’re booked/ });
  await expect(booked).toContainText('Handy AI');
  await expect(booked).toContainText('Done within 7 days');
  await expect(booked).toContainText('Your handyman confirms the day');
  await shot(page, info, 'picks-01b-instant-booked');
});

test('the same job sold fast-track: the fast-track price, and waiting saves', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.fastTrack.token}`);
  const fast = handymen(page).getByRole('button', { name: /^Handy AI/ });
  await expect(fast).toBeVisible();
  await expect(fast).toContainText('Completed by Handymen');
  expect(await request.post('/__e2e/customer-picks/fastTrack/arrive').then((r) => r.text())).toContain('ok');
  await expect(handymen(page).locator('.pk-pick')).toHaveCount(3, { timeout: 15_000 });
  await expect(handymen(page).getByRole('list', { name: 'Prices from the Handy team' })).toBeVisible();
  await handymen(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01c-fast-track-and-offers');
});

test('named offers arrive, and booking the picked handyman books him', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.offers.token}`);
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price.getByRole('button', { name: /^Handy AI/ })).toBeVisible();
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
  expect(names).toEqual(['Handy AI priced', 'Joel', 'Dev']);
  const joel = handymen(page).getByRole('button', { name: /^Joel/ });
  // His name line carries his stars; a new handyman's read "★ New", with no chip.
  await expect(joel).toContainText('★ New');
  await expect(joel).not.toContainText('New to Handy');
  await expect(joel).not.toContainText('ID-checked');
  const dev = handymen(page).getByRole('button', { name: /^Dev/ });
  await expect(dev).toContainText('★ 4.9');
  await expect(dev).not.toContainText(' mi');
  await handymen(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-02-instant-and-offers');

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
  await expect(bookBar(page)).toContainText(/\w{3} \d{1,2} with Dev/);
  await expect(page.getByRole('heading', { name: /Dev does your job/ })).toBeAttached();
  await shot(page, info, 'picks-03-dev-selected');

  // His own sheet, his face at the top: deposit or all of it, and paid in place.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await bookBar(page).getByRole('button', { name: 'Book Dev' }).tap();
  const his = page.getByRole('dialog', { name: 'Review and pay' });
  await expect(his.getByRole('radio', { name: /in full/ })).toBeVisible();
  await expect(his.getByRole('button', { name: /Book with test wallet/ })).toBeVisible();
  await shot(page, info, 'pay-03-dev-sheet');
  await his.getByLabel('Card number').scrollIntoViewIfNeeded();
  await shot(page, info, 'pay-04-dev-card-and-wallet');
  await typeTestCard(his, TEST_CARDS.declined);
  await his.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ }).tap();
  await expect(his.getByRole('alert')).toContainText('Your card was declined.');
  await his.getByRole('alert').scrollIntoViewIfNeeded();
  await shot(page, info, 'pay-05-dev-declined');
  await typeTestCard(his, TEST_CARDS.visa);
  await his.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/quote/${fixture.customerPage.offers.token}$`));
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
  await expect(price).toContainText('Handymen are pricing your job');
  await expect(price).not.toContainText(/first available/i);
  await expect(page.getByRole('button', { name: /^Book/ })).toHaveCount(0);
  await price.scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-05-guide-prices-coming');

  expect(await request.post('/__e2e/customer-picks/guide/arrive').then((r) => r.text())).toContain('ok');
  await expect(handymen(page).locator('.pk-pick')).toHaveCount(2, { timeout: 15_000 });
  await expect(price).not.toContainText('Handymen are pricing your job');
  await shot(page, info, 'picks-06-guide-offers');

  await handymen(page).getByRole('button', { name: /^Joel/ }).tap();
  await expect(price).not.toContainText('Joel’s price');
  await expect(price).toContainText('£210');
  await expect(bookBar(page)).toContainText('Thu 15 with Joel');
  // Booked through the bank's check (3-D Secure), shown over the page.
  await bookBar(page).getByRole('button', { name: 'Book Joel' }).tap();
  const his = page.getByRole('dialog', { name: 'Review and pay' });
  await typeTestCard(his, TEST_CARDS.threeDSecure);
  await his.getByRole('button', { name: /^Pay £\d+ deposit · book Joel/ }).tap();
  const check = page.getByRole('dialog', { name: /Confirm it’s you/ });
  await expect(check).toBeVisible();
  await shot(page, info, 'pay-06-joel-3ds');
  await check.getByRole('button', { name: 'Complete authentication' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
});
