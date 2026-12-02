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
    unsure: { token: string };
    noDays: { token: string };
    tiered: { token: string };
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
  // The lobby is motion by design, and the page's entrances run under it. On CI's WebKit, with the
  // page clock held, they run at a few frames a second for tens of seconds, so the page under the
  // lobby never holds still long enough to scroll to or tap. This test proves the words, the absent
  // clock and her photos, not the motion, so it reads the page as a customer who asked for reduced
  // motion does. The motion itself: "Express respects reduced motion" (iphone.spec.ts).
  await page.emulateMedia({ reducedMotion: 'reduce' });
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
  await expect(price.getByRole('button', { name: /^Handy’s fixed price, / })).toBeVisible();
  await expect(price.getByRole('heading', { name: 'How would you like it done?' })).toBeVisible();
  await expect(handymen(page).getByRole('button', { name: /^Handy’s fixed price, / })).toHaveAttribute(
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
  const booked = page.getByRole('region', { name: /^You’re booked/ });
  await expect(booked).toContainText('Handy’s fixed price');
  await expect(booked).toContainText('Done within 7 days');
  await expect(booked).toContainText('Your handyman confirms the day');
  await shot(page, info, 'picks-01b-instant-booked');
});

// The founder's ruling: Priority is a faster Handy's price, done within 48 hours with no day picked,
// and Review and pay asks for the early start before taking payment. Nothing is booked here, so the
// test after this one has the same quote to itself.
test('Handy’s price offers Priority within 48 hours beside the week, with a price each', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.tiered.token}`);
  const promises = page.getByRole('radiogroup', { name: 'Handy’s fixed price: how soon' });
  const week = promises.getByRole('radio', { name: /^Within 7 days/ });
  const sooner = promises.getByRole('radio', { name: /^Priority · within 48 hours/ });
  await expect(week).toBeChecked();
  await expect(bookBar(page)).toContainText('Within 7 days');
  await sooner.tap();
  await expect(sooner).toBeChecked();
  await expect(bookBar(page)).toContainText('Within 48 hours');
  await promises.scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01f-priority-card');

  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Review and pay' });
  const pay = review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ });
  await expect(review.getByRole('region', { name: 'Done within 48 hours' })).toBeVisible();
  await expect(pay).toBeDisabled();
  await review.getByRole('checkbox').check();
  await expect(pay).toBeEnabled();
  await shot(page, info, 'picks-01g-priority-review');
});

// A bug fixed: on a quote with date tiers the page sent Pick a Day without its day, and the
// booking refused it ("Those dates are no longer on offer").
test('Handy’s price on a quote with date tiers, booked on the Pick a Day day the sheet shows', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.tiered.token}`);
  await expect(handymen(page).getByRole('button', { name: /^Handy’s fixed price, / })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Review and pay' });
  const visit = review.getByRole('region', { name: 'Your visit' });
  // Safari's engine writes the en-GB day with a comma ("Sat, 10 Oct"); Chromium writes none.
  await expect(visit).toContainText(/\w{3},? \d{1,2} Oct/);
  const shown = /(\w{3}),? (\d{1,2}) Oct/.exec(await visit.innerText())!;
  await shot(page, info, 'picks-01d-tiered-review');
  const booking = page.waitForResponse(
    (r) => r.url().endsWith('/picks/instant') && r.request().method() === 'POST',
  );
  await review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  const answer = await booking;
  // The day she was shown is the day booked, at Pick a Day.
  expect(answer.request().postDataJSON()).toMatchObject({
    tier: 'pick_a_day',
    day: `2026-10-${shown[2]!.padStart(2, '0')}`,
  });
  expect(answer.status()).toBe(200);
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const booked = page.getByRole('region', { name: /^You’re booked/ });
  await expect(booked).toContainText('Handy’s fixed price');
  await shot(page, info, 'picks-01e-tiered-booked');
});

