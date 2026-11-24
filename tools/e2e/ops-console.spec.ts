import { expect, test, type Page, type Locator } from '@playwright/test';

interface Fixture {
  businessId: string;
  inboxJobId: string;
  refundQuote: { jobId: string; token: string };
}
/** The sheet a row of Needs you opens over the lanes. */
const deskSheet = (page: Page) => page.getByRole('dialog', { name: 'Needs you' });

/**
 * Ben's overview at /desk, with one card found among the rows of Needs you. A row is one customer's
 * stack (the founder, 23 Nov 2026): it opens a sheet holding all of that customer's cards, the first
 * open and the older ones folded. The rows are tried in turn; every fold is opened, the outer one
 * first, and the card is found by what it says. What only the sheet says (its heading, the job under
 * it) is about the stack's first card. Returns that card alone, so what is done next is done to it.
 */
async function openDeskCard(page: Page, matches: (within: Page | Locator) => Locator): Promise<Locator> {
  await page.goto('/desk');
  const lane = page.getByRole('region', { name: 'Needs you' });
  await expect(lane).toBeVisible();
  const rows = lane.locator('button.dv-row');
  await expect(rows.first()).toBeVisible();
  const sheet = deskSheet(page);
  const total = await rows.count();
  for (let index = 0; index < total; index += 1) {
    await rows.nth(index).tap();
    await expect(sheet).toBeVisible();
    for (const fold of ['details.dv-older', 'details.dv-more']) {
      const shut = sheet.locator(`${fold}:not([open]) > summary`);
      while ((await shut.count()) > 0) await shut.first().tap();
    }
    const cards = sheet.locator('.dk-decide > .dv-slim, .dk-decide > .dv-older > ol > li');
    const said = cards.filter({ has: matches(page) });
    if ((await said.count()) > 0) return said.first();
    if ((await matches(sheet).count()) > 0) return cards.first();
    await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(sheet).toHaveCount(0);
  }
  throw new Error('No card in Needs you matches');
}

async function person(page: Page, name: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
}

