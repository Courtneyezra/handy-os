/**
 * The handymen's Feed on an iPhone. It is his inbox (the founder, 24 Nov 2026): only the jobs he can
 * time or claim are on it, and with none it says he is up to date. The posts of finished jobs timed
 * for the guessing, and Handy's tips, are parked, so the first test no longer plays them: it shows the
 * waiting Feed, and Ben still posting a tip and taking a post down from the desk.
 *
 * The second test plays customer picks on the same Feed, as a handyman of its own (picks-fixtures.ts).
 * A job he can time or claim is the job card: the picture fills it, page one says what it would pay
 * him, he swipes through a slide for each part, timing each on the tape, and the last slide is his
 * times (a paid job ends on the same card, claimed by sliding). He names no price. He times a job
 * nobody has booked, then claims two paid jobs and drops them from their own pages. Everything is the
 * real code on the fixture server.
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

test('a handyman with nothing to time or claim is told why, and Ben posts to the Feed and takes a post down', async ({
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

  // Nothing here is his to time or claim: the finished jobs and the tip the fixture holds are parked.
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

  // Ben posts a tip and takes the shelves down: the desk's Feed is as it was.
  await signInAs(page, 'operator', '/desk');
  await page.getByLabel('More pages').tap();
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
  await shot(page, info, 'feed-02-desk');

  // A tip is not a job: the handyman's Feed is still his inbox, and still clear.
  await signInAs(page, 'handyman', '/feed');
  await expect(page.getByRole('region', { name: 'Waiting for jobs' })).toBeVisible();
  await expect(postOf(page, 'Silicone: cut the nozzle small')).toHaveCount(0);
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

test('a handyman times a job without pricing it, then claims paid jobs and drops them', async ({
  page,
  request,
}, info) => {
  const { jobs, paidPence } = (
    (await (await request.get('/__e2e/fixture')).json()) as { picks: PicksFixtures }
  ).picks;
  await signInAs(page, 'picks', '/feed');
  const tabs = page.getByRole('navigation', { name: 'Your app' });

  // 1. A job nobody has booked. Page one: the picture fills the card, with the job and what it
  // would pay him over it. No tape, no parts list, and nothing to press.
  const open = await reach(page, jobs.open.title);
  const pageOne = open.getByRole('group', { name: 'The job' });
  await expect(pageOne).toContainText(/Around £\d+(\.\d\d)?/);
  await expect(pageOne).toContainText('Not booked yet');
  await expect(open.getByRole('list', { name: 'Pictures of the job' }).getByRole('button')).not.toHaveCount(
    0,
  );
  await expect(open.getByRole('list', { name: 'Parts' })).toHaveCount(0);
  await expect(open.getByRole('slider')).toHaveCount(0);
  await expect(open.getByRole('button', { name: /^(Send|Slide to send|Show more detail)$/ })).toHaveCount(0);
  // The card is one height on every slide: the screen between the top bar and the tabs.
  const height = async () => {
    const box = (await open.boundingBox())!;
    expect(Math.abs(box.y + box.height - (await tabs.boundingBox())!.y)).toBeLessThanOrEqual(1);
    return box.height;
  };
  const tall = await height();
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-01-page-one');

  // A swipe carries the picture across and brings the first part: its name and the tape, resting low.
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
  // Every part pulls up for what else is known about it, and goes back down.
  await open.getByRole('button', { name: 'Show more detail' }).tap();
  await expect(sheet).toHaveAttribute('data-state', 'up');
  await open.getByRole('button', { name: 'Show less' }).tap();
  await expect(sheet).toHaveAttribute('data-state', 'rest');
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
  await expect(open).toHaveAttribute('data-slide', '1');
  await expect(open.getByRole('slider')).toHaveAttribute('aria-disabled', 'true');
  await swipe(page, open, 'on');
  await timePart(open, 2, 6);
  expect(await height()).toBe(tall);

  // The last slide is his times beside Handy's. No price to set or send, and nothing to slide.
  const times = open.getByRole('group', { name: 'Your times' });
  await expect(times.locator('.fj-quote-lines li')).toHaveText([/1h/, /1h 30m/]);
  await expect(times).toContainText('Handy said');
  await expect(times).toContainText('Not booked yet.');
  // A paid job may be booked straight to one handyman, so the screen promises him no message.
  await expect(times).not.toContainText('message the handymen');
  await expect(times.getByRole('slider')).toHaveCount(0);
  await expect(times.getByRole('radio')).toHaveCount(0);
  await expect(times.getByRole('button', { name: /Slide to/ })).toHaveCount(0);
  await expect(open).not.toContainText('so far');
  expect(await height()).toBe(tall);
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-03-your-times');
  // A job he has timed is no longer in his inbox the next time he opens it.
  await page.goto('/feed');
  await reach(page, jobs.claimFeed.title);
  await expect(postOf(page, jobs.open.title)).toHaveCount(0);

  // 2. A paid job: the same card. Page one has his pay and her day, never what she paid, and nothing
  // there claims it: he swipes across its parts to the last slide.
  const paid = await reach(page, jobs.claimFeed.title);
  await expect(paid).toHaveAttribute('data-slide', '0');
  const first = paid.getByRole('group', { name: 'The job' });
  await expect(first).toContainText(/£\d+(\.\d\d)? for you/);
  await expect(first).toContainText('Fri 9 Oct, morning');
  await expect(first).not.toContainText('Around');
  await expect(paid).not.toContainText(`£${paidPence.claimFeed / 100}`);
  await expect(paid.getByRole('button', { name: /Claim this job|Slide to claim/ })).toHaveCount(0);
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-05-claimable');
  // Its parts need no times: three swipes and he is on the claim.
  for (const slide of ['1', '2', '3']) {
    await swipe(page, paid, 'on');
    await expect(paid).toHaveAttribute('data-slide', slide);
  }
  const claim = paid.getByRole('group', { name: 'Check and claim' });
  await expect(claim).toContainText("Ravi's job");
  await expect(claim.locator('.fj-quote-sum')).toHaveText(/You earn£\d+(\.\d\d)?Fri 9 Oct, morning/);
  await expect(paid).not.toContainText(`£${paidPence.claimFeed / 100}`);
  await page.waitForTimeout(400);
  await shot(page, info, 'picks-06-check-and-claim');
  await slideTo(page, claim, 'Slide to claim');
  await expect(paid.getByText('Claimed', { exact: true })).toBeVisible();
  await expect(postOf(page, jobs.claimFeed.title)).toHaveCount(0);
  // The second paid job he times first, and claims from the same slide: his pay again, never what she paid.
  const second = await reach(page, jobs.claimPage.title);
  await swipe(page, second, 'on');
  await timePart(second, 1, 3);
  await timePart(second, 2, 5);
  const lastSlide = second.getByRole('group', { name: 'Check and claim' });
  await expect(lastSlide.locator('.fj-quote-lines li')).toHaveText([/45 min$/, /1h 15m$/]);
  await expect(lastSlide.locator('.fj-quote-sum')).toHaveText(/You earn£\d+(\.\d\d)?Thu 8 Oct, afternoon/);
  await expect(second).not.toContainText(`£${paidPence.claimPage / 100}`);
  await slideTo(page, lastSlide, 'Slide to claim');
  await expect(second.getByText('Claimed', { exact: true })).toBeVisible();
  await expect(postOf(page, jobs.claimPage.title)).toHaveCount(0);

  // 3. He gives both paid jobs back from their own pages. Each starts inside 48 hours, so the sheet warns him.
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
  // Barred for a week: the jobs are back up for others, and neither is in his inbox to claim.
  await signInAs(page, 'picks', '/feed');
  await readAll(page);
  await expect(postOf(page, jobs.claimFeed.title)).toHaveCount(0);
  await expect(postOf(page, jobs.claimPage.title)).toHaveCount(0);
});