test('the same job sold fast-track: the fast-track price, and waiting saves', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.fastTrack.token}`);
  const fast = handymen(page).getByRole('button', { name: /^Handy’s fixed price, / });
  await expect(fast).toBeVisible();
  await expect(fast).toContainText('Vetted local handymen');
  expect(await request.post('/__e2e/customer-picks/fastTrack/arrive').then((r) => r.text())).toContain('ok');
  await expect(handymen(page).locator('.pk-pick')).toHaveCount(3, { timeout: 15_000 });
  // The handymen's prices sit in one panel under the instant price's card. It carries no printed heading
  // (the quote page since #279): its name is the panel's own, read by a screen reader.
  await expect(handymen(page).getByRole('list', { name: 'Prices from the Handy team' })).toBeVisible();
  await handymen(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01c-fast-track-and-offers');
});

test('named offers arrive, and booking the picked handyman books him', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.offers.token}`);
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price.getByRole('button', { name: /^Handy’s fixed price, / })).toBeVisible();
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
  expect(names).toEqual(['Handy’s fixed price', 'Joel', 'Dev']);
  const joel = handymen(page).getByRole('button', { name: /^Joel/ });
  // His name line carries his stars; a new handyman's read "★ New", with no chip.
  await expect(joel).toContainText('★ New');
  await expect(joel).not.toContainText('New to Handy');
  await expect(joel).not.toContainText('ID-checked');
  // No vetting line is printed in the handymen's list any more (the quote page since #279).
  await expect(handymen(page)).not.toContainText('ID-checked');
  const dev = handymen(page).getByRole('button', { name: /^Dev/ });
  await expect(dev).toContainText('★ 4.9');
  await expect(dev).not.toContainText(' mi');
  await handymen(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-02-instant-and-offers');

  // A picks page shows no "Price held till" pill on the bar, even at the foot of the page (the quote
  // page since #279: the price card already says the price is locked).
  await page.evaluate(() =>
    (globalThis as unknown as { scrollTo(x: number, y: number): void }).scrollTo(0, 1e6),
  );
  await expect(bookBar(page)).toBeVisible();
  await expect(page.locator('.ex-nudge')).toHaveCount(0);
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
  // Dev's day on this job in the fixture: fifteen days on from the fixture clock (7 Oct).
  await expect(bookBar(page)).toContainText('Thu 22 with Dev');
  await expect(page.getByRole('heading', { name: /Dev does your job/ })).toBeAttached();
  await shot(page, info, 'picks-03-dev-selected');

  await bookBar(page).getByRole('button', { name: 'Book Dev' }).tap();
  // The job's enquiry gave only its postcode: his Review and pay asks for the door and town first,
  // and offers no way to pay until they are on record.
  const review = page.getByRole('dialog', { name: 'Review and pay' });
  const where = review.getByRole('form', { name: 'Where’s the job?' });
  const payDev = review.getByRole('button', { name: /^Pay £\d+ deposit · book Dev/ });
  await expect(where.getByLabel('Postcode')).toHaveValue('NG9 1AA');
  await expect(payDev).toHaveCount(0);
  await where.getByLabel('Address line 1').fill('7 Fiction Row');
  await where.getByLabel('Town or city').fill('Beeston');
  await shot(page, info, 'picks-03b-dev-address');
  await review.getByRole('button', { name: 'Save address' }).tap();
  await payDev.tap();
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
  // The guide is the handymen's band, on labour only: the materials in the price do not move.
  await expect(price).toContainText('£185 to £223');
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
  await bookBar(page).getByRole('button', { name: 'Book Joel' }).tap();
  await page.getByRole('button', { name: /^Pay £\d+ deposit · book Joel/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
});

test('Handy’s price with no day on any diary: no week promised, no dead end, a message instead', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.noDays.token}`);
  const ai = handymen(page).getByRole('button', { name: /^Handy’s fixed price, / });
  await expect(ai).toContainText('No dates online yet: message us to book');
  // The phone's next seven days are never offered as the diary's: nothing promises a week.
  await expect(page.getByText(/within 7 days/i)).toHaveCount(0);
  await expect(
    page.getByRole('status').filter({ hasText: 'We have no dates to show online just now.' }),
  ).toBeVisible();
  // Book would open a picker with nothing in it: the bar's next step is a message instead.
  await expect(bookBar(page)).toContainText('No dates yet');
  await expect(bookBar(page).getByRole('button', { name: /^(Book|Pick a day)/ })).toHaveCount(0);
  await expect(bookBar(page).getByRole('link', { name: 'Message us' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/\d+\?text=.*no%20dates%20online/,
  );
  await shot(page, info, 'picks-11-instant-no-days');
});
