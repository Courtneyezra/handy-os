/**
 * What a homeowner's Your homes account gives them, on an iPhone. Intent: the approved perks answer:
 * Book again in one tap from Your homes and from the job's own link, with the address and the words
 * about getting in already on file; the perks said on Home, in the customer look. The customer pays
 * through the fake provider's page and the text is read from the fixture host's messages. Nothing
 * here prices, charges or uses a card. Everyone is invented.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

type Job = { jobId: string; token: string };

const textsOf = async (request: APIRequestContext, jobId: string) =>
  ((await (await request.get(`/__e2e/cancel/texts/${jobId}`)).json()) as { texts: string[] }).texts;

const jobs = async (request: APIRequestContext) =>
  (
    (await (await request.get('/__e2e/fixture')).json()) as {
      cancel: Record<'againHome' | 'againLink', Job>;
    }
  ).cancel;

/** Pays the job on its page, keeps it in Your homes, says how to get in, and returns the texted link. */
async function paidAndKept(page: Page, request: APIRequestContext, job: Job) {
  await page.goto(`/quote/${job.token}`);
  await page.getByRole('region', { name: 'Book and pay' }).getByRole('button', { name: /^Book/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  await sheet.getByRole('button', { name: /^Pay £.*by card$/ }).click();
  await page.getByRole('button', { name: 'Pay with fake provider' }).click();
  const booked = page.getByRole('dialog', { name: /^You’re booked/ });
  await expect(booked).toBeVisible();
  await booked.getByRole('button', { name: 'See my booking' }).tap();
  await expect(booked).toBeHidden();
  expect((await request.post(`/__e2e/cancel/heard/${job.jobId}`)).ok()).toBe(true);
  const keep = page.getByRole('region', { name: 'Keep this job in Your homes' });
  await keep.scrollIntoViewIfNeeded();
  await keep.getByRole('button', { name: 'Keep this job' }).tap();
  await expect(page.getByRole('heading', { name: 'Kept in Your homes' })).toBeVisible();
  const link = (await textsOf(request, job.jobId))
    .map((body) => /\/landlord\/([\w-]+)/.exec(body)?.[1])
    .find(Boolean);
  expect(link).toBeTruthy();
  return link!;
}

test('books a finished job again in one tap from Your homes, and reads the perks on Home', async ({
  page,
  request,
}) => {
  const job = (await jobs(request)).againHome;
  const link = await paidAndKept(page, request, job);
  expect((await request.post(`/__e2e/cancel/finish/${job.jobId}`)).ok()).toBe(true);

  await page.goto(`/landlord/${link}`);
  await expect(page.getByRole('heading', { level: 2, name: 'What your account gives you' })).toBeVisible();
  await expect(page.getByText('Book again in one tap')).toBeVisible();
  await expect(page.getByText(/Say yes to offers and news when you book/)).toBeVisible();

  await page.getByRole('navigation', { name: 'Your homes' }).getByRole('link', { name: 'Jobs' }).tap();
  const again = page.getByRole('region', { name: /^Book .*Mend the synthetic gate latch.* again$/ });
  await expect(again).toContainText('is asked first');
  await again.getByLabel(/Anything different/).fill('Now the other gate too.');
  await again.getByRole('button', { name: 'Book again' }).tap();
  await expect(again.getByRole('status')).toContainText('We have it');

  // The one tap opened one repeat job, which no second tap repeats, and it reads as started on reload.
  await page.reload();
  await expect(again.getByRole('status')).toContainText('We have it');
  await expect(again.getByRole('button', { name: 'Book again' })).toHaveCount(0);
});

test('books a finished job again from its own link, once, with no payment taken', async ({
  page,
  request,
}) => {
  const job = (await jobs(request)).againLink;
  await paidAndKept(page, request, job);
  const before = (await (await request.get(`/__e2e/cancel/state/${job.jobId}`)).json()) as {
    taken: number;
    paidWith: string[];
  };
  expect((await request.post(`/__e2e/cancel/finish/${job.jobId}`)).ok()).toBe(true);

  await page.goto(`/quote/${job.token}`);
  const again = page.getByRole('region', { name: 'Book this again' });
  await again.scrollIntoViewIfNeeded();
  await again.getByRole('button', { name: 'Book again' }).tap();
  await expect(again.getByRole('status')).toContainText('We have it');

  const after = (await (await request.get(`/__e2e/cancel/state/${job.jobId}`)).json()) as typeof before;
  expect(after.taken).toBe(before.taken);
  expect(after.paidWith).toEqual(before.paidWith);
});
