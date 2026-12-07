import { expect, test, type Page } from '@playwright/test';
import { apiOrigin } from './addresses';
import { deskCard } from './desk';

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

// HAO-525 part 2: Ben's desk reads again by itself when something changes, and does not wait for the
// 30-second poll. While the stream is open the poll is 2 minutes, so a read inside seconds is the stream's.
test('the desk reads again within seconds of a change, with no reload and no poll', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('iphone-person', 'operator'));
  const stream = page.waitForResponse((r) => r.url().includes('/v1/desk/live') && r.status() === 200);
  await page.goto('/desk');
  await expect(deskCard(page)).toBeVisible();
  await stream;

  let reads = 0;
  page.on('request', (request) => {
    if (request.url().includes('/v1/desk/home')) reads += 1;
  });
  // Past the 1-second throttle the stream's own opening notice may have started.
  await page.waitForTimeout(1500);
  const before = reads;
  const poke = await page.request.post(`${apiOrigin}/__e2e/live/poke`);
  expect(poke.ok()).toBe(true);
  await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThan(before);
});

// The fallback: with the stream gone, the desk goes back to reading by itself every 30 seconds.
test('the desk goes back to polling every 30 seconds when its stream drops', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem('iphone-person', 'operator'));
  const stream = page.waitForResponse((r) => r.url().includes('/v1/desk/live') && r.status() === 200);
  await page.goto('/desk');
  await expect(deskCard(page)).toBeVisible();
  await stream;
  try {
    expect((await page.request.post(`${apiOrigin}/__e2e/live/drop`)).ok()).toBe(true);
    await page.waitForTimeout(2500);
    const before = reads(page);
    // No change is made: only the 30-second poll can read the desk again.
    await expect.poll(() => before.count(), { timeout: 45_000, intervals: [1000] }).toBeGreaterThan(0);
  } finally {
    await page.request.post(`${apiOrigin}/__e2e/live/restore`);
  }
});

function reads(page: Page) {
  let n = 0;
  page.on('request', (request) => {
    if (request.url().includes('/v1/desk/home')) n += 1;
  });
  return { count: () => n };
}
