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
  // The Email tab's name carries its unread count when there is one.
  for (const name of ['Stage', 'Handyman', 'Email', 'Latest', 'Whose turn']) {
    const tab = activity.getByRole('button', { name: new RegExp(`^${name}`) });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    const box = (await tab.boundingBox())!;
    expect(box.x, `${name} starts inside the panel`).toBeGreaterThanOrEqual(panel.x);
    expect(box.x + box.width, `${name} ends inside the panel`).toBeLessThanOrEqual(panel.x + panel.width);
  }
});

// The hub (ruling 290): the top bar reaches every view, Settings opens in the middle of Today and
// closes back to the cards, Vitals lists both weeks, and each old address lands where its work is.
test('Ben works the whole desk from Today: its four views, Settings on the stage, Vitals and the old addresses', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk');
  const bar = page.getByRole('banner');
  const views = bar.getByRole('navigation', { name: 'Desk views' });
  const view = (name: string) => views.getByRole('link', { name: new RegExp(`^${name}`) });
  await expect(views.getByRole('link')).toHaveText(['Cards', 'Pipeline', 'Team', 'Landlords']);
  await expect(view('Cards')).toHaveAttribute('aria-current', 'page');

  await view('Pipeline').click();
  await expect(page).toHaveURL('/desk/pipeline');
  await expect(view('Pipeline')).toHaveAttribute('aria-current', 'page');
  // Away from the cards, their tab says how many customers wait on him.
  await expect(view('Cards')).toHaveText(/^Cards \d+ waiting on you$/);
  await view('Team').click();
  await expect(page).toHaveURL('/desk/team');
  await expect(page.getByRole('region', { name: 'Handymen', exact: true })).toBeVisible();
  await view('Landlords').click();
  await expect(page).toHaveURL('/desk/landlords');
  await expect(view('Landlords')).toHaveAttribute('aria-current', 'page');

  // Settings: a sheet over the cards, listing what Ben may open (Review included) and none of the founder's other pages.
  await bar.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL('/desk/settings');
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  const menu = settings.getByRole('navigation', { name: 'Settings', exact: true });
  await expect(menu.getByRole('link')).toHaveText([
    'Calendar and offers',
    'Knowledge base',
    'Erase a person',
    'Review',
    'Operate',
    'Oversee',
  ]);
  await expect(menu.getByRole('link', { name: 'Calendar and offers' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await menu.getByRole('link', { name: 'Knowledge base' }).click();
  await expect(page).toHaveURL('/desk/knowledge');
  await expect(menu.getByRole('link', { name: 'Knowledge base' })).toHaveAttribute('aria-current', 'page');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL('/desk');
  await expect(settings).toHaveCount(0);

  const vitals = bar.getByLabel('Vitals', { exact: true });
  await vitals.locator('summary').click();
  const weeks = vitals.getByRole('table', { name: 'Last week against the week before' });
  await expect(weeks.getByRole('rowheader')).toHaveText(['Enquiries', 'Quotes booked', 'Paid in']);
  await expect(vitals.getByRole('link', { name: 'Open your week' })).toHaveCount(0);

  for (const [address, name] of [
    ['/desk/jobs', 'Pipeline'],
    ['/desk/handymen', 'Team'],
  ] as const) {
    await page.goto(address);
    await expect(view(name)).toHaveAttribute('aria-current', 'page');
  }
  const activity = page.getByRole('region', { name: 'Activity', exact: true });
  for (const [address, tab] of [
    ['/desk/activity', 'Latest'],
    ['/desk/email', 'Email'],
  ] as const) {
    await page.goto(address);
    await expect(activity.getByRole('button', { name: new RegExp(`^${tab}`) })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  await page.goto('/desk/brief');
  await expect(page.getByRole('region', { name: "This morning's brief" })).toBeVisible();
  await page.goto('/desk/payouts');
  await expect(page.getByRole('region', { name: 'Payments', exact: true })).toBeVisible();
  // A page that left the desk is the founder's alone.
  await page.goto('/desk/metrics');
  await expect(page.getByText('There is nothing at this address')).toBeVisible();
});

// The home record (hub plan, piece 4): a landlord's home opens in the middle of Today with the rails
// folded away, and Close returns to the cards.
test('Ben opens a home from the Landlords view onto the stage and closes back to the cards', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk/landlords');
  await page.getByRole('link', { name: /Priya Shah/ }).click();
  const elm = page.getByRole('listitem').filter({ hasText: '14 Elm Road' });
  await elm.getByRole('link', { name: 'Open the home record' }).click();
  await expect(page).toHaveURL(/\/desk\/homes\/[0-9a-f-]+$/);
  const home = page.getByRole('region', { name: 'Home', exact: true });
  await expect(home.getByRole('heading', { name: /14 Elm Road/ })).toBeVisible();
  await expect(home.getByRole('link', { name: 'Priya Shah' })).toBeVisible();
  await expect(home.getByText('Maya Example')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Activity', exact: true })).toBeHidden();
  await home.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL('/desk');
  await expect(home).toHaveCount(0);
});
