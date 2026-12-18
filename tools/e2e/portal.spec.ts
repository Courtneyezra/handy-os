/**
 * A homeowner keeps a paid job in Handy Home, on an iPhone. Intent: the approved homeowner-portal plan:
 * after paying, the booked page offers one tap; it texts a 30-day private link to the number the job
 * was booked with; the link opens Handy Home with the job, its day and who is coming; Message Handy
 * opens a chat with the job named; leaving closes the link. The customer pays through the fake
 * provider's page; the text is read from the fixture host's messages. Everyone here is invented.
 */
import { expect, test, type APIRequestContext } from '@playwright/test';

const textsOf = async (request: APIRequestContext, jobId: string) =>
  ((await (await request.get(`/__e2e/cancel/texts/${jobId}`)).json()) as { texts: string[] }).texts;

test('a homeowner pays, keeps the job in Handy Home, opens it on the texted link and leaves', async ({
  page,
  request,
}) => {
  const { cancel } = (await (await request.get('/__e2e/fixture')).json()) as {
    cancel: { kept: { jobId: string; token: string } };
  };
  const job = cancel.kept;

  await page.goto(`/quote/${job.token}`);
  await page.getByRole('region', { name: 'Book and pay' }).getByRole('button', { name: /^Book/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  await sheet.getByRole('button', { name: /^Pay £.*by card$/ }).click();
  await page.getByRole('button', { name: 'Pay with fake provider' }).click();
  const booked = page.getByRole('dialog', { name: /^You’re booked/ });
  await expect(booked).toBeVisible();
  await booked.getByRole('button', { name: 'See my booking' }).tap();
  await expect(booked).toBeHidden();

  // The link goes only to the number the job's own messages came from, so the customer has written about it.
  expect((await request.post(`/__e2e/cancel/heard/${job.jobId}`)).ok()).toBe(true);
  const keep = page.getByRole('region', { name: 'Keep this job in Handy Home' });
  await keep.scrollIntoViewIfNeeded();
  await keep.getByRole('button', { name: 'Keep this job' }).tap();
  await expect(page.getByRole('heading', { name: 'Kept in Handy Home' })).toBeVisible();

  // The booked page's second ask: words for the visit, offered back to the homeowner in Your home.
  const form = page.locator('form.kp');
  await form.getByRole('textbox').nth(0).fill('Side gate is open; key under the blue pot.');
  await form.getByRole('button', { name: 'Save' }).tap();
  const saved = page.locator('section.kp', { hasText: 'Saved for this visit' });
  await expect(saved.getByRole('status')).toHaveText(
    'Saved for this visit. Confirm it in Handy Home to use it every time.',
  );
  await expect(saved).toContainText('Side gate is open; key under the blue pot.');

  const link = (await textsOf(request, job.jobId))
    .map((body) => /\/handy-home\/([\w-]+)/.exec(body)?.[1])
    .find(Boolean);
  expect(link).toBeTruthy();

  await page.goto(`/handy-home/${link}`);
  await expect(page.getByRole('navigation', { name: 'Handy Home' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Your next visit' })).toBeVisible();
  await expect(page.getByText('Hang the synthetic shelf').first()).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/handy-home');
  await expect(page.getByRole('link', { name: 'Message Handy' }).first()).toHaveAttribute(
    'href',
    /About%20my%20job%3A(%20|\+)Hang(%20|\+)the(%20|\+)synthetic(%20|\+)shelf/,
  );

  // The cookie the link set resumes Handy Home through the browser's own entry, with no link in the address.
  await page.goto('/handy-home');
  await expect(page.getByRole('heading', { level: 2, name: 'Your next visit' })).toBeVisible();

  // The landlords' own address does not open this page: Handy Home's cookie is for its own door only.
  await page.goto('/my-homes');
  await expect(page.getByRole('navigation', { name: 'Handy Home' })).toHaveCount(0);
  await page.goto('/handy-home');
  await expect(page.getByRole('heading', { level: 2, name: 'Your next visit' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Handy Home' }).getByRole('link', { name: 'Your home' }).tap();
  // Offered for confirmation, not yet the home's own words: the visit-only note is printed with the field.
  await expect(page.getByRole('note')).toContainText('They are used for that visit only');
  await expect(page.getByLabel('Getting in')).toHaveValue('Side gate is open; key under the blue pot.');

  await page.getByRole('navigation', { name: 'Handy Home' }).getByRole('link', { name: 'Account' }).tap();
  await page.getByRole('button', { name: 'Leave Handy Home' }).tap();
  await page.getByRole('button', { name: 'Yes, close my account' }).tap();
  await expect(page.getByText('You have closed your private page')).toBeVisible();
  expect((await request.post('/public/v1/handy-home-session', { data: { token: link } })).status()).toBe(404);
  // The landlords' session never knew this link.
  expect((await request.post('/public/v1/landlord-session', { data: { token: link } })).status()).toBe(404);
});
