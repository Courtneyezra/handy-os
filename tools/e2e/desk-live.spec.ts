import { expect, test } from '@playwright/test';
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
