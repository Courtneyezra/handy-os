import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * The customer's side of the picks model on the quote page, on an iPhone: the one instant price booked
 * on her day as the first available handyman, and a job with only a guide, which nobody can book.
 * The booking and the deposit are the real checkout and webhook. `HANDY_E2E_SHOTS=<dir>` also writes
 * each screenshot there.
 */
interface Fixture {
  customerPage: {
    instant: { token: string };
    fastTrack: { token: string };
    postcodeOnly: { token: string };
    guide: { token: string };
    unsure: { token: string };
    noDays: { token: string };
    tiered: { token: string };
    tieredUrgent: { token: string };
    tieredToday: { token: string };
    tieredWays: { token: string };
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
/** The fixture API keeps its own clock; the page's is held at it. */
const fixtureClock = (page: Page) => page.clock.setFixedTime(new Date('2026-10-07T10:00:30Z'));
const bookBar = (page: Page) => page.getByRole('region', { name: 'Book and pay' });
const price = (page: Page) => page.getByRole('region', { name: 'Your price' }).first();
const dayStrip = (page: Page) => page.getByRole('list', { name: 'Pick a day' });
/** The removed cards, their names and any naming of AI: nowhere on the page. */
/** The request to start inside the cancellation period, which a visit inside it waits for. */
const earlyStartTick = (within: Locator) => within.getByRole('checkbox', { name: /cancellation period/ });
const noPriceCard = (page: Page) =>
  expect(page.locator('body')).not.toContainText(
    /How would you like it done|Handy’s (fixed price|price|guide)|Handy AI|handymen are pricing|prices are coming/i,
  );

test('her own photos sit under the job list, and a tap opens one full size', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.unsure.token}`);
  const strip = page.getByRole('region', { name: 'Your photos' });
  await expect(strip.getByRole('button')).toHaveCount(4);
  await strip.scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-09-your-photos');
  await strip.getByRole('button', { name: 'Photo 1 of 4, view full size' }).tap();
  await expect(page.getByRole('dialog', { name: 'Photo 1 of 4' })).toBeVisible();
  await shot(page, info, 'picks-10-your-photo-full-size');
});

// The founder's ruling of 3 December 2026: the earlier quote page style, with no price card and no
// card about waiting for handymen's quotes, and the videos kept.
test('the instant price booked on a day she picks from the strip', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.instant.token}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(price(page)).toContainText('your quote');
  const second = dayStrip(page).getByRole('button').nth(1);
  await second.tap();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await noPriceCard(page);
  await price(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01-instant');

  // The existing deposit and date flow, with the request to start early: her day is inside her
  // cancellation period.
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Book your visit' });
  await expect(review).toBeVisible();
  await earlyStartTick(review).check();
  await review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  // Paying books the day to the handyman whose diary held it, Dev, the nearest on the page's cast:
  // the booked screen names him and the day, with no handyman still to confirm.
  const booked = page.getByRole('dialog', { name: /^You’re booked/ });
  await expect(booked).toContainText('Dev is coming');
  await expect(booked).toContainText(/Booked for \w{3},? \d{1,2} Oct/);
  await expect(booked).not.toContainText('We confirm your handyman');
  await expect(booked).not.toContainText(/Handy’s (fixed )?price|within 7 days/i);
  await shot(page, info, 'picks-01b-instant-booked');
});

// The founder's ruling: Priority on the instant price is done within 48 hours with no day picked,
// and the sheet asks for the early start before taking payment. Nothing is booked here, so the
// test after this one has the same quote to itself.
test('the sheet offers Priority within 48 hours with its price and no day', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.tiered.token}`);
  await bookBar(page).getByRole('button', { name: 'Change' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  const sooner = sheet.getByRole('button', { name: /^Priority · within 48 hours/ });
  await expect(sooner).toContainText(/£\d+/);
  await sooner.tap();
  await expect(sooner).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.getByRole('region', { name: 'Your visit' })).toContainText('Within 48 hours');
  await sooner.scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01f-priority-row');
  // A press before the tick moves to it and says what is missing.
  await sheet.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  await expect(sheet.getByText('Tick the box to book Priority.')).toBeVisible();
  await expect(sheet.getByRole('checkbox')).toBeFocused();
  await expect(sheet.getByRole('checkbox')).toBeInViewport();
  await shot(page, info, 'picks-01g-priority-tick');
  await sheet.getByRole('checkbox').check();
  await expect(sheet.getByText('Tick the box to book Priority.')).toHaveCount(0);
});

