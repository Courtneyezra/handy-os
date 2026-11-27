import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * The customer's side of the picks model on the quote page, on an iPhone: her one price, chosen
 * for her and booked at once, the handymen's own prices arriving beside it as a calm bonus, one of
 * them picked and booked, and a job Handy has no price for. The picks routes are the fixture server's own (`server.ts`) until the
 * API's contract lands; the booking and the deposit behind them are the real checkout and webhook.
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

/** Bring a part of the page to the middle of the screen, clear of the sticky bar, for a shot. */
const centre = (part: ReturnType<Page['locator']>) =>
  part.evaluate((el) =>
    (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }),
  );

async function shot(page: Page, info: TestInfo, step: string, fullPage = false) {
  const body = await page.screenshot({ fullPage, animations: 'disabled' });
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

/** What her price promises, centred under it: shown while her price is the one she has. */
const yourPrice = (page: Page) => page.getByTestId('your-price-details');
const also = (page: Page) => page.getByRole('region', { name: 'Also priced by a local handyman' });
const lobby = (page: Page) => page.getByRole('status', { name: 'Handymen are pricing your job' });
const words = 'Our handymen send their prices between jobs, usually the same day.';

// First, before any other test books `instant` or brings it prices.
test('with no handyman’s price yet: her one price, the handymen at work with no clock, and her own photos', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  // An hour past the fifteen minutes: nothing about the page depends on the window.
  await page.clock.setFixedTime(new Date('2026-10-07T11:00:30Z'));
  for (const [name, token, own] of [
    ['picks-07-no-offers', fixture.customerPage.instant.token, 0],
    ['picks-08-no-offers-her-photos', fixture.customerPage.unsure.token, 3],
  ] as const) {
    await page.goto(`/quote/${token}`);
    await expect(yourPrice(page)).toBeVisible();
    await expect(lobby(page)).toContainText(words);
    await expect(lobby(page).locator('.pk-review-frame img, .pk-review-frame video')).toHaveCount(own);
    await expect(
      page.getByRole('region', { name: 'Your price and the handymen’s' }).getByRole('timer'),
    ).toHaveCount(0);
    await expect(also(page)).toHaveCount(0);
    await centre(lobby(page));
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

test('her price booked at once, done within 7 days', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.instant.token}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Hi .+,$/);
  await expect(page.getByText('your price is ready')).toBeVisible();
  const header = page.locator('header').first();
  await expect(header).toContainText('Your quote from Handy');
  await expect(header).toContainText('Vetted local handymen');
  await expect(header).not.toContainText('Handy AI');
  await expect(page.getByRole('region', { name: 'Your price', exact: true })).toContainText(
    /All-in fixed price\. Just £\d+ to reserve today\./,
  );
  await expect(yourPrice(page)).toContainText('No visit needed · done within 7 days');
  // Handy AI's card where the welcome gift sat, and no gift beside her price.
  await expect(yourPrice(page)).toContainText('Priced your job · done by our vetted handymen');
  await expect(page.getByText('One extra job, free')).toHaveCount(0);
  await page.getByTestId('quote-total').scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01-instant-no-offers-yet');

  // The existing deposit and date flow, unchanged.
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Review and pay' });
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const booked = page.getByRole('region', { name: /^You’re booked/ });
  await expect(booked).toContainText('Done within 7 days');
  await expect(booked).toContainText('Your handyman confirms the day');
  await shot(page, info, 'picks-01b-instant-booked');
});

