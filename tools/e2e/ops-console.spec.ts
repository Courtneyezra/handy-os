import { expect, test, type Page } from '@playwright/test';
import { deskCard, openDeskCard } from './desk';

interface Fixture {
  businessId: string;
  inboxJobId: string;
  refundQuote: { jobId: string; token: string };
}
async function person(page: Page, name: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
}

test('the desk bar leads the content, and metrics and autonomy are reached from Settings, The business, on iPhone', async ({
  page,
}) => {
  await person(page, 'owner');
  await page.goto('/desk');
  const bar = page.getByRole('banner');
  const panels = page.getByRole('button', { name: /^Activity/ });
  await expect(panels).toBeVisible();
  const barBox = (await bar.boundingBox())!;
  const contentBox = (await panels.boundingBox())!;
  expect(barBox.y).toBeGreaterThanOrEqual(0);
  // The bar's padding is inside its box, so the bar ends exactly where the content starts.
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(contentBox.y);
  // The builder's tools are not on the desk itself: Settings lists them under The business.
  await expect(page.getByRole('link', { name: 'Metrics', exact: true })).toHaveCount(0);
  await bar.getByRole('link', { name: 'Settings', exact: true }).tap();
  const business = page.getByRole('group', { name: 'The business', exact: true });
  await business.getByRole('link', { name: 'Metrics', exact: true }).tap();
  await expect(page).toHaveURL('/desk/metrics');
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
  // Back on the desk, Settings is where the next tool is found.
  await page.goto('/desk/settings');
  await business.getByRole('link', { name: 'Autonomy', exact: true }).tap();
  await expect(page.getByRole('heading', { name: 'Autonomy', exact: true })).toBeVisible();
  await expect(
    page.getByText('Recorded levels govern the lead agent’s actions.', { exact: false }),
  ).toBeVisible();
});

test('founder promotes an eligible segment and the level persists after reload', async ({ page }) => {
  await person(page, 'owner');
  await page.goto('/desk/ladder');
  const rung = page.getByRole('listitem', {
    name: 'propose_close in plumbing_minor',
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
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  await expect(
    sheet.getByText(/^By paying, you ask us to start within your 14-day cancellation period/),
  ).toBeVisible();
  await sheet.getByRole('button', { name: /^Book and pay £.*$/ }).tap();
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
  const refund = await openDeskCard(page, (card) =>
    card.getByRole('button', { name: 'Refund £1.00', exact: true }),
  );
  await expect(refund).toContainText('Asked for£1.00');
  await refund.getByLabel('Why the refund is given').selectOption('quality');
  await expect(refund.getByLabel('Why the refund is given')).toHaveValue('quality');
  await refund.getByRole('button', { name: 'Refund £1.00', exact: true }).tap();
  await expect(deskCard(page).getByRole('button', { name: 'Refund £1.00', exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: /^Activity/ }).tap();
  const waiting = page.getByRole('region', { name: 'Waiting on you', exact: true });
  // The row that is always there once the queue has been read.
  await expect(waiting.getByRole('button', { name: 'Opening invoices' })).toBeVisible();
  await expect(waiting.getByText('Repair the synthetic cupboard')).toHaveCount(0);
});
