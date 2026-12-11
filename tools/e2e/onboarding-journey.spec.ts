import { devices, test, expect, type Page, type TestInfo } from '@playwright/test';

async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}

// Invented: an Ofcom drama number, nobody's.
const MOBILE = '07700 900861';

// Ben adds a handyman on the desk; the invitation goes by text through the one gate; he opens its link
// on his own phone, which signs him in to his app; he sets his working week himself; and the real
// matcher then offers him a job. Ben's desk is one phone, his is another, as in life.
// Customer picks (21 Nov 2026) retired the offer this journey taps: it is being ported to the Feed.
test.fixme(true, 'Customer picks: port the offer step to a Feed claim');
test('Ben adds a handyman, who accepts the invitation on his phone, sets his week and is offered work', async ({
  page,
  request,
  browser,
  baseURL,
}, info) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));

  // Ben: the Team view's list, then "Add a handyman".
  await page.goto('/desk/team');
  await page.getByRole('link', { name: 'Add a handyman' }).tap();
  const form = page.getByRole('form', { name: 'Add a handyman' });
  await form.getByLabel('Name').fill('Taylor Example');
  await form.getByLabel('Mobile').fill(MOBILE);
  await form.getByLabel('Plumbing').check();
  await form.getByLabel('General fixing').check();
  await form.getByLabel('Base postcode').fill('NG5 1AB');
  await form.getByLabel('Travel radius (miles)').fill('15');
  await expect(form.getByLabel('By text message')).toBeChecked();
  await shot(page, info, 'onboarding-01-add-a-handyman');
  await form.getByRole('button', { name: 'Add him' }).tap();

  // His Details open in the record's place: the invitation went by text, and he still needs a masked number.
  await expect(page).toHaveURL(/\/desk\/team\/[^/]+\/details$/);
  await expect(page.getByRole('heading', { name: 'Taylor Example' })).toBeVisible();
  await expect(page.getByRole('status').first()).toContainText('Invitation sent by text');
  await expect(page.getByText('He needs a masked number')).toBeVisible();
  await shot(page, info, 'onboarding-02-added-and-invited');

  // The text the fake provider carried to his phone holds his link.
  const invitation = (await (
    await request.get(`/__e2e/onboarding/invitation?to=${encodeURIComponent(MOBILE)}`)
  ).json()) as { channel: string | null; path: string | null };
  expect(invitation.channel).toBe('sms');
  expect(invitation.path).toMatch(/^\/join\/[A-Za-z0-9_-]{44}$/);

  // His phone: a login nobody has linked yet. The link signs it in as him and lands on his work.
  const phone = { ...devices['iPhone 15'], defaultBrowserType: undefined };
  const context = await browser.newContext({ ...phone, baseURL });
  await context.addInitScript(() => localStorage.setItem('iphone-person', 'newcomer'));
  const his = await context.newPage();
  await his.goto(invitation.path!);
  // He lands on the Feed, the first of his tabs.
  await expect(his).toHaveURL(/\/feed$/);
  await expect(his.getByRole('navigation').getByRole('link', { name: /Work$/ })).toBeVisible();
  await shot(his, info, 'onboarding-03-signed-in-from-the-link');

  // His own working days, from Me.
  await his.getByRole('navigation').getByRole('link', { name: /Me$/ }).tap();
  await his.getByRole('link', { name: 'My working days' }).tap();
  await expect(his.getByRole('heading', { name: 'My working days' })).toBeVisible();
  // Nothing is offered until he says. His calendar starts empty; a tap on a day makes it a full day,
  // and the days he tapped are saved together.
  const calendar = his.getByRole('list', { name: 'Calendar' });
  await expect(calendar.getByRole('button', { name: /, full day/ })).toHaveCount(0);
  const open = calendar.getByRole('button', { disabled: false });
  const days = await open.count();
  for (let index = 0; index < days; index += 1) await open.nth(index).tap();
  await expect(calendar.getByRole('button', { name: /, full day/ })).toHaveCount(days);
  await expect(his.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await shot(his, info, 'onboarding-04-days-set');

  // The real matcher now offers him a plumbing job in NG5, and it is in his new offers.
  const offer = (await (
    await request.post('/__e2e/onboarding/offer', { data: { mobile: MOBILE, skill: 'plumbing' } })
  ).json()) as { outcome: string };
  expect(offer.outcome).toBe('offered');
  // He opens his work afresh, as he would from the offer's notice.
  await his.goto('/work');
  await expect(
    his
      .getByRole('region', { name: 'New offers' })
      .getByRole('link', { name: /Fix the dripping kitchen tap/ }),
  ).toBeVisible();
  await shot(his, info, 'onboarding-05-offered');

  // His Details on Ben's desk show him signed in.
  await page.reload();
  await expect(page.getByText('Signed in').first()).toBeVisible();
  await shot(page, info, 'onboarding-06-desk-signed-in');
  await context.close();
});
