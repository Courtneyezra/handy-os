import { test, expect, type Page } from '@playwright/test';

/**
 * A landlord's price link for a tenant's repair, on an iPhone: the page reassures and approves with
 * the saved card in one tap, or, for a home the plan does not cover, takes the deposit on the pay
 * sheet. Both reach the booked page with nothing scrolling sideways. The booking, the card charge and
 * the deposit are the real checkout, the fake card provider and the real payment webhook.
 */
interface Fixture {
  landlordApproval: { saved: { token: string }; payOnly: { token: string } };
}

/** The fixture API keeps its own clock; the page's is held at it. */
const fixtureClock = (page: Page) => page.clock.setFixedTime(new Date('2026-10-07T10:00:30Z'));
const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test('the landlord approves their tenant’s repair with the saved card in one tap', async ({
  page,
  request,
}) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await page.setViewportSize({ width: 375, height: 812 });
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.landlordApproval.saved.token}`);
  await expect(page.getByText('Your tenant’s repair at 21 Plan Road')).toBeVisible();
  await noSidewaysScroll(page);
  const approve = page.getByRole('button', { name: /^Approve and pay £\d+(\.\d\d)? with / });
  await expect(approve).toBeVisible();
  await approve.tap();
  await expect(page.getByRole('heading', { name: /booked/i }).first()).toBeVisible();
  await expect(page.locator('body')).toContainText(/Mon,? 12 Oct/);
  await expect(page.getByRole('button', { name: /^Approve and pay/ })).toHaveCount(0);
  await noSidewaysScroll(page);
});

test('a home the plan does not cover pays the deposit on the pay sheet and is booked', async ({
  page,
  request,
}) => {
  const fixture = (await request.get('/__e2e/fixture').then((r) => r.json())) as Fixture;
  await page.setViewportSize({ width: 375, height: 812 });
  await fixtureClock(page);
  await page.goto(`/quote/${fixture.landlordApproval.payOnly.token}`);
  await expect(page.getByText('Your tenant’s repair at 23 Other Road')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Approve and pay £/ })).toHaveCount(0);
  await noSidewaysScroll(page);
  await page
    .getByRole('button', { name: /Tue,? 13 Oct/ })
    .first()
    .tap();
  // The pay sheet's own button, which names the day and the deposit; the landlord's Approve names a card.
  await page.getByRole('button', { name: /^Book Tue,? 13 Oct · pay £\d+(\.\d\d)? deposit/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('heading', { name: /booked/i }).first()).toBeVisible();
  await expect(page.locator('body')).toContainText(/Tue,? 13 Oct/);
  await noSidewaysScroll(page);
});
