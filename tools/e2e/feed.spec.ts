/**
 * The handymen's Feed on an iPhone: he times a job blind on the tape and it reveals in place, he
 * reacts and comments, times a job of several parts one part at a time, and finds a tip useful. Then
 * Ben posts a tip and takes a post down, and the handyman's Feed follows.
 *
 * The second test plays customer picks on the same Feed, as a handyman of its own (picks-fixtures.ts).
 * A job he can price or claim is the job card: the picture fills it, he swipes from page one through a
 * slide for each part, timing each on the tape, then sets his price and day on a slide of their own,
 * and the last slide checks and sends (a paid job goes from its parts straight to the last slide).
 * He puts himself forward on a job open for offers, claims two paid jobs and drops them (from the card
 * and from the job's page), and is told why the customer picked someone else. Everything is the real
 * code on the fixture server; the one step the UI cannot make, the customer's pick, goes through the
 * loopback door `/__e2e/picks/pick`, which calls the real price-page route.
 *
 * The posts are invented (feed-fixtures.ts, picks-fixtures.ts). The first test signs in as the preview
 * handyman, whose Feed no other spec plays.
 */
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { PicksFixtures } from './picks-fixtures';

async function signInAs(page: Page, name: 'handyman' | 'operator' | 'picks', to: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
  await page.goto(to);
}
async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}
const postOf = (page: Page, title: string) => page.getByRole('article', { name: title });

/** Set the tape he is looking at: a quarter of an hour a press from nothing, then let go. */
async function setTape(page: Page, title: string, part: string, quarters: number) {
  const slider = postOf(page, title).getByRole('slider', { name: `Time for ${part}` });
  await expect(slider).toHaveAttribute('aria-valuetext', 'Not set');
  await slider.focus();
  for (let press = 0; press < quarters; press += 1) await slider.press('ArrowRight');
  await slider.press('Enter');
}