// A bug fixed: on a quote nobody holds whose urgent window held only Priority days, the yellow
// button read "Pick a day" and its press did nothing.
test('a window with only Priority days offers later ones, and the sheet gets there', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.tieredUrgent.token}`);
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  await expect(sheet).toBeVisible();
  await noPriceCard(page);
  const note = sheet.getByRole('group', { name: 'The dates we looked for' });
  const later = sheet.getByRole('button', { name: 'Later dates', exact: true }).or(note.getByRole('button'));
  await expect(later.first()).toBeVisible();
  await shot(page, info, 'picks-11-urgent-open');
  await later.first().tap();
  // The days that came free are chosen from at once: the visit takes the soonest of them.
  await expect(sheet.getByRole('region', { name: 'Your visit' })).toContainText(/\w{3},? \d{1,2} Oct/);
  await shot(page, info, 'picks-11c-urgent-widened');
  await sheet.getByRole('button', { name: 'Change the day' }).tap();
  await expect(note).toContainText('We looked for dates this week.');
  await expect(sheet.getByRole('list', { name: 'Dates and prices' })).toBeVisible();
  await shot(page, info, 'picks-11d-urgent-days');
});

// A bug fixed: on a quote with date tiers the page sent Pick a Day without its day, and the
// booking refused it ("Those dates are no longer on offer").
test('the instant price on a quote with date tiers, booked on the Pick a Day day the sheet shows', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.tiered.token}`);
  await expect(dayStrip(page)).toBeVisible();
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Book your visit' });
  const visit = review.getByRole('region', { name: 'Your visit' });
  // Safari's engine writes the en-GB day with a comma ("Sat, 10 Oct"); Chromium writes none.
  await expect(visit).toContainText(/\w{3},? \d{1,2} Oct/);
  const shown = /(\w{3}),? (\d{1,2}) Oct/.exec(await visit.innerText())!;
  await shot(page, info, 'picks-01d-tiered-review');
  // Her day is inside her cancellation period: a press before the tick moves to it and says so.
  const pay = review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ });
  await pay.tap();
  await expect(review.getByText('Tick the box to book your visit.')).toBeVisible();
  await expect(earlyStartTick(review)).toBeFocused();
  await expect(earlyStartTick(review)).toBeInViewport();
  await shot(page, info, 'picks-01d2-tiered-tick');
  await earlyStartTick(review).check();
  await expect(review.getByText('Tick the box to book your visit.')).toHaveCount(0);
  const booking = page.waitForResponse(
    (r) => r.url().endsWith('/picks/instant') && r.request().method() === 'POST',
  );
  await pay.tap();
  const answer = await booking;
  // The day she was shown is the day booked, at Pick a Day, with her request to start early.
  expect(answer.request().postDataJSON()).toMatchObject({
    tier: 'pick_a_day',
    day: `2026-10-${shown[2]!.padStart(2, '0')}`,
    startWithinCancellationPeriod: true,
  });
  expect(answer.status()).toBe(200);
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const booked = page.getByRole('dialog', { name: /^You’re booked/ });
  await expect(booked).toContainText('Dev is coming');
  await expect(booked).toContainText(new RegExp(`Booked for \\w{3},? ${shown[2]} Oct`));
  await shot(page, info, 'picks-01e-tiered-booked');
});

// The captain's ask: a same-day visit when a handyman has room. At 11am the quote's three lines still
// fit this afternoon, so today leads the day strip at Priority's price, and paying books it.
test('today is sold at Priority’s price while a handyman can still come, and paying books it', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.tieredToday.token}`);
  // Safari's engine writes the en-GB day with a comma ("Wed, 7 Oct"); Chromium writes none.
  await expect(page.getByText(/^Earliest: today, Wed,? 7 Oct/)).toBeVisible();
  const today = dayStrip(page).getByRole('button', { name: /^Today, Wed,? 7 Oct, £\d+/ });
  await today.tap();
  await expect(today).toHaveAttribute('aria-pressed', 'true');
  await expect(bookBar(page)).toContainText('Today · afternoon');
  await shot(page, info, 'picks-01h-today-strip');

  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  await expect(sheet.getByRole('region', { name: 'Your visit' })).toContainText(
    /Today, Wed,? 7 Oct · afternoon, 2pm to 6pm/,
  );
  await expect(sheet.getByRole('button', { name: /^Today · afternoon, 2pm to 6pm/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Paying waits for the request to start early, as Priority's does.
  const pay = sheet.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ });
  await pay.tap();
  await expect(sheet.getByText('Tick the box to book today.')).toBeVisible();
  await expect(sheet.getByRole('checkbox')).toBeFocused();
  await shot(page, info, 'picks-01i-today-review');
  await sheet.getByRole('checkbox').check();
  await expect(sheet.getByText('Tick the box to book today.')).toHaveCount(0);
  const booking = page.waitForResponse(
    (r) => r.url().endsWith('/picks/instant') && r.request().method() === 'POST',
  );
  await pay.tap();
  const answer = await booking;
  expect(answer.request().postDataJSON()).toMatchObject({
    tier: 'priority',
    day: '2026-10-07',
    slot: 'pm',
    startWithinCancellationPeriod: true,
  });
  expect(answer.status()).toBe(200);
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const booked = page.getByRole('dialog', { name: /^You’re booked/ });
  await expect(booked).toContainText(/Booked for Wed,? 7 Oct/);
  // Today is already inside the 24 hours a free move needs.
  await expect(booked).not.toContainText('Move it free');
  await shot(page, info, 'picks-01j-today-booked');
});

// Intent: on Handy's instant price the price card offers its ways to book, the extras sit above Book,
// and each way's price rises with an extra as its tap books it (the approved quote page plan, piece 3).
test('the three ways on the instant price take an extra added before Book', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.tieredWays.token}`);
  const ways = page.getByRole('radiogroup', { name: 'How would you like to book?' });
  await expect(ways.getByRole('radio').first()).toBeVisible();
  const radios = ways.getByRole('radio');
  const figures = async () =>
    (await radios.allTextContents()).map((text) => Number(/£(\d+(?:\.\d\d)?)/.exec(text)?.[1]));
  const before = await figures();
  // Handy's price on this quote offers all three ways, Let us pick among them.
  await expect(radios).toHaveCount(3);
  const names = (await radios.allTextContents()).map(
    (text) => /^(?:Recommended)?(Let us pick|Pick a day|Priority)/.exec(text)?.[1],
  );
  expect(names).toEqual(['Let us pick', 'Pick a day', 'Priority']);
  await expect(dayStrip(page)).toBeVisible();
  await ways.scrollIntoViewIfNeeded();
  await shot(page, info, 'ways-instant-01-arrival');
  await page.getByRole('button', { name: 'Add Guaranteed 2-hour arrival window' }).tap();
  // The ways not chosen rise by the extra. Pick a day, chosen on arrival, is the total itself, and
  // can rise by more where the extra takes the total past a £50 step it had been dropped to.
  let chosenAt = -1;
  for (let i = 0; i < before.length; i += 1)
    if ((await radios.nth(i).getAttribute('aria-checked')) === 'true') chosenAt = i;
  expect(chosenAt).toBeGreaterThanOrEqual(0);
  await expect
    .poll(async () => (await figures()).map((amount, i) => (i === chosenAt ? 0 : amount)))
    .toEqual(before.map((amount, i) => (i === chosenAt ? 0 : amount + 15)));
  const total = Number(
    ((await page.getByTestId('quote-total').first().textContent()) ?? '').replace(/[^\d.]/g, ''),
  );
  expect((await figures())[chosenAt]).toBe(total);
  await shot(page, info, 'ways-instant-02-extra-added');
  // Let us pick names no day, so the strip of days is not offered under it.
  await radios.filter({ hasText: 'Let us pick' }).tap();
  await expect(dayStrip(page)).toHaveCount(0);
});

