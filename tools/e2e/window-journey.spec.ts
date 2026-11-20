import { devices, test, expect, type Page, type TestInfo } from '@playwright/test';
import { openBeforeItGoes, timeEveryLine } from './quote-tape';

async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}
async function person(page: Page, name: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
}

// The founder's decision of 18 Nov 2026 on bookable dates, end to end on an iPhone: an urgent job is
// matched inside its window, so the nearer handyman free only three weeks out is never offered it;
// the handyman with no working days is, accepts by picking a day inside the window, and the quote
// reaches the customer with that day on it and the window it was looked for in.
test('an urgent job goes to the handyman who picks a day inside the window, and the quote goes out dated', async ({
  page,
  request,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(90_000);
  const phone = { ...devices['iPhone 15'], defaultBrowserType: undefined };
  const tab = (name: string) =>
    page.getByRole('navigation').getByRole('link', { name: new RegExp(`(^|\\s)${name}$`) });

  // The nearer handyman, free only on 28 October: the urgent job never reaches him.
  await person(page, 'windowLater');
  await page.goto('/work');
  await expect(tab('Work')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Regrout the shower')).toHaveCount(0);
  await shot(page, info, 'window-01-later-handyman-not-offered');

  // The handyman with no working days has it, and must pick a day inside the window to accept.
  await person(page, 'window');
  await page.goto('/work');
  await page
    .getByRole('region', { name: 'New offers' })
    .getByRole('link', { name: /Regrout the shower/ })
    .tap();
  const offer = page.getByRole('region', { name: 'New job offer' });
  await expect(offer).toBeVisible();
  const pick = page.getByRole('region', { name: 'Pick your days' });
  await expect(pick).toContainText('You have no working days open.');
  await expect(pick).toContainText('urgently');
  const accept = page.getByRole('button', { name: 'Accept job' });
  await expect(accept).toBeDisabled();
  // Today is Wednesday 7 October: urgent runs to Friday, and he may pick from tomorrow.
  const days = pick.getByRole('group', { name: 'Days you can do this job' }).getByRole('button');
  await expect(days).toHaveText(['Thu 8 Oct', 'Fri 9 Oct']);
  await shot(page, info, 'window-02-pick-days');
  await days.first().tap();
  await expect(days.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(accept).toBeEnabled();
  await accept.tap();
  await expect(page.getByText('Job accepted: Regrout the shower')).toBeAttached();
  await shot(page, info, 'window-03-accepted');

  // His check of the quote: he sets the line's time on the tape (three hours), ticks the assumptions
  // he has no photo for, and it goes straight to the customer.
  await timeEveryLine(page, [12]);
  const sheet = await openBeforeItGoes(page);
  const confirm = sheet.getByRole('region', { name: 'Assumptions to confirm' });
  for (const box of await confirm.getByRole('checkbox').all()) await box.tap();
  await sheet.getByRole('button', { name: /^Send to / }).tap();
  await expect(page.getByText('Approved. The customer has the link.')).toBeVisible();

  // The customer's page: the day he picked, and the window it was looked for in, with a way to widen it.
  const sent = (await (await request.get('/__e2e/window-journey')).json()) as {
    token: string | null;
    linkSent: boolean;
  };
  expect(sent.token).toBeTruthy();
  expect(sent.linkSent).toBe(true);
  const her = await (await browser.newContext({ ...phone, baseURL })).newPage();
  await her.goto(`/quote/${sent.token}`);
  const bar = her.getByRole('region', { name: 'Book and pay' });
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Change' }).tap();
  const searched = her.getByRole('group', { name: 'The dates we looked for' });
  await expect(searched).toContainText('We looked for dates today and the next two days.');
  await expect(searched.getByRole('button', { name: 'Later this week is fine' })).toBeVisible();
  // The dates her page was given: the day he picked, and nothing past the window.
  const view = (await (await request.get(`/public/v1/quotes/${sent.token}`)).json()) as {
    dates: Array<{ day: string }>;
  };
  expect(view.dates.map((date) => date.day)).toEqual(['2026-10-08']);
  await shot(her, info, 'window-04-customer-dated');
});