test('a handyman plays the Feed, and Ben posts to it and takes a post down', async ({ page }, info) => {
  await signInAs(page, 'handyman', '/');
  // The Feed is where he lands, and the first tab.
  await expect(page).toHaveURL('/feed');
  const tabs = page.getByRole('navigation', { name: 'Your app' });
  // A tab may carry a count before its name ("1Work"), depending on what the fixture holds by now.
  await expect(tabs.getByRole('link')).toHaveText([
    /^\d*Feed/,
    /^\d*Work/,
    /^\d*Today/,
    /^\d*Messages/,
    /^\d*Me/,
  ]);
  await expect(page).toHaveURL('/feed');

  // The newest job, blind: a count of comments, no comment, no reactions, no real time.
  const tap = postOf(page, 'Fix a dripping kitchen mixer tap');
  await expect(tap).toBeVisible();
  await expect(tap.getByLabel('2 comments, shown once you set a time')).toBeVisible();
  await expect(tap.getByRole('button', { name: 'Spot on' })).toHaveCount(0);
  await expect(tap.getByRole('status')).toHaveCount(0);
  // One post fills the screen between the top bar and the tabs.
  const box = (await tap.boundingBox())!;
  const bar = (await tabs.boundingBox())!;
  expect(Math.abs(box.y + box.height - bar.y)).toBeLessThanOrEqual(1);
  await shot(page, info, 'feed-01-blind');

  // He drags the tape to an hour and lets go: that is his time, and at once the job is a post.
  const tape = tap.getByRole('slider');
  const strip = (await tape.boundingBox())!;
  const y = strip.y + strip.height / 2;
  await page.mouse.move(strip.x + 300, y);
  await page.mouse.down();
  // Sixteen pixels a quarter of an hour.
  await page.mouse.move(strip.x + 300 - 64, y, { steps: 8 });
  await expect(tape).toHaveAttribute('aria-valuetext', '1h');
  await page.mouse.up();
  await expect(tap.getByRole('status')).toHaveText('You said 1h. It took 50 min.');
  // The tape is gone: one figure says how far over he was, with the reactions beside the talk.
  await expect(tap.getByRole('slider')).toHaveCount(0);
  await expect(tap.locator('.hf-result')).toHaveText('+10 minit took 50 min');
  await expect(tap.getByRole('button', { name: 'Spot on' })).toHaveText(/2$/);
  await shot(page, info, 'feed-02-revealed');

  await tap.getByRole('button', { name: 'Spot on' }).tap();
  await expect(tap.getByRole('button', { name: 'Spot on' })).toHaveAttribute('aria-pressed', 'true');
  await expect(tap.getByRole('button', { name: 'Spot on' })).toHaveText(/3$/);

  // The comments, with what each of them said, and his own.
  await tap.getByRole('button', { name: 'Open comments' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Comments' });
  await expect(sheet.getByText('· said 2h')).toBeVisible();
  await sheet.getByRole('textbox', { name: 'Add a comment' }).fill('Had one like this last week.');
  await sheet.getByRole('button', { name: 'Post' }).tap();
  await expect(sheet.getByText('Had one like this last week.')).toBeVisible();
  await expect(sheet.getByText('· said 1h')).toBeVisible();
  await shot(page, info, 'feed-03-comments');
  await sheet.getByRole('button', { name: 'Close comments' }).tap();
  await expect(tap.getByText('View all 3 comments')).toBeVisible();

  // A job of three parts: each on the same tape in turn, the real time against all of it.
  const bathroom = postOf(page, 'Bathroom odd jobs');
  await bathroom.scrollIntoViewIfNeeded();
  await setTape(
    page,
    'Bathroom odd jobs',
    'Rake out and regrout the tiled shower wall, treating the mould first',
    8,
  );
  await setTape(page, 'Bathroom odd jobs', 'Re-seal the bath', 3);
  await expect(bathroom.getByRole('status')).toHaveCount(0);
  // The lines sit in a window of fixed height, so the photos keep their room.
  await expect(bathroom.getByRole('group', { name: 'Lines' })).toContainText('Hang a bathroom cabinet');
  expect((await bathroom.locator('.hf-media').boundingBox())!.height).toBeGreaterThan(200);
  await setTape(page, 'Bathroom odd jobs', 'Hang a bathroom cabinet', 3);
  await expect(bathroom.getByRole('status')).toHaveText('You said 3h 30m. It took 4h 15m.');
  // The last line timed, the job is a post: his total against the real time, and no tape.
  await expect(bathroom.getByRole('slider')).toHaveCount(0);
  await expect(bathroom.locator('.hf-result')).toHaveText('-45 minit took 4h 15m');
  await shot(page, info, 'feed-04-parts');

  // A tip from Handy: words and one reaction.
  const tip = postOf(page, 'Old door frames: check before you quote');
  await tip.scrollIntoViewIfNeeded();
  await expect(tip.getByRole('slider')).toHaveCount(0);
  await tip.getByRole('button', { name: 'Useful' }).tap();
  await expect(tip.getByRole('button', { name: 'Useful' })).toHaveText(/4$/);
  await shot(page, info, 'feed-05-tip');

  // A job that is not finished yet: he times it all the same, and there is no real time to show.
  const door = postOf(page, 'Rehang a sticking bedroom door');
  await door.scrollIntoViewIfNeeded();
  await setTape(page, 'Rehang a sticking bedroom door', 'Rehang a sticking bedroom door', 6);
  await expect(door.getByRole('status')).toHaveText('You said 1h 30m. Not finished yet.');

  // A job he did himself is there already revealed, with nothing to set.
  const own = postOf(page, 'Put up three floating shelves');
  await own.scrollIntoViewIfNeeded();
  await expect(own.getByRole('status')).toHaveText('It took 1h 25m.');

  // Ben posts a tip and takes the shelves down.
  await signInAs(page, 'operator', '/desk');
  await page.getByText('More', { exact: true }).tap();
  await page.getByRole('link', { name: 'Feed', exact: true }).tap();
  await expect(page).toHaveURL('/desk/feed');
  const form = page.getByRole('form', { name: 'Post to the Feed' });
  await form.getByLabel('Title').fill('Silicone: cut the nozzle small');
  await form.getByLabel('The tip').fill('A small bead you can tool beats a big one you have to scrape back.');
  await form.getByRole('button', { name: 'Post to the Feed' }).tap();
  await expect(form.getByRole('status')).toHaveText('Posted.');
  await expect(page.getByRole('listitem', { name: 'Silicone: cut the nozzle small' })).toBeVisible();
  const shelves = page.getByRole('listitem', { name: 'Put up three floating shelves' });
  await shelves.getByRole('button', { name: 'Take down' }).tap();
  await shelves.getByRole('button', { name: 'Take it down' }).tap();
  await expect(shelves).toHaveCount(0);
  await shot(page, info, 'feed-06-desk');

  await signInAs(page, 'handyman', '/feed');
  await expect(postOf(page, 'Silicone: cut the nozzle small')).toBeVisible();
  await expect(postOf(page, 'Put up three floating shelves')).toHaveCount(0);
  // What he set before is still set.
  await expect(postOf(page, 'Fix a dripping kitchen mixer tap').getByRole('status')).toHaveText(
    'You said 1h. It took 50 min.',
  );
});

/** Scroll the Feed until the post's card is on the page (older posts load as he reaches the bottom). */
async function reach(page: Page, title: string) {
  const card = postOf(page, title);
  await expect
    .poll(async () => {
      if (await card.count()) return true;
      await page.getByRole('article').last().scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      return (await card.count()) > 0;
    })
    .toBe(true);
  await card.scrollIntoViewIfNeeded();
  return card;
}

/** Swipe the card sideways with one finger: on to the next slide, or back. */
async function swipe(page: Page, card: Locator, to: 'on' | 'back') {
  const box = (await card.boundingBox())!;
  const y = box.y + 120;
  const from = box.x + box.width * (to === 'on' ? 0.75 : 0.25);
  await page.mouse.move(from, y);
  await page.mouse.down();
  await page.mouse.move(from + (to === 'on' ? -140 : 140), y + 4, { steps: 6 });
  await page.mouse.up();
}

/**
 * Time the part he is on, a quarter of an hour a press, and let go. The card ticks and moves on to
 * the next slide by itself.
 */
async function timePart(card: Locator, slide: number, quarters: number) {
  await expect(card).toHaveAttribute('data-slide', String(slide));
  const tape = card.getByRole('slider');
  await expect(tape).toHaveAttribute('aria-valuetext', 'Not set');
  await tape.focus();
  for (let press = 0; press < quarters; press += 1) await tape.press('ArrowRight');
  await tape.press('Enter');
  await expect(card).toHaveAttribute('data-slide', String(slide + 1));
}

test('a handyman puts himself forward on one job, claims and drops paid ones, and is told why he was not picked', async ({
  page,
  request,
}, info) => {
  const { jobs, paidPence } = (
    (await (await request.get('/__e2e/fixture')).json()) as { picks: PicksFixtures }
  ).picks;
  await signInAs(page, 'picks', '/feed');
  const tabs = page.getByRole('navigation', { name: 'Your app' });

  // 1. A job open for offers. Page one: the picture fills the card, the job and its parts float over
  // it, and there is no tape, no price and no button.
  const open = await reach(page, jobs.open.title);
  const parts = open.getByRole('list', { name: 'Parts' }).getByRole('listitem');
  await expect(parts).toHaveCount(2);
  await expect(open.getByRole('slider')).toHaveCount(0);
  await expect(open.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
  await expect(open).not.toContainText('£');
  // The card is one height on every slide: the screen between the top bar and the tabs.
  const height = async () => {
    const box = (await open.boundingBox())!;
    expect(Math.abs(box.y + box.height - (await tabs.boundingBox())!.y)).toBeLessThanOrEqual(1);
    return box.height;
  };
  const tall = await height();
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-01-page-one');

  // A swipe brings the first part: its name and the tape, resting low.
  await swipe(page, open, 'on');
  await expect(open).toHaveAttribute('data-slide', '1');
  const sheet = open.getByRole('region', { name: 'Job details' });
  const resting = (await sheet.boundingBox())!.height;
  await expect(open.getByRole('slider')).toHaveAttribute('aria-valuetext', 'Not set');
  expect(await height()).toBe(tall);
  // A tap on the picture clears the sheet away, and another brings it back.
  await open.getByRole('button', { name: /Clear the details away/ }).tap({ position: { x: 190, y: 150 } });
  await expect(sheet).toBeHidden();
  await open.getByRole('button', { name: 'Bring the details back' }).tap({ position: { x: 190, y: 150 } });
  await expect(sheet).toBeVisible();
  // A plain tap on the tape sets nothing, and the card stays where it is.
  await open.getByRole('slider').tap();
  await page.waitForTimeout(900);
  await expect(open).toHaveAttribute('data-slide', '1');
  await expect(open.getByRole('slider')).toHaveAttribute('aria-valuetext', 'Not set');
  // The resting sheet is the same height for every part, whatever its words.
  await timePart(open, 1, 4);
  expect((await sheet.boundingBox())!.height).toBe(resting);
  await expect(open).toContainText('1h so far');
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-02-part');
  // He can swipe back to look, and the time he set is locked; forward again and the next part.
  await swipe(page, open, 'back');
  await expect(open.getByRole('slider')).toHaveAttribute('aria-disabled', 'true');
  await swipe(page, open, 'on');
  await timePart(open, 2, 6);
  expect(await height()).toBe(tall);

  // His price and day have a slide of their own: his price on the same tape as a time, in Handy's
  // range, with what he earns beside it; his soonest day; his free extra.
  const priced = open.getByRole('group', { name: 'Your price and day' });
  // His soonest free day, read from his own diary: tomorrow morning on the fixture clock.
  await expect(priced.getByText('Thu 8 Oct, morning')).toBeVisible();
  await expect(priced).toContainText("Handy's range");
  await expect(priced).toContainText(/£\d+(\.\d\d)? for you/);
  // His last time is in, and the price his times suggest has come back with it.
  await expect(priced.locator('.hp-price')).not.toHaveAttribute('aria-busy', 'true');
  const priceTape = priced.getByRole('slider', { name: 'Your price' });
  const start = Number(await priceTape.getAttribute('aria-valuenow'));
  await expect(priced.locator('.hp-price')).toHaveText(`£${start}`);
  // Three pounds along the tape, towards whichever end of his range has the room.
  const down = start - Number(await priceTape.getAttribute('aria-valuemin')) >= 3;
  await priceTape.focus();
  for (let press = 0; press < 3; press += 1) await page.keyboard.press(down ? 'ArrowLeft' : 'ArrowRight');
  await page.keyboard.press('Enter');
  const mine = start + (down ? -3 : 3);
  await expect(priced.locator('.hp-price')).toHaveText(`£${mine}`);
  // The arrows moved his price, not the card, and letting go of this tape does not move it on.
  await page.waitForTimeout(900);
  await expect(open).toHaveAttribute('data-slide', '3');
  expect(await height()).toBe(tall);
  // His free extra is one line; the choices open when he asks, and nothing sits behind a button.
  // His day is his soonest to start with; his other free days open when he asks, and he keeps the first.
  await priced.getByRole('button', { name: 'Change your day' }).tap();
  const days = priced.getByRole('radio');
  expect(await days.count()).toBeGreaterThan(1);
  await expect(days.first()).toHaveText('Thu 8 Oct, morning');
  await expect(days.first()).toHaveAttribute('aria-checked', 'true');
  await shot(page, info, 'picks-03a-choose-day');
  await days.first().tap();
  await expect(priced.getByRole('radio')).toHaveCount(0);
  await priced.getByRole('button', { name: 'Change your free extra' }).tap();
  const extra = priced.getByRole('radio', { name: 'Bleed the radiators' });
  await extra.tap();
  await expect(priced).toContainText('Bleed the radiators');
  await expect(priced.getByRole('radio')).toHaveCount(0);
  await shot(page, info, 'picks-03-price-and-day');

  // The last slide is a summary: his times and total, his price and pay, his day, his extra.
  await swipe(page, open, 'on');
  await expect(open).toHaveAttribute('data-slide', '4');
  const confirm = open.getByRole('group', { name: 'Check and send' });
  await expect(confirm.getByRole('list', { name: 'Your times' })).toContainText('Total2h 30m');
  await expect(confirm).toContainText(`£${mine} to the customer`);
  await expect(confirm).toContainText('Thu 8 Oct, morning');
  await expect(confirm).toContainText('Bleed the radiators');
  await expect(confirm.getByRole('slider')).toHaveCount(0);
  expect(await height()).toBe(tall);
  await shot(page, info, 'picks-04-check-and-send');
  // One button, and it sends: the word, then the Feed moves down to the next job.
  await confirm.getByRole('button', { name: 'Send', exact: true }).tap();
  await expect(open.getByText('Sent', { exact: true })).toBeVisible();
  await shot(page, info, 'picks-04b-sent');
  await expect(open).not.toBeInViewport();
  await open.scrollIntoViewIfNeeded();
  const inBar = open.getByRole('status', { name: 'Your offer' });
  await expect(inBar).toContainText('You are in.');
  await expect(inBar).toContainText(`£${mine}`);
  await expect(inBar).toContainText('Thu 8 Oct, morning');
  await expect(inBar).toContainText('free: Bleed the radiators');
  await expect(inBar).toContainText('Holds until Thu 8 Oct');
  await shot(page, info, 'picks-05-in');

  // 2. A paid job: the same card. He is shown his pay, never what the customer paid, and the last
  // slide's one button claims it.
  const paid = await reach(page, jobs.claimFeed.title);
  // It is claimed from page one, with no part timed: the first suitable handyman to claim gets it.
  await expect(paid).toHaveAttribute('data-slide', '0');
  const claim = paid.getByRole('group', { name: 'The job' });
  await expect(claim).toContainText('Paid');
  await expect(claim).toContainText(/£\d+(\.\d\d)? for you/);
  await expect(claim).toContainText('Fri 9 Oct, morning');
  await expect(paid).not.toContainText(`£${paidPence.claimFeed / 100}`);
  await expect(paid.getByRole('button', { name: 'Your price and day' })).toHaveCount(0);
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-06-claimable');
  await claim.getByRole('button', { name: 'Claim this job' }).tap();
  await expect(paid.getByText('Claimed', { exact: true })).toBeVisible();
  await expect(paid).not.toBeInViewport();
  await paid.scrollIntoViewIfNeeded();
  const booked = paid.getByRole('status', { name: 'Booked' });
  await expect(booked).toContainText('You claimed it');
  await expect(booked).toContainText('Booked for Fri 9 Oct, morning');
  // The second paid job too, so there is one to drop from its own page. This one he times first, by
  // the dots, and claims from the slide after its parts: his pay again, never what she paid.
  const second = await reach(page, jobs.claimPage.title);
  await second.getByRole('button', { name: /^Part 1 of 2/ }).tap();
  await timePart(second, 1, 3);
  await timePart(second, 2, 5);
  const lastSlide = second.getByRole('group', { name: 'Check and claim' });
  await expect(lastSlide).toContainText(/£\d+(\.\d\d)? for you/);
  await expect(second).not.toContainText(`£${paidPence.claimPage / 100}`);
  await lastSlide.getByRole('button', { name: 'Claim this job' }).tap();
  await second.scrollIntoViewIfNeeded();
  await expect(second.getByRole('status', { name: 'Booked' })).toContainText(
    'Booked for Thu 8 Oct, afternoon',
  );

  // 4. Two offers on a job; the customer, on her price page, picks the other handyman for his sooner date.
  const pending = await reach(page, jobs.notPicked.title);
  await expect(pending.getByRole('status', { name: 'Your offer' })).toContainText('You are in.');
  const picked = await request.post('/__e2e/picks/pick', { data: { job: 'notPicked', firstName: 'Dev' } });
  expect(picked.ok()).toBe(true);
  expect(await picked.json()).toMatchObject({
    picked: 'Dev',
    offers: expect.arrayContaining(['Dev', 'Ravi']),
  });
  await page.reload();
  const lost = await reach(page, jobs.notPicked.title);
  const told = lost.getByRole('status').filter({ hasText: 'Not picked' });
  await expect(told).toContainText('Dev got it');
  await expect(told).toContainText('Customer chose a sooner date');
  await shot(page, info, 'picks-07-not-picked');

  // 3a. He gives the first paid job back from its card. It starts inside 48 hours, so the sheet warns him.
  const card = await reach(page, jobs.claimFeed.title);
  await card.getByRole('button', { name: 'Drop this job' }).tap();
  const warning = page.getByRole('dialog', { name: 'Drop this job' });
  await expect(warning).toContainText('cannot claim jobs for a week');
  await page.waitForTimeout(500);
  await shot(page, info, 'picks-08-drop');
  await warning.getByRole('button', { name: 'Drop it' }).tap();
  await expect(warning).toHaveCount(0);
  // Barred: the job is back up, but his card says when he can claim again.
  await expect(card.getByRole('button', { name: 'Claim this job' })).toHaveCount(0);
  await expect(card.getByRole('status').filter({ hasText: 'claim jobs again' })).toContainText(
    'You can claim jobs again from Wed 14 Oct',
  );

  // 3b. The second from the job's own page, with the same warning.
  await page.goto(`/jobs/${jobs.claimPage.jobId}`);
  await page.getByRole('button', { name: 'Drop this job' }).tap();
  await expect(page.getByRole('dialog', { name: 'Drop this job' })).toContainText(
    'cannot claim jobs for a week',
  );
  await page.getByRole('dialog', { name: 'Drop this job' }).getByRole('button', { name: 'Drop it' }).tap();
  await expect(page.getByRole('button', { name: 'Drop this job' })).toHaveCount(0);
  await signInAs(page, 'picks', '/feed');
  const back = await reach(page, jobs.claimPage.title);
  await expect(back.getByRole('status').filter({ hasText: 'claim jobs again' })).toContainText(
    'You can claim jobs again from Wed 14 Oct',
  );
});