test('the desk bar leads the content, and metrics and autonomy sit under More, Builder tools, on iPhone', async ({
  page,
}) => {
  await person(page, 'owner');
  await page.goto('/desk');
  const navigation = page.getByRole('navigation', { name: 'Desk', exact: true });
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  const navBox = (await navigation.boundingBox())!;
  const headingBox = (await page.getByRole('heading', { name: 'Today', exact: true }).boundingBox())!;
  expect(navBox.y).toBeGreaterThanOrEqual(0);
  expect(navBox.y + navBox.height).toBeLessThan(headingBox.y);
  await expect(navigation.getByRole('link', { name: 'Today', exact: true })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Metrics', exact: true })).toBeHidden();
  await navigation.getByText('More', { exact: true }).tap();
  const advanced = navigation.getByRole('group', { name: 'Builder tools', exact: true });
  const metrics = advanced.getByRole('link', { name: 'Metrics', exact: true });
  await metrics.tap();
  await expect(page.getByRole('heading', { name: 'Metrics', exact: true })).toBeVisible();
  const values = page.getByRole('list', { name: 'Metrics', exact: true });
  await expect(values.getByRole('listitem')).toHaveCount(8);
  await expect(values.getByRole('listitem', { name: 'Time to quote sent', exact: true })).toContainText(
    'Target: Under 2 working hours, median',
  );
  await expect(values.getByRole('listitem', { name: 'Exceptions per week', exact: true })).toContainText(
    'Target: Falling',
  );
  await expect(
    values.getByRole('listitem', { name: 'Exceptions per week', exact: true }).locator('.v'),
  ).toHaveText('0');
  await expect(page.getByRole('region', { name: 'Week by week' })).toContainText('Time to quote sent');
  // Opening a page closes the menu; open it again and the page is marked as the one open.
  await navigation.getByText('More', { exact: true }).tap();
  await expect(metrics).toHaveAttribute('aria-current', 'page');
  await advanced.getByRole('link', { name: 'Autonomy', exact: true }).tap();
  await expect(page.getByRole('heading', { name: 'Autonomy', exact: true })).toBeVisible();
  await expect(
    page.getByText('Recorded levels govern the lead agent’s actions.', { exact: false }),
  ).toBeVisible();
});

test('founder promotes an eligible segment and the level persists after reload', async ({ page }) => {
  await person(page, 'owner');
  await page.goto('/desk/ladder');
  const rung = page.getByRole('listitem', {
    name: 'transition.not_serviceable in plumbing_minor',
    exact: true,
  });
  await expect(rung).toContainText('100 decisions, 100 reviewed');
  await expect(rung).toContainText('Approval recorded');
  await rung.getByRole('button', { name: 'Promote', exact: true }).tap();
  await expect(rung).toContainText('Auto recorded');
  await expect(rung.getByRole('button', { name: 'Promote', exact: true })).toBeDisabled();
  await page.reload();
  await expect(rung).toContainText('Auto recorded');
});

test('Ben sees the weekly payout run reconciled with the ledger', async ({ page }) => {
  await person(page, 'operator');
  await page.goto('/desk/payouts');
  const runs = page.getByRole('region', { name: 'Weekly runs', exact: true });
  const run = runs.getByRole('listitem').filter({ hasText: 'Run of 2026-10-09' });
  await expect(run).toContainText('Reconciled to the ledger');
  await expect(run).toContainText('1 sent for £50.00, ledger £50.00');
  await page.reload();
  await expect(run).toContainText('Reconciled to the ledger');
});

test('customer corrects an incomplete enquiry and submits it through the real form route', async ({
  page,
  request,
}) => {
  const fixture = (await (await request.get('/__e2e/fixture')).json()) as Fixture;
  await page.goto(`/enquire/${fixture.businessId}`);
  await page.getByLabel('What needs doing', { exact: true }).fill('Put up two synthetic shelves.');
  await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await expect(page.getByRole('alert')).toContainText('Add the postcode');
  await expect(page.getByRole('alert')).toContainText('Add a phone number or an email address');
  await expect(page.getByLabel('What needs doing', { exact: true })).toHaveValue(
    'Put up two synthetic shelves.',
  );
  await page.getByLabel('Your name', { exact: true }).fill('Enquiry Example');
  await page.getByLabel('Email', { exact: true }).fill('enquiry-example@example.invalid');
  await page.getByLabel('Postcode', { exact: true }).fill('NG5 1AA');
  await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await expect(page.getByRole('heading', { name: "We've got it", exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText("We'll reply by email.");
});

test('handyman opens a conversation from his inbox, sends a reply and returns to its preview', async ({
  page,
  request,
}) => {
  const fixture = (await (await request.get('/__e2e/fixture')).json()) as Fixture;
  await person(page, 'handyman');
  await page.goto('/messages');
  const conversation = page.locator(`a[href="/jobs/${fixture.inboxJobId}/messages?from=messages"]`);
  await expect(conversation).toContainText('Test Customer');
  await conversation.tap();
  await page
    .getByLabel('Message Test Customer', { exact: true })
    .fill('I will bring the synthetic shelf fixings.');
  await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await expect(page.getByRole('status')).toContainText('Sent. She sees it from the Handy number.');
  await page.getByRole('link', { name: 'Back to Messages', exact: true }).tap();
  await expect(conversation).toContainText('You: I will bring the synthetic shelf fixings.');
  await page.reload();
  await expect(conversation).toContainText('You: I will bring the synthetic shelf fixings.');
});

test('Ben requests a refund with a reason and resolves it from the queue', async ({ page, request }) => {
  const { refundQuote } = (await (await request.get('/__e2e/fixture')).json()) as Fixture;
  await page.goto(`/quote/${refundQuote.token}`);
  await page.getByRole('region', { name: 'Book and pay' }).getByRole('button', { name: /^Book/ }).tap();
  await page
    .getByRole('dialog', { name: 'Review and pay' })
    .getByRole('button', { name: /^Pay £.*by card$/ })
    .tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
  await person(page, 'operator');
  await page.goto(`/jobs/${refundQuote.jobId}`);
  const ask = page.getByRole('button', { name: 'Ask for a refund', exact: true });
  await page.getByLabel('Refund, in pounds', { exact: true }).fill('1');
  await expect(ask).toBeDisabled();
  await page.getByLabel('Why the refund is given').selectOption('quality');
  await expect(page.getByLabel('Why the refund is given')).toHaveValue('quality');
  await ask.tap();
  await expect(page.getByText('The refund is on your queue.', { exact: true })).toBeVisible();
  const refund = await openDeskCard(page, (card) => card.getByText('A refund of £1.00 was asked for.'));
  await expect(refund).toContainText('A refund of £1.00 was asked for.');
  await refund.getByLabel('Why the refund is given').selectOption('quality');
  await expect(refund.getByLabel('Why the refund is given')).toHaveValue('quality');
  await refund.getByRole('button', { name: 'Refund the customer', exact: true }).tap();
  await expect(deskSheet(page).getByText('A refund of £1.00 was asked for.')).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Needs you' }).getByText('Repair the synthetic cupboard'),
  ).toHaveCount(0);
});