test('the same job sold fast-track: one price, and the handymen’s as a bonus under it', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.fastTrack.token}`);
  await expect(yourPrice(page)).toBeVisible();
  expect(await request.post('/__e2e/customer-picks/fastTrack/arrive').then((r) => r.text())).toContain('ok');
  await expect(also(page)).toBeVisible({ timeout: 15_000 });
  await expect(yourPrice(page)).toBeVisible();
  await also(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01c-fast-track-and-offers');
});

test('handymen’s prices arrive one by one beside her price, and booking one books him', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/quote/${fixture.customerPage.offers.token}`);
  const price = page.getByRole('region', { name: 'Your price', exact: true });
  await expect(yourPrice(page)).toBeVisible();
  await expect(lobby(page)).toBeVisible();
  const before = await yourPrice(page).textContent();
  await centre(lobby(page));
  await shot(page, info, 'picks-11-no-offers');

  const arrive = () => request.post('/__e2e/customer-picks/offers/arrive').then((r) => r.text());
  // Dev's, cheaper than hers: inline, with how it compares. The page reads again by itself.
  expect(await arrive()).toContain('ok');
  await expect(also(page)).toBeVisible({ timeout: 15_000 });
  const dev = also(page).locator('.pk-line');
  await expect(dev).toContainText('Dev');
  await expect(dev).toContainText('★ 4.9');
  await expect(dev).toContainText(/£\d+ less · Thu 22 · same guarantee/);
  await expect(also(page).getByRole('button', { name: 'Book Dev instead' })).toBeVisible();
  const oneHigh = (await also(page).boundingBox())!.height;
  await centre(also(page));
  await shot(page, info, 'picks-12-one-offer');

  // Joel's, dearer and later, then Tariq's: folded, the panel the same height, her price unmoved.
  expect(await arrive()).toContain('ok');
  await expect(also(page).getByRole('button', { name: /^1 more handyman priced it/ })).toBeVisible({
    timeout: 15_000,
  });
  expect(await arrive()).toContain('ok');
  await expect(also(page).getByRole('button', { name: /^2 more handymen priced it/ })).toBeVisible({
    timeout: 15_000,
  });
  await expect(also(page).locator('.pk-line')).toHaveCount(1);
  expect((await also(page).boundingBox())!.height).toBe(oneHigh);
  expect(await yourPrice(page).textContent()).toBe(before);
  await expect(lobby(page)).toHaveCount(0);
  await centre(also(page));
  await shot(page, info, 'picks-13-three-offers');

  // Every price: hers first and ticked, then each handyman on one line.
  await also(page)
    .getByRole('button', { name: /See all$/ })
    .tap();
  const sheet = page.getByRole('dialog', { name: 'Every price for your job' });
  await expect(sheet).toContainText('Same vetted handymen, same guarantee. Pick any.');
  await expect(sheet.getByRole('button', { name: 'Your price', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(sheet.getByRole('button', { name: /^Joel/ })).toContainText('★ New');
  await shot(page, info, 'picks-14-every-price');
  await sheet.getByRole('button', { name: 'Close' }).tap();

  // A picks page shows no "Price held till" pill on the bar, even at the foot of the page: the
  // line under the panel already says it.
  await page.evaluate(() =>
    (globalThis as unknown as { scrollTo(x: number, y: number): void }).scrollTo(0, 1e6),
  );
  await expect(bookBar(page)).toBeVisible();
  await expect(page.locator('.ex-nudge')).toHaveCount(0);

  // The headline, the deposit and the bar follow the pick.
  await also(page).scrollIntoViewIfNeeded();
  await expect(page.locator('header').first()).not.toContainText('Dev');
  await also(page).getByRole('button', { name: 'Book Dev instead' }).tap();
  await expect(price).toContainText('£194');
  await expect(price).toContainText(/Just £\d+ to reserve today\./);
  await expect(also(page).getByRole('list', { name: 'Dev’s days' })).toBeVisible();
  await expect(page.locator('header').first()).toContainText('Dev');
  await expect(bookBar(page)).toContainText(/£\d+ deposit today/);
  // Dev's day on this job in the fixture: fifteen days on from the fixture clock (7 Oct).
  await expect(bookBar(page)).toContainText('Thu 22 with Dev');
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
  const price = page.getByRole('region', { name: 'Your price', exact: true });
  await expect(price).toContainText('Handy’s guide for this job');
  // The guide is the handymen's band, on labour only: the materials in the price do not move.
  await expect(price).toContainText('£185 to £223');
  const lobby = page.getByRole('status', { name: 'Handymen are pricing your job' });
  await expect(lobby).toContainText('Our handymen send their prices between jobs, usually the same day.');
  await expect(
    page.getByRole('region', { name: 'How would you like it done?' }).getByRole('timer'),
  ).toHaveCount(0);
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
  await bookBar(page).getByRole('button', { name: 'Book Joel' }).tap();
  await page.getByRole('button', { name: /^Pay £\d+ deposit · book Joel/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
});
