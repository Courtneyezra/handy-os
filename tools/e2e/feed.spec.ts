/**
 * The handymen's Feed on an iPhone: he times a job blind on the tape and it reveals in place, he
 * reacts and comments, times a job of several parts one part at a time, and finds a tip useful. Then
 * Ben posts a tip and takes a post down, and the handyman's Feed follows.
 *
 * The posts are invented (feed-fixtures.ts). This spec signs in as the preview handyman, whose Feed
 * no other spec plays.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test';

async function signInAs(page: Page, name: 'handyman' | 'operator', to: string) {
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
  // His work is still where he lands; the Feed is the first tab.
  await expect(page).toHaveURL('/work');
  const tabs = page.getByRole('navigation', { name: 'Your app' });
  await expect(tabs.getByRole('link')).toHaveText([/^Feed/, /^Work/, /^Today/, /^Messages/, /^Me/]);
  await tabs.getByRole('link', { name: 'Feed' }).tap();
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

  // He drags the tape to an hour and lets go: that is his time, and the post reveals where it stands.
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
  await expect(tape).toHaveAttribute('aria-disabled', 'true');
  await expect(tap.getByText('Callum said 45 min')).toBeAttached();
  await expect(tap.getByRole('button', { name: 'Spot on' })).toHaveText(/2$/);
  // Nothing moved: the tape is where it was.
  expect((await tape.boundingBox())!.y).toBeCloseTo(strip.y, 0);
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
  await expect(tap.getByLabel('3 comments')).toBeVisible();

  // A job of three parts: each on the same tape in turn, the real time against all of it.
  const bathroom = postOf(page, 'Bathroom odd jobs');
  await bathroom.scrollIntoViewIfNeeded();
  await setTape(page, 'Bathroom odd jobs', 'Regrout the shower wall', 8);
  await setTape(page, 'Bathroom odd jobs', 'Re-seal the bath', 3);
  await expect(bathroom.getByRole('status')).toHaveCount(0);
  await setTape(page, 'Bathroom odd jobs', 'Hang a bathroom cabinet', 3);
  await expect(bathroom.getByRole('status')).toHaveText('You said 3h 30m. It took 4h 15m.');
  // One part at a time in a row of fixed height: the last he set, with the real time and his total
  // on the line above. The photos keep their room however many parts the job has.
  const parts = bathroom.getByRole('group', { name: 'Parts' });
  await expect(parts).toContainText('Hang a bathroom cabinet');
  await expect(parts).toContainText('3 of 3');
  await expect(bathroom.getByText('4h 15m', { exact: true })).toBeVisible();
  await expect(bathroom.getByText('3h 30m', { exact: true })).toBeVisible();
  expect((await bathroom.locator('.hf-media').boundingBox())!.height).toBeGreaterThan(200);
  await shot(page, info, 'feed-04-parts');
  await parts.getByRole('button', { name: 'Previous part' }).tap();
  await parts.getByRole('button', { name: 'Previous part' }).tap();
  await expect(parts).toContainText('Regrout the shower wall');
  await expect(bathroom.getByText('Craig said Half day')).toBeAttached();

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
  // Its first slide is a video: its still image is there at once, and what plays is the smaller
  // copy made for phones (a different file from the original, with its own read link).
  const doorVideo = door.locator('video').first();
  await expect(doorVideo).toHaveAttribute('poster', /\/object-reads\//);
  await expect(doorVideo).toHaveAttribute('src', /\/object-reads\//);
  await expect(doorVideo, 'the video on screen has loaded its first frame').toHaveJSProperty(
    'videoWidth',
    320,
  );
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
