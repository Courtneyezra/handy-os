import { devices, test, expect, type Page, type TestInfo } from '@playwright/test';
import { openBeforeItGoes, timeEveryLine } from './quote-tape';

interface Journey {
  token: string | null;
  linkSent: boolean;
  queued: Array<{ type: string; payload: { kind?: string } }>;
}

async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}
async function person(page: Page, name: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
}

// Generated single-pixel PNG: no customer photograph or external image host.
const photo = {
  name: 'synthetic.png',
  mimeType: 'image/png',
  buffer: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  ),
};

// One job, one handyman, from the offer the matcher made him to the balance paid: nothing seeded past the
// offer. He moves through his app by its tabs and links; the customer is on her own phone.
// Customer picks (21 Nov 2026) retired the offer this journey taps: it is being ported to the Feed.
test.fixme(true, 'Customer picks: port the offer step to a Feed claim');
test('handyman sets his days, accepts an offer, the customer books Flex, and he finishes the job', async ({
  page,
  request,
  browser,
  baseURL,
}, info) => {
  // Both customer payments arrive on another phone; allow two full live-refresh intervals.
  test.setTimeout(150_000);
  const journeyState = async () => (await (await request.get('/__e2e/journey')).json()) as Journey;
  // The descriptor's browser type is a launch choice, not a context option.
  const phone = { ...devices['iPhone 15'], defaultBrowserType: undefined };
  const her = await (await browser.newContext({ ...phone, baseURL })).newPage();
  const tab = (name: string) =>
    // A tab's name ends with its label; a count of what needs him comes first.
    page.getByRole('navigation').getByRole('link', { name: new RegExp(`(^|\\s)${name}$`) });
  await person(page, 'journey');

  // His own working days, from Me: an 08:00 to 17:00 day sells afternoons too.
  await page.goto('/work');
  // The top bar is Handy's: the mark and the word, and nothing else. No account button, no calendar.
  await expect(page.getByRole('banner').getByText('Handy', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Your account/ })).toHaveCount(0);
  await expect(page.getByRole('banner').getByRole('link')).toHaveCount(0);
  await tab('Me').tap();
  await page.getByRole('link', { name: 'My working days' }).tap();
  await expect(page.getByRole('heading', { name: 'My working days' })).toBeVisible();
  // One calendar of weekdays. His working days are full; a tap moves a day on, and it saves itself.
  const calendar = page.getByRole('list', { name: 'Calendar' });
  await expect(calendar.getByRole('listitem')).toHaveCount(20);
  await expect(calendar.getByRole('button', { name: /, full day/ }).first()).toBeVisible();
  await shot(page, info, 'journey-01-my-working-days');
  // The last day shown, four weeks out: a full day becomes a morning.
  const last = calendar.getByRole('button').last();
  await expect(last).toHaveAccessibleName(/, full day$/);
  await last.tap();
  await expect(last).toHaveAccessibleName(/, morning$/);
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await shot(page, info, 'journey-02-day-changed');

  // The offer, as the matcher made it, with the days that suit his route.
  await tab('Work').tap();
  await page
    .getByRole('region', { name: 'New offers' })
    .getByRole('link', { name: /Rehang the back door/ })
    .tap();
  const offer = page.getByRole('region', { name: 'New job offer' });
  await expect(offer).toBeVisible();
  // The fixed offer screen: his pay as the heading, the three tiles (day, time, where) and Accept
  // docked, all in the viewport together, with no page scroll.
  await expect(offer.getByRole('heading', { level: 1 })).toBeInViewport();
  const tiles = offer.getByRole('list', { name: 'When and where' });
  await expect(tiles.getByRole('listitem')).toHaveCount(3);
  await expect(tiles).toBeInViewport();
  await expect(tiles.getByText('Best for route')).toBeInViewport();
  await expect(tiles.getByText('on site')).toBeInViewport();
  await expect(offer).not.toContainText('/hr');
  await expect(page.getByRole('button', { name: 'Accept job' })).toBeInViewport();
  // The customer's video plays muted, with a speaker at its bottom right. One tap is sound on for
  // every video in the app, until he taps it off.
  const offerVideo = offer.locator('video[aria-label="Video 1 of 1"]');
  await expect(offerVideo).toHaveJSProperty('muted', true);
  await expect(offer.getByRole('button', { name: 'Turn sound on' })).toBeVisible();
  await shot(page, info, 'journey-03-offer');
  await offer.getByRole('button', { name: 'Turn sound on' }).tap();
  await expect(offerVideo).toHaveJSProperty('muted', false);
  await expect(offer.getByRole('button', { name: 'Turn sound off' })).toHaveAttribute('aria-pressed', 'true');
  // Decline asks why, optionally; he changes his mind and keeps the offer.
  await page.getByRole('button', { name: 'Decline', exact: true }).tap();
  const why = page.getByRole('group', { name: 'Why not?' });
  await expect(why).toContainText('It never counts against you.');
  await expect(why.getByRole('button', { name: 'Too far' })).toBeVisible();
  await shot(page, info, 'journey-03b-decline-reasons');
  await why.getByRole('button', { name: 'Keep the offer' }).tap();
  await page.getByRole('button', { name: 'Accept job' }).tap();
  // The job is his: announced, and pinned above the quote he checks next.
  await expect(page.getByRole('status')).toContainText('Job accepted: Rehang the back door');
  await expect(page.getByRole('group', { name: 'Job accepted' })).toContainText('Rehang the back door');
  await shot(page, info, 'journey-04-accepted');

  // His check of the quote: her video is there, still with sound. He sets each line's time on the
  // tape (two hours, half an hour), and it goes straight to the customer.
  await expect(page.getByRole('button', { name: 'Turn sound off' })).toBeVisible();
  await timeEveryLine(page, [8, 2]);
  const sheet = await openBeforeItGoes(page);
  // He has her video to go on, so there are no assumptions for him to tick: it can go as it stands.
  await expect(sheet.getByRole('region', { name: 'Assumptions to confirm' })).toHaveCount(0);
  await sheet.getByRole('button', { name: /^Send to / }).tap();
  await expect(page.getByText('Approved. The customer has the link.')).toBeVisible();
  await expect(page).toHaveURL('/work');
  await shot(page, info, 'journey-05-quote-sent');

  // She was sent the link. Her first open asks for fresh route days, and the worker suggests them.
  const sent = await journeyState();
  expect(sent.token).toBeTruthy();
  expect(sent.linkSent).toBe(true);
  await her.goto(`/quote/${sent.token}`);
  const herBar = her.getByRole('region', { name: 'Book and pay' });
  await expect(herBar).toBeVisible();
  const refresh = await (await request.post('/__e2e/journey/refresh-flex')).json();
  expect(refresh, JSON.stringify({ refresh, queued: (await journeyState()).queued })).toMatchObject({
    refreshed: 1,
  });

  // The open page reads the fresh days as soon as they are there, and the nearest nearby one becomes
  // her day, since she has not chosen another. She books it and pays the deposit, which holds the
  // route's pick.
  const strip = her.getByRole('list', { name: 'Pick a day' });
  await expect(strip.locator('button[data-nearby="true"][aria-pressed="true"]')).toHaveCount(1);
  await shot(her, info, 'journey-06-customer-flex');
  await herBar.getByRole('button', { name: /^Book/ }).tap();
  const herSheet = her.getByRole('dialog', { name: 'Book your visit' });
  await expect(
    herSheet.getByText(/^By paying, you ask us to start within your 14-day cancellation period/),
  ).toBeVisible();
  await herSheet.getByRole('button', { name: /^Book and pay £\d+(\.\d\d)?$/ }).tap();
  await her.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const herBooked = her.getByRole('dialog', { name: /^You’re booked/ });
  await expect(herBooked).toBeVisible();
  await herBooked.getByRole('button', { name: 'See my booking' }).tap();
  await expect(her.getByRole('region', { name: 'Your booking' })).toBeVisible();
  await shot(her, info, 'journey-07-customer-booked');

  // He is told, and the job is in his diary and on his day.
  const booked = await journeyState();
  expect(booked.queued.some((row) => row.type === 'handyman.notify' && row.payload.kind === 'booked')).toBe(
    true,
  );
  await tab('Today').tap();
  await expect(page.getByText('Rehang the back door').first()).toBeVisible();
  // The day bar, 8am to 6pm, holds the job at its time; the pay meter is gone.
  await expect(page.getByRole('img', { name: /^Your day from 8am to 6pm; work / })).toBeVisible();
  await expect(page.getByRole('meter')).toHaveCount(0);
  await shot(page, info, 'journey-08-day');
  // His diary on Me shows the booked day; the first tap on it shows the job under the grid.
  await tab('Me').tap();
  const diary = page.getByRole('region', { name: 'My diary' });
  const bookedDay = diary.getByRole('button', { name: /: 1 booked/ });
  await expect(bookedDay).toBeVisible();
  await bookedDay.tap();
  await expect(diary).toContainText('Rehang the back door');
  await expect(diary.getByRole('alert')).toHaveCount(0);
  await shot(page, info, 'journey-08b-diary');
  await tab('Work').tap();
  await page.getByRole('tab', { name: /^Booked/ }).tap();
  const bookedJob = page
    .getByRole('region', { name: /Booked/ })
    .getByRole('link', { name: /Rehang the back door/ });
  // Work may still have its cached pre-payment view until its 30-second refresh.
  await expect(bookedJob).toBeVisible({ timeout: 45_000 });
  await shot(page, info, 'journey-09-work-booked');

  // The day: on his way, arrived, before and after photos, signed off.
  await bookedJob.tap();
  // His job page's video opens with the sound he chose on the offer; he turns it off there.
  await page.getByRole('button', { name: /^Enlarge video 1 from the customer$/ }).tap();
  const viewer = page.getByRole('dialog', { name: 'Video 1 from the customer' });
  const viewerVideo = viewer.locator('video');
  await expect(viewerVideo).toHaveJSProperty('muted', false);
  await viewer.getByRole('button', { name: 'Turn sound off' }).tap();
  await expect(viewerVideo).toHaveJSProperty('muted', true);
  await shot(page, info, 'journey-09b-job-video');
  await viewer.getByRole('button', { name: 'Close' }).tap();
  await page.getByRole('button', { name: "I'm on my way" }).tap();
  await page.getByRole('button', { name: "I'm here" }).tap();
  await shot(page, info, 'journey-10-arrived');
  const before = page.getByLabel(/^Before photo for/);
  await expect(before.first()).toBeVisible();
  for (let index = 0; index < (await before.count()); index++) await before.nth(index).setInputFiles(photo);
  const after = page.getByLabel(/^After photo for/);
  await expect(after.first()).toBeVisible();
  for (let index = 0; index < (await after.count()); index++) await after.nth(index).setInputFiles(photo);
  const done = page.getByLabel('I confirm the work is complete');
  await done.locator('..').tap();
  await expect(done).toBeChecked();
  await page.getByRole('button', { name: 'Finish job' }).tap();
  await expect(
    page.getByText('You have signed off. Waiting for the customer to confirm the work.'),
  ).toBeVisible();
  await shot(page, info, 'journey-11-finished');

  // She confirms; the real API presents the balance, and she pays it.
  await her.goto(`/quote/${sent.token}`);
  await her.getByRole('button', { name: 'I confirm the work is complete' }).tap();
  await her.getByRole('link', { name: /Pay.*balance/ }).tap();
  await her.getByRole('button', { name: 'Pay with fake provider' }).tap();
  // Paid, she comes back to her own quote page, as from the deposit.
  // The fake provider's form returns to the path it was given.
  await expect(her).toHaveURL(new RegExp(`/quote/${sent.token}\\?paid=1$`));
  // Back from the balance she sees the job, not the booked screen again.
  await expect(her.getByRole('dialog')).toHaveCount(0);
  await expect(her.getByText('Nothing left to pay.')).toBeVisible();
  await shot(her, info, 'journey-12-balance-paid');

  // His record of it: the job is done and his pay for it is on its way.
  // Work is in tabs now: work awaiting sign-off is under Waiting, finished work under Booked.
  await tab('Work').tap();
  const finished = page
    .getByRole('region', { name: /Done · being paid|Finished work/ })
    .getByRole('link', { name: /Rehang the back door/ });
  await expect(async () => {
    await page.getByRole('tab', { name: /^Waiting/ }).tap();
    if (!(await finished.isVisible())) await page.getByRole('tab', { name: /^Booked/ }).tap();
    await expect(finished).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
  await shot(page, info, 'journey-13-work-done');
  await her.context().close();
});
