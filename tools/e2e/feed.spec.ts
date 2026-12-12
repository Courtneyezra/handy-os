/**
 * The handymen's Feed on an iPhone. It carries a job a payment has just booked to him ("Booked for
 * you") and the paid jobs up for grabs, and nothing to price or time (the captain's approved plan,
 * December 2026). With neither it says he is up to date.
 *
 * The first test shows that waiting Feed, and Ben's list of posts, where he takes one down. The
 * second plays customer picks as a handyman of its own (picks-fixtures.ts): the job booked for him
 * leads his Feed and leaves when his time to hand it back ends; he hands it back; he claims a job up
 * for grabs by sliding; he drops it from its own page. Everything is the real code on the fixture
 * server.
 *
 * The posts are invented (feed-fixtures.ts, picks-fixtures.ts). The first test signs in as the preview
 * handyman, whose Feed no other spec plays.
 */
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { PicksFixtures } from './picks-fixtures';

async function signInAs(page: Page, name: 'handyman' | 'owner' | 'picks', to: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
  await page.goto(to);
}
async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}
const postOf = (page: Page, title: string) => page.getByRole('article', { name: title });

test('a handyman with nothing booked or up for grabs is told why, and Ben takes a post down', async ({
  page,
}, info) => {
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

  // Nothing here is booked for him or up for grabs, whatever the fixture's Feed holds.
  const waiting = page.getByRole('region', { name: 'Waiting for jobs' });
  // The fixture's handyman is approved and insured but not matched on the trades of the jobs that are
  // up, so the Feed says that, and how to open more of them, not that he is up to date.
  await expect(waiting).toContainText('Nothing for your trades right now');
  await expect(waiting).toContainText('need trades you are not set up for');
  await expect(waiting.getByRole('link', { name: 'Ask Handy to add a trade' })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
  await expect(page.getByRole('slider')).toHaveCount(0);
  // It fills the screen between the top bar and the tabs, as a job would.
  const box = (await waiting.boundingBox())!;
  const bar = (await tabs.boundingBox())!;
  expect(Math.abs(box.y + box.height - bar.y)).toBeLessThanOrEqual(1);
  await shot(page, info, 'feed-01-up-to-date');

  // The founder's list, reached from Settings on the desk: no form to post by hand, and the shelves
  // come down.
  await signInAs(page, 'owner', '/desk');
  await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).tap();
  await page
    .getByRole('group', { name: 'The business' })
    .getByRole('link', { name: 'Feed', exact: true })
    .tap();
  await expect(page).toHaveURL('/desk/feed');
  const shelves = page.getByRole('listitem', { name: 'Put up three floating shelves' });
  await expect(shelves).toBeVisible();
  await expect(page.getByRole('form')).toHaveCount(0);
  await shelves.getByRole('button', { name: 'Take down' }).tap();
  await shelves.getByRole('button', { name: 'Take it down' }).tap();
  await expect(shelves).toHaveCount(0);
  await shot(page, info, 'feed-02-desk');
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

/** Slide the thumb to the end of its track with one finger: what claims a job. */
async function slideTo(page: Page, card: Locator, name: 'Slide to claim') {
  const thumb = card.getByRole('button', { name });
  const track = (await card.locator('.fj-slideto').boundingBox())!;
  const at = (await thumb.boundingBox())!;
  const y = at.y + at.height / 2;
  await page.mouse.move(at.x + at.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width - 8, y, { steps: 10 });
  await page.mouse.up();
}

/** Read the whole Feed: older posts load as he reaches the bottom. */
async function readAll(page: Page) {
  await expect
    .poll(async () => {
      if ((await page.locator('.hf-more').count()) === 0) return true;
      await page.locator('.hf-more').scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      return false;
    })
    .toBe(true);
}

/** Swipe from page one across the job's two parts to its last slide. */
async function toLastSlide(page: Page, card: Locator) {
  for (const slide of ['1', '2', '3']) {
    await swipe(page, card, 'on');
    await expect(card).toHaveAttribute('data-slide', slide);
  }
}

test('a handyman hands back the job booked for him, then claims one up for grabs and drops it', async ({
  page,
  request,
}, info) => {
  const { jobs, paidPence } = (
    (await (await request.get('/__e2e/fixture')).json()) as { picks: PicksFixtures }
  ).picks;
  await signInAs(page, 'picks', '/feed');
  const tabs = page.getByRole('navigation', { name: 'Your app' });

  // 1. The job a payment booked for him is first, though it was posted before the others. Page one:
  // the picture fills the card, with the job, his pay and her day over it.
  const mine = page.getByRole('article').first();
  await expect(mine).toHaveAccessibleName(jobs.booked.title);
  const pageOne = mine.getByRole('group', { name: 'The job' });
  await expect(pageOne).toContainText('Booked for you');
  await expect(pageOne).toContainText(/£\d+(\.\d\d)? for you/);
  await expect(pageOne).toContainText('Sat 10 Oct, morning');
  await expect(mine).not.toContainText(`£${paidPence.booked / 100}`);
  await expect(mine.getByRole('list', { name: 'Pictures of the job' }).getByRole('button')).not.toHaveCount(
    0,
  );
  await expect(mine.getByRole('list', { name: 'Parts' })).toHaveCount(0);
  await expect(mine.getByRole('slider')).toHaveCount(0);
  await expect(
    mine.getByRole('button', { name: /^(Hand it back|Slide to claim|Show more detail)$/ }),
  ).toHaveCount(0);
  // The card is one height on every slide: the screen between the top bar and the tabs.
  const height = async () => {
    const box = (await mine.boundingBox())!;
    expect(Math.abs(box.y + box.height - (await tabs.boundingBox())!.y)).toBeLessThanOrEqual(1);
    return box.height;
  };
  const tall = await height();
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-01-booked');

  // A swipe carries the picture across and brings the first part, resting low, with nothing to time.
  await swipe(page, mine, 'on');
  await expect(mine).toHaveAttribute('data-slide', '1');
  const sheet = mine.getByRole('region', { name: 'Job details' });
  const resting = (await sheet.boundingBox())!.height;
  await expect(mine.getByRole('slider')).toHaveCount(0);
  expect(await height()).toBe(tall);
  // A tap on the picture clears the sheet away, and another brings it back.
  await mine.getByRole('button', { name: /Clear the details away/ }).tap({ position: { x: 190, y: 150 } });
  await expect(sheet).toBeHidden();
  await mine.getByRole('button', { name: 'Bring the details back' }).tap({ position: { x: 190, y: 150 } });
  await expect(sheet).toBeVisible();
  // Every part pulls up for what else is known about it, and goes back down.
  await mine.getByRole('button', { name: 'Show more detail' }).tap();
  await expect(sheet).toHaveAttribute('data-state', 'up');
  await mine.getByRole('button', { name: 'Show less' }).tap();
  await expect(sheet).toHaveAttribute('data-state', 'rest');
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-02-part');
  // The resting sheet is the same height for every part, whatever its words.
  await swipe(page, mine, 'on');
  await expect(mine).toHaveAttribute('data-slide', '2');
  expect((await sheet.boundingBox())!.height).toBe(resting);
  await swipe(page, mine, 'on');
  const booking = mine.getByRole('group', { name: 'Your booking' });
  await expect(booking).toContainText("Ravi's job");
  await expect(booking.locator('.fj-quote-sum')).toHaveText(/You earn£\d+(\.\d\d)?Sat 10 Oct, morning/);
  await expect(booking).toContainText('No penalty if you hand it back by Wed 7 Oct, 12:00.');
  await expect(booking.getByRole('slider')).toHaveCount(0);
  await expect(booking.getByRole('button', { name: /Slide to|Accept|Keep/ })).toHaveCount(0);
  expect(await height()).toBe(tall);
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-03-your-booking');

  // He taps nothing to keep it: when his time to hand it back ends it leaves the Feed, left open.
  await page.evaluate(() => localStorage.setItem('iphone-now', '2026-10-07T11:01:00Z'));
  await expect(postOf(page, jobs.booked.title).getByText('Booked for you')).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('iphone-now'));
  await page.goto('/feed');

  // Inside his time he hands it back, with no penalty, from its last slide.
  const again = page.getByRole('article').first();
  await expect(again).toHaveAccessibleName(jobs.booked.title);
  await toLastSlide(page, again);
  await again.getByRole('button', { name: 'Hand it back' }).tap();
  const handBack = again.getByRole('dialog', { name: 'Hand it back' });
  await expect(handBack).toContainText('there is no penalty');
  await page.waitForTimeout(500);
  await shot(page, info, 'picks-04-hand-back');
  await handBack.getByRole('button', { name: 'Hand it back', exact: true }).tap();
  await expect(handBack).toHaveCount(0);
  await expect(postOf(page, jobs.booked.title).getByText('Booked for you')).toHaveCount(0);

  // 2. A job up for grabs: the same card. Page one has his pay and her day, never what she paid, and
  // nothing there claims it: he swipes across its parts to the last slide.
  await page.goto('/feed');
  const paid = await reach(page, jobs.claimFeed.title);
  await expect(paid).toHaveAttribute('data-slide', '0');
  const first = paid.getByRole('group', { name: 'The job' });
  await expect(first).toContainText('Up for grabs');
  await expect(first).toContainText(/£\d+(\.\d\d)? for you/);
  await expect(first).toContainText('Fri 9 Oct, morning');
  await expect(paid).not.toContainText(`£${paidPence.claimFeed / 100}`);
  await expect(paid.getByRole('button', { name: /Claim this job|Slide to claim/ })).toHaveCount(0);
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-05-up-for-grabs');
  await toLastSlide(page, paid);
  const claim = paid.getByRole('group', { name: 'Check and claim' });
  await expect(claim).toContainText("Ravi's job");
  await expect(claim.locator('.fj-quote-sum')).toHaveText(/You earn£\d+(\.\d\d)?Fri 9 Oct, morning/);
  await expect(claim.getByRole('slider')).toHaveCount(0);
  await expect(paid).not.toContainText(`£${paidPence.claimFeed / 100}`);
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-06-check-and-claim');
  await slideTo(page, claim, 'Slide to claim');
  await expect(paid.getByText('Claimed', { exact: true })).toBeVisible();
  await expect(postOf(page, jobs.claimFeed.title)).toHaveCount(0);
  // The second claims from the same slide.
  const second = await reach(page, jobs.claimPage.title);
  await toLastSlide(page, second);
  const lastSlide = second.getByRole('group', { name: 'Check and claim' });
  await expect(lastSlide.locator('.fj-quote-sum')).toHaveText(/You earn£\d+(\.\d\d)?Thu 8 Oct, afternoon/);
  await expect(second).not.toContainText(`£${paidPence.claimPage / 100}`);
  await slideTo(page, lastSlide, 'Slide to claim');
  await expect(second.getByText('Claimed', { exact: true })).toBeVisible();
  await expect(postOf(page, jobs.claimPage.title)).toHaveCount(0);

  // 3. He gives both claimed jobs back from their own pages. Each starts inside 48 hours, so the
  // sheet warns him.
  for (const job of [jobs.claimFeed, jobs.claimPage]) {
    await page.goto(`/jobs/${job.jobId}`);
    await page.getByRole('button', { name: 'Drop this job' }).tap();
    const warning = page.getByRole('dialog', { name: 'Drop this job' });
    await expect(warning).toContainText('cannot claim jobs for a week');
    if (job === jobs.claimFeed) {
      await page.waitForTimeout(500);
      await shot(page, info, 'picks-08-drop');
    }
    await warning.getByRole('button', { name: 'Drop it' }).tap();
    await expect(page.getByRole('button', { name: 'Drop this job' })).toHaveCount(0);
  }
  // Barred for a week: nothing is up for grabs to him, and the job nobody booked was never his to see.
  await signInAs(page, 'picks', '/feed');
  await readAll(page);
  for (const job of Object.values(jobs)) await expect(postOf(page, job.title)).toHaveCount(0);
  await expect(page.getByRole('slider')).toHaveCount(0);
});
