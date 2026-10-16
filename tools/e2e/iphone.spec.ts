import { test, expect, type Page, type TestInfo } from '@playwright/test';

interface Fixture {
  businessId: string;
  quote: { token: string; jobId: string };
  draft: { jobId: string };
  dashboard: { jobs: { worktop: string } };
}
async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}
async function person(page: Page, name: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
}

// Each test writes to jobs no other test touches, so any one can run alone; the file runs in order on one worker.
test('customer and handyman: quote, deposit, visit, extra work, photos, receipt, balance and repeat', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await page.goto(`/quote/${fixture.quote.token}`);
  await expect(page.getByRole('button', { name: 'Book and pay the deposit' })).toBeVisible();
  await shot(page, info, '01-customer-quote');
  await page.locator('button.hs-slot').first().tap();
  await page.getByRole('button', { name: /Morning/ }).tap();
  await shot(page, info, '02-customer-date');
  await page.getByRole('button', { name: /Book.*pay/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByRole('region', { name: 'Your booking' })).toBeVisible();
  await shot(page, info, '03-customer-deposit-booked');
  await person(page, 'visit');
  await page.goto('/day');
  await expect(page.getByRole('heading', { name: /today/i }).first()).toBeVisible();
  await shot(page, info, '04-handyman-day');
  await page.goto(`/jobs/${fixture.quote.jobId}`);
  const message = page.getByRole('link', { name: 'Message', exact: true });
  await expect(message).toBeVisible();
  const messageBox = (await message.boundingBox())!;
  expect(messageBox.width).toBeGreaterThanOrEqual(44);
  expect(messageBox.height).toBeGreaterThanOrEqual(44);
  await message.tap();
  await expect(page.getByRole('heading', { name: 'Messages', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Need access', exact: true }).tap();
  await expect(page.getByText('Sent. She sees it from the Handy number.')).toBeVisible();
  await shot(page, info, 'handyman-conversation');
  await page.getByRole('link', { name: 'Back', exact: true }).tap();
  await page.getByRole('button', { name: "I'm on my way" }).tap();
  await shot(page, info, '05-handyman-on-way');
  await page.getByRole('button', { name: "I'm here" }).tap();
  await shot(page, info, '06-handyman-arrived');
  await page.getByText('Found more work', { exact: true }).tap();
  await page.getByLabel('What else is needed').fill('Fit an extra shelf');
  await page.getByRole('button', { name: 'Send the extra work' }).tap();
  await expect(page.getByText('Sent. She gets a fixed price to accept before you start.')).toBeVisible();
  await shot(page, info, '07-handyman-extra-work');
  await page.goto(`/quote/${fixture.quote.token}`);
  await expect(page.getByText('At yours', { exact: true })).toBeVisible();
  await shot(page, info, 'customer-track-arrival');
  await page.getByRole('button', { name: /Yes, do the extra/ }).tap();
  await expect(page.getByRole('region', { name: 'Extra work' })).toHaveCount(0);
  await shot(page, info, '08-customer-extra-work-accepted');
  await page.goto(`/jobs/${fixture.quote.jobId}`);
  // Generated single-pixel PNG: no customer photograph or external image host.
  const photo = {
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  };
  await page.getByText('Add a receipt', { exact: true }).tap();
  await page.getByLabel('Material name').fill('Synthetic fixings');
  await page.getByLabel('Quantity', { exact: true }).fill('1');
  await page.getByLabel('What you paid for each, in pounds').fill('2');
  await page.getByLabel('Receipt photo').setInputFiles(photo);
  await page.getByRole('button', { name: 'Add the receipt' }).tap();
  await expect(page.getByLabel('Material name')).toHaveValue('');
  await shot(page, info, '09-handyman-receipt');
  const before = page.getByLabel(/^Before photo for/);
  for (let index = 0; index < (await before.count()); index++) await before.nth(index).setInputFiles(photo);
  const after = page.getByLabel(/^After photo for/);
  for (let index = 0; index < (await after.count()); index++) await after.nth(index).setInputFiles(photo);
  const confirmation = page.getByLabel('I confirm the work is complete');
  const confirmationLabel = confirmation.locator('..');
  const confirmationBox = (await confirmationLabel.boundingBox())!;
  expect(confirmationBox.width).toBeGreaterThanOrEqual(44);
  expect(confirmationBox.height).toBeGreaterThanOrEqual(44);
  await confirmationLabel.tap();
  await expect(confirmation).toBeChecked();
  await shot(page, info, '10-handyman-photos');
  await expect(confirmation).toBeChecked();
  await page.getByRole('button', { name: 'Finish job' }).tap();
  await expect(
    page.getByText('You have signed off. Waiting for the customer to confirm the work.'),
  ).toBeVisible();
  await shot(page, info, '11-handyman-finished');
  await person(page, 'operator');
  await page.goto('/desk');
  const receipt = page.locator('.hs-ex').filter({ hasText: 'Synthetic fixings' });
  await receipt.getByRole('button', { name: 'Done', exact: true }).tap();
  await expect(receipt).toHaveCount(0);
  await shot(page, info, 'receipt-checked');
  await page.goto(`/quote/${fixture.quote.token}`);
  await expect(page.getByRole('link', { name: /Pay.*balance/ })).toHaveCount(0);
  await shot(page, info, 'customer-awaiting-signoff');
  await page.getByRole('button', { name: 'I confirm the work is complete' }).tap();
  await expect(page.getByRole('link', { name: /Pay.*balance/ })).toBeVisible();
  await shot(page, info, 'customer-signed-invoice-ready');
  const bill = await request.post('/__e2e/present-balance');
  expect(bill.ok()).toBe(true);
  await page.goto(`/quote/${fixture.quote.token}`);
  await page.getByRole('link', { name: /Pay.*balance/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByText('Nothing left to pay.')).toBeVisible();
  await shot(page, info, '12-customer-balance-paid');
  await expect(page.getByRole('link', { name: 'Book again · ask for the same handyman' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/.*Book%20again/,
  );
  await shot(page, info, '13-customer-book-again');
});

test('handyman accepts an offer and approves a quote', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await person(page, 'handyman');
  await page.goto('/work');
  await page.getByRole('region', { name: 'New offers' }).getByRole('link').first().tap();
  await expect(page.getByRole('region', { name: 'New job offer' })).toBeVisible();
  await shot(page, info, 'handyman-offer');
  const offerUrl = page.url();
  await page.getByRole('button', { name: 'Accept job' }).tap();
  await expect(page.getByRole('button', { name: 'Accept job' })).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText("It's yours");
  await expect(page.getByRole('status').getByRole('button')).toHaveCount(0);
  await shot(page, info, 'handyman-offer-accepted');
  await expect(page.getByRole('navigation', { name: 'Quote pages' })).toBeVisible();
  await expect(page).toHaveURL(offerUrl);
  await shot(page, info, 'handyman-offer-real-quote-destination');
  await page.goto(`/jobs/${fixture.draft.jobId}`);
  await expect(page.getByRole('heading', { name: /Your pay/ })).toHaveCount(0);
  await expect(
    page.getByRole('navigation', { name: 'Your app' }).getByRole('link', { name: /Messages/ }),
  ).toBeVisible();
  await expect(page.locator(`a[href='/jobs/${fixture.draft.jobId}/messages']`)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Not sure|Visit/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'More time', exact: true }).tap();
  await page.getByRole('button', { name: 'Less time', exact: true }).tap();
  const material = page.getByRole('button', { name: /^Edit materials for/ });
  await expect(page.getByRole('region', { name: 'Assumptions', exact: true })).toContainText(
    'The isolation valve works.',
  );
  await expect(page.getByRole('region', { name: 'Assumptions', exact: true })).toHaveCSS(
    'color',
    'rgb(203, 213, 225)',
  );
  const firstMaterialY = (await material.boundingBox())!.y;
  await material.tap();
  const materialsSheet = page.getByRole('dialog', { name: 'Materials' });
  await expect(materialsSheet).toBeVisible();
  await expect(materialsSheet.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await shot(page, info, 'handyman-materials-sheet');
  await materialsSheet.getByRole('button', { name: 'Done', exact: true }).tap();
  await expect(material).toBeFocused();
  await shot(page, info, 'handyman-quote-line');
  while (await page.getByRole('button', { name: 'Next line', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'Next line', exact: true }).tap();
    await expect(material).toBeVisible();
    await expect(page.getByRole('region', { name: 'Assumptions', exact: true })).toHaveCount(0);
    expect(Math.abs((await material.boundingBox())!.y - firstMaterialY)).toBeLessThan(2);
  }
  await page.getByRole('button', { name: 'Review quote', exact: true }).tap();
  await expect(page.getByRole('button', { name: 'Send quote', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Not included', exact: true })).toContainText(
    'Making good the tiles.',
  );
  await expect(page.getByRole('region', { name: 'Not included', exact: true })).toHaveCSS(
    'color',
    'rgb(71, 85, 105)',
  );
  await shot(page, info, 'handyman-check-quote');
  await page.getByRole('button', { name: 'Send quote', exact: true }).tap();
  await expect(page.getByText(/Approved\. The customer has the link/)).toBeVisible();
  await shot(page, info, 'handyman-quote-approved');
});

test('Ben sees exceptions and the 8am brief; founder sees the week', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await person(page, 'operator');
  await page.goto('/desk');
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible();
  await shot(page, info, 'ben-exceptions');
  const fence = page.locator('.hs-ex').filter({ hasText: 'Repair the garden fence' });
  await fence.getByRole('combobox', { name: /^Handyman/ }).selectOption({ label: 'Test Handyman' });
  await fence.getByRole('button', { name: 'Assign', exact: true }).tap();
  await expect(fence).toHaveCount(0);
  await shot(page, info, 'ben-assigned');
  await page.goto(`/jobs/${fixture.dashboard.jobs.worktop}`);
  await page.getByRole('button', { name: 'Open a complaint' }).tap();
  await expect(page.getByText('The complaint is on your queue.')).toBeVisible();
  await page.goto('/desk');
  const complaint = page
    .locator('.hs-ex')
    .filter({ has: page.getByLabel('What you did to put it right (include any refund or return visit)') });
  await complaint
    .getByLabel('What you did to put it right (include any refund or return visit)')
    .fill('Synthetic check completed; arranged a return visit.');
  await complaint.getByRole('button', { name: 'Close it', exact: true }).tap();
  await expect(complaint).toHaveCount(0);
  await shot(page, info, 'ben-complaint-resolved');
  await page.goto('/desk/brief');
  await expect(page.getByRole('heading', { name: '8am brief' })).toBeVisible();
  await shot(page, info, 'ben-8am-brief');
  await person(page, 'owner');
  await page.goto('/founder');
  await expect(page.getByRole('heading', { name: 'Your week' })).toBeVisible();
  await shot(page, info, 'founder-week');
});
