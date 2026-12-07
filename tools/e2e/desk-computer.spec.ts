import { expect, test } from '@playwright/test';
import { deskCard } from './desk';

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

// The bug this guards: the tabs floated over the stage at this width, behind the open card.
test('Activity’s view tabs sit inside its panel and change the view beside an open card', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk');
  await expect(deskCard(page)).toBeVisible();
  const activity = page.getByRole('region', { name: 'Activity', exact: true });
  const panel = (await activity.boundingBox())!;
  for (const name of ['Stage', 'Handyman', 'Latest', 'Whose turn']) {
    const tab = activity.getByRole('button', { name, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    const box = (await tab.boundingBox())!;
    expect(box.x, `${name} starts inside the panel`).toBeGreaterThanOrEqual(panel.x);
    expect(box.x + box.width, `${name} ends inside the panel`).toBeLessThanOrEqual(panel.x + panel.width);
  }
});