test('the same job sold fast-track reads its premium back on the booking sheet', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.fastTrack.token}`);
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Book your visit' });
  await review.getByText('What you are paying for').tap();
  await expect(review).toContainText('Fast-track booking');
  await review.getByText('Fast-track booking').scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-01c-fast-track');
});

// Intent: payment needs only a full postcode, and the booked page asks for the address first.
test('a job whose enquiry gave only its postcode is paid for, then asks for the address', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.postcodeOnly.token}`);
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const review = page.getByRole('dialog', { name: 'Book your visit' });
  await expect(review.getByRole('form', { name: 'Where’s the job?' })).toHaveCount(0);
  await earlyStartTick(review).check();
  await review.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const booked = page.getByRole('dialog', { name: /^You’re booked/ });
  await expect(booked).toContainText('Dev is coming');
  const where = booked.getByRole('form', { name: 'One thing left: where’s the job?' });
  await where.getByRole('button', { name: 'Enter address by hand' }).tap();
  await expect(where.getByLabel('Postcode')).toHaveValue('NG9 1AA');
  await where.getByLabel('Address line 1').fill('7 Fiction Row');
  await where.getByLabel('Town or city').fill('Beeston');
  await where.scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-03b-address');
  await where.getByRole('button', { name: 'Save address' }).tap();
  await expect(booked.getByText('Thanks, we have your address.')).toBeVisible();
  await shot(page, info, 'picks-04-booked');
});

// Intent: with one AI price, a guide is never waiting on anybody's price.
test('a job with only a guide offers nothing to book and promises no prices', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.guide.token}`);
  await expect(price(page)).toContainText('Guide price for this job');
  // The guide is a band on the labour only: the materials in the price do not move.
  await expect(price(page)).toContainText('£185 to £223');
  await noPriceCard(page);
  await expect(page.getByRole('button', { name: /^Book/ })).toHaveCount(0);
  await price(page).scrollIntoViewIfNeeded();
  await shot(page, info, 'picks-05-guide');
});

test('the instant price with no day on any diary: no dead end, a message instead', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.customerPage.noDays.token}`);
  await expect(
    page.getByRole('status').filter({ hasText: 'We have no dates to show online just now.' }),
  ).toBeVisible();
  await expect(page.getByText(/within 7 days/i)).toHaveCount(0);
  await expect(dayStrip(page)).toHaveCount(0);
  // Book would open a picker with nothing in it: the bar's next step is a message instead.
  await expect(bookBar(page)).toContainText('No dates yet');
  await expect(bookBar(page).getByRole('button', { name: /^(Book|Pick a day)/ })).toHaveCount(0);
  await expect(bookBar(page).getByRole('link', { name: 'Message us' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/\d+\?text=.*no%20dates%20online/,
  );
  await shot(page, info, 'picks-11-instant-no-days');
});
