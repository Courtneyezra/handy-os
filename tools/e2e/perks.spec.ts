/**
 * What a homeowner's Handy Home account gives them, on an iPhone. Intent: the approved perks answer:
 * Book again in one tap from Handy Home and from the job's own link, with the address and the words
 * about getting in already on file; the perks said on Home, in the customer look. The customer pays
 * through the fake provider's page and the text is read from the fixture host's messages. Each journey
 * has a customer of its own, so no account, number or message is shared. Nothing here prices, charges
 * or uses a card: what the tap made is read back from the fixture host. Everyone is invented.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

type Job = { jobId: string; token: string };

const textsOf = async (request: APIRequestContext, jobId: string) =>
  ((await (await request.get(`/__e2e/cancel/texts/${jobId}`)).json()) as { texts: string[] }).texts;

type Repeats = { repeats: number; bodies: string[]; money: number };
const repeatsOf = async (request: APIRequestContext, jobId: string) =>
  (await (await request.get(`/__e2e/cancel/repeat/${jobId}`)).json()) as Repeats;

const jobs = async (request: APIRequestContext) =>
  (
    (await (await request.get('/__e2e/fixture')).json()) as {
      cancel: Record<'againHome' | 'againLink' | 'againOther', Job>;
    }
  ).cancel;

/** Pays the job on its page, keeps it in Handy Home, says how to get in, and returns the texted link. */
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
  const keep = page.getByRole('region', { name: 'Keep this job in Handy Home' });
  await keep.scrollIntoViewIfNeeded();
  await keep.getByRole('button', { name: 'Keep this job' }).tap();
  await expect(page.getByRole('heading', { name: 'Kept in Handy Home' })).toBeVisible();
  const link = (await textsOf(request, job.jobId))
    .map((body) => /\/handy-home\/([\w-]+)/.exec(body)?.[1])
    .findLast(Boolean);
  expect(link).toBeTruthy();
  return link!;
}

test('books a finished job again in one tap from Handy Home, with the saved words and no money taken', async ({
  page,
  request,
}) => {
  const job = (await jobs(request)).againHome;
  const link = await paidAndKept(page, request, job);
  expect((await request.post(`/__e2e/cancel/finish/${job.jobId}`)).ok()).toBe(true);

  await page.goto(`/handy-home/${link}`);
  await expect(page.getByRole('heading', { level: 2, name: 'What your account gives you' })).toBeVisible();
  await expect(page.getByText('Book again in one tap')).toBeVisible();
  await expect(page.getByText(/Say yes to offers and news when you book/)).toBeVisible();

  // The words the tap fills in are the ones saved for the home.
  const nav = page.getByRole('navigation', { name: 'Handy Home' });
  await nav.getByRole('link', { name: 'Your home' }).tap();
  await page.getByLabel('Getting in').fill('Side gate is open.');
  await page.getByLabel('Parking').fill('Park on the drive.');
  await page.getByRole('button', { name: 'Save' }).tap();
  await expect(page.getByRole('status')).toContainText('Saved for every visit');

  await nav.getByRole('link', { name: 'Jobs' }).tap();
  const again = page.getByRole('region', { name: /^Book .*Mend the synthetic gate latch.* again$/ });
  await expect(again).toContainText('Getting in: Side gate is open.');
  await expect(again).toContainText('is asked first');
  await again.getByLabel(/Anything different/).fill('Now the other gate too.');
  await again.getByRole('button', { name: 'Book again' }).tap();
  await expect(again.getByRole('status')).toContainText('We have it');

  const made = await repeatsOf(request, job.jobId);
  expect(made.repeats).toBe(1);
  expect(made.bodies).toHaveLength(1);
  expect(made.bodies[0]).toContain('Now the other gate too.');
  expect(made.bodies[0]).toContain('Getting in: Side gate is open.');
  expect(made.bodies[0]).toContain('Parking: Park on the drive.');
  expect(made.money).toBe(0);

  // It reads as started after a reload, and a second tap is not offered.
  await page.reload();
  await expect(again.getByRole('status')).toContainText('We have it');
  await expect(again.getByRole('button', { name: 'Book again' })).toHaveCount(0);
  expect((await repeatsOf(request, job.jobId)).repeats).toBe(1);
});

test('books a finished job again from its own link only for the account that holds it, once, with no payment taken', async ({
  page,
  request,
}) => {
  const job = (await jobs(request)).againLink;
  const link = await paidAndKept(page, request, job);
  const before = (await (await request.get(`/__e2e/cancel/state/${job.jobId}`)).json()) as {
    taken: number;
    paidWith: string[];
  };
  expect((await request.post(`/__e2e/cancel/finish/${job.jobId}`)).ok()).toBe(true);

  // Without a Handy Home session the link keeps its ordinary ask and offers no tap.
  await page.context().clearCookies();
  await page.goto(`/quote/${job.token}`);
  await expect(page.getByRole('link', { name: /Book again . ask for the same handyman/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Book this again' })).toHaveCount(0);

  // Another homeowner's Handy Home session on this link offers no tap and starts nothing: the ordinary ask stays.
  const other = (await jobs(request)).againOther;
  const otherLink = await paidAndKept(page, request, other);
  await page.context().clearCookies();
  await page.goto(`/handy-home/${otherLink}`);
  await expect(page.getByRole('heading', { level: 2, name: 'What your account gives you' })).toBeVisible();
  await page.goto(`/quote/${job.token}`);
  await expect(page.getByRole('link', { name: /Book again . ask for the same handyman/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Book this again' })).toHaveCount(0);
  expect((await repeatsOf(request, job.jobId)).repeats).toBe(0);
  await page.context().clearCookies();

  // The session that holds the job is offered the tap in its place, and only the tap.
  await page.goto(`/handy-home/${link}`);
  await expect(page.getByRole('heading', { level: 2, name: 'What your account gives you' })).toBeVisible();
  await page.goto(`/quote/${job.token}`);
  const again = page.getByRole('region', { name: 'Book this again' });
  await again.scrollIntoViewIfNeeded();
  await expect(page.getByRole('link', { name: /Book again . ask for the same handyman/ })).toHaveCount(0);
  await again.getByRole('button', { name: 'Book again' }).tap();
  await expect(again.getByRole('status')).toContainText('We have it');

  const made = await repeatsOf(request, job.jobId);
  expect(made.repeats).toBe(1);
  expect(made.money).toBe(0);
  const after = (await (await request.get(`/__e2e/cancel/state/${job.jobId}`)).json()) as typeof before;
  expect(after.taken).toBe(before.taken);
  expect(after.paidWith).toEqual(before.paidWith);
});
