/**
 * Ben cancels a job we cannot do, before its work starts, from the job page at his desk. The
 * customer books and pays on the quote page on her phone. Then one press of Ben's frees the
 * handyman's day, closes the job as cancelled, refunds everything she paid at once, and tells her
 * and the handyman. What the browser cannot see (the ledger, the diary, the messages) is read
 * through the fixture host's doors (`cancel-fixtures.ts`).
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { openDeskCard } from './desk';

const DESK = { width: 1280, height: 800 };
const PHONE = { width: 393, height: 852 };
test.use({ viewport: DESK, isMobile: false, hasTouch: true });

const evidence = process.env.HANDY_TEST_EVIDENCE ?? 'test-results/desk-cancel-evidence';
test.beforeAll(() => mkdir(evidence, { recursive: true }));

type Job = { jobId: string; token: string };
interface Fixture {
  businessId: string;
  cancel: Record<'deposit' | 'inFull' | 'refused' | 'started', Job>;
}
/** What a cancel left behind, as the fixture host reads it. */
interface State {
  stage: string;
  closed: boolean;
  /** Taken from the customer through the provider, and given back through it, on the ledger. */
  taken: number;
  givenBack: number;
  refundsAsked: number[];
  /** The payments each refund asked was taken back from, by the provider's reference. */
  refundedFrom: string[][];
  /** The job's own payments, by the provider's reference. */
  paidWith: string[];
  bookings: { status: string; releasedReason: string | null }[];
  leads: { released: boolean; releasedReason: string | null }[];
  cards: { kind: string; assignee: string; context: Record<string, unknown> }[];
  handymanNotices: string[];
  toCustomer: string[];
  toHandyman: string[];
}

const fixture = async (request: APIRequestContext) =>
  (await (await request.get('/__e2e/fixture')).json()) as Fixture;
const stateOf = async (request: APIRequestContext, jobId: string) =>
  (await (await request.get(`/__e2e/cancel/state/${jobId}`)).json()) as State;
const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;
/** The customer's cancel message: every one starts with the apology. */
const cancelMessages = (state: State) => state.toCustomer.filter((body) => body.startsWith("We're sorry"));

/** The customer books the first day offered and pays on the provider's page, on her phone. */
async function bookAndPay(page: Page, job: Job, options: { inFull?: boolean } = {}) {
  await page.setViewportSize(PHONE);
  await page.goto(`/quote/${job.token}`);
  await page.getByRole('region', { name: 'Book and pay' }).getByRole('button', { name: /^Book/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  if (options.inFull) await sheet.getByRole('radio', { name: /in full/ }).click();
  await sheet.getByRole('button', { name: /^Pay £.*by card$/ }).click();
  await page.getByRole('button', { name: 'Pay with fake provider' }).click();
  await expect(page.getByRole('dialog', { name: /^You’re booked/ })).toBeVisible();
}

/** Ben, at his desk, on the job's page. */
async function bensJobPage(page: Page, jobId: string) {
  await page.setViewportSize(DESK);
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto(`/jobs/${jobId}`);
  await expect(page.getByRole('region', { name: 'For Ben' })).toBeVisible();
}

const panelOf = (page: Page) => page.getByRole('region', { name: 'Cancel this job' });
const confirmOf = (panel: Locator) => panel.getByRole('group', { name: 'Confirm the cancel' });
const shot = (page: Page, name: string) => page.screenshot({ path: `${evidence}/${name}.png` });

async function cancel(page: Page, picture?: string) {
  const panel = panelOf(page);
  await panel.getByRole('button', { name: 'Cancel this job' }).click();
  const confirm = confirmOf(panel);
  await expect(confirm).toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  if (picture) await shot(page, picture);
  await confirm.getByRole('button', { name: 'Cancel this job' }).click();
  return panel;
}

const cancelApi = (request: APIRequestContext, businessId: string, jobId: string) =>
  request.post(`/v1/desk/jobs/${jobId}/cancel`, {
    headers: { authorization: 'Bearer operator', 'x-handy-business': businessId },
    data: {},
  });

test('Ben cancels a paid, booked job: her deposit is refunded at once, his day is free, and both are told once', async ({
  page,
  request,
}) => {
  const { businessId, cancel: jobs } = await fixture(request);
  const job = jobs.deposit;
  await bookAndPay(page, job);
  const paid = await stateOf(request, job.jobId);
  expect(paid.taken).toBeGreaterThan(0);
  expect(paid.bookings.map((booking) => booking.status)).toContain('confirmed');

  await bensJobPage(page, job.jobId);
  const panel = panelOf(page);
  await expect(panel).toContainText(
    `The customer gets back everything they paid, ${pounds(paid.taken)}, as the Handy Guarantee promises.`,
  );
  await panel.scrollIntoViewIfNeeded();
  await shot(page, 'offered');
  await panel.getByRole('button', { name: 'Cancel this job' }).click();
  const confirm = confirmOf(panel);
  await expect(confirm).toContainText('The job is closed as cancelled. This cannot be undone.');
  await expect(confirm).toContainText(
    'Cancel Example is told he does not need to go, and his day is free again.',
  );
  await expect(confirm).toContainText(
    `Everything the customer paid, ${pounds(paid.taken)}, is refunded at once to the card they paid with.`,
  );
  await shot(page, 'confirm');
  await confirm.getByRole('button', { name: 'Cancel this job' }).click();
  await expect(panel.getByRole('status')).toHaveText(
    `Cancelled. ${pounds(paid.taken)} is refunded to the customer's card.`,
  );
  await shot(page, 'refunded');

  const after = await stateOf(request, job.jobId);
  expect([after.stage, after.closed]).toEqual(['cancelled', true]);
  expect(after.refundsAsked).toEqual([paid.taken]);
  // Taken back from her own payment for this job.
  expect(paid.paidWith).toHaveLength(1);
  expect(after.refundedFrom).toEqual([paid.paidWith]);
  expect(after.givenBack).toBe(paid.taken);
  expect(after.cards).toEqual([]);
  expect(after.bookings.filter((booking) => booking.status !== 'released')).toEqual([]);
  expect(after.bookings.map((booking) => booking.releasedReason)).toContain('job_cancelled');
  expect(after.leads.at(-1)).toEqual({ released: true, releasedReason: 'job_cancelled' });
  const told = cancelMessages(after);
  expect(told).toHaveLength(1);
  expect(told[0]).toMatch(
    new RegExp(
      `^We're sorry: we have had to cancel your booking for Fit the synthetic curtain pole on \\w+ \\d+ \\w+\\. As the Handy Guarantee promises, we are refunding everything you paid, ${pounds(paid.taken).replace('.', '\\.')}, to the card you paid with\\. It can take 5 to 10 working days to reach you\\.$`,
    ),
  );

  // The handyman's notice, sent as the worker sends what the cancel queued.
  expect(after.handymanNotices).toContain('job_cancelled');
  const notified = await (await request.post(`/__e2e/cancel/notify/${job.jobId}`)).json();
  expect(notified.results.map((result: { outcome: string }) => result.outcome)).toEqual(['sent']);
  const toHim = (await stateOf(request, job.jobId)).toHandyman;
  expect(toHim).toHaveLength(1);
  expect(toHim[0]).toMatch(
    /^A job of yours has been cancelled\. You do not need to go on .+\. Fit the synthetic curtain pole in .+\. \S*\/days$/,
  );
  expect(toHim[0]).not.toContain('£');

  // Once is all: the page no longer offers it, the API refuses a second, and nothing more goes.
  await page.reload();
  await expect(page.getByRole('region', { name: 'For Ben' })).toBeVisible();
  await expect(panelOf(page)).toHaveCount(0);
  await shot(page, 'after-reload');
  const again = await cancelApi(request, businessId, job.jobId);
  expect([again.status(), await again.json()]).toEqual([409, { error: 'not_cancellable' }]);
  await request.post(`/__e2e/cancel/notify/${job.jobId}`);
  const last = await stateOf(request, job.jobId);
  expect(last.refundsAsked).toEqual([paid.taken]);
  expect(last.givenBack).toBe(paid.taken);
  expect(cancelMessages(last)).toHaveLength(1);
  expect(last.toHandyman).toHaveLength(1);
});

test('a job paid in full, over £250, is refunded at once with nothing left for the founder', async ({
  page,
  request,
}) => {
  const job = (await fixture(request)).cancel.inFull;
  await bookAndPay(page, job, { inFull: true });
  const paid = await stateOf(request, job.jobId);
  expect(paid.taken).toBeGreaterThan(25_000);

  await bensJobPage(page, job.jobId);
  const panel = await cancel(page, 'in-full-confirm');
  await expect(panel.getByRole('status')).toHaveText(
    `Cancelled. ${pounds(paid.taken)} is refunded to the customer's card.`,
  );
  await shot(page, 'in-full-refunded');

  const after = await stateOf(request, job.jobId);
  expect(after.refundsAsked).toEqual([paid.taken]);
  expect(after.givenBack).toBe(paid.taken);
  expect(after.cards).toEqual([]);
});

test('a refund the provider refuses leaves the cancel standing and the refused refund on Ben’s list, which he closes once he has refunded it another way', async ({
  page,
  request,
}) => {
  const job = (await fixture(request)).cancel.refused;
  await bookAndPay(page, job);
  const paid = await stateOf(request, job.jobId);
  await request.post(`/__e2e/cancel/refunds/${job.jobId}`, { data: { fail: 'insufficient_funds' } });

  await bensJobPage(page, job.jobId);
  const panel = await cancel(page);
  await expect(panel.getByRole('status')).toHaveText(
    'Cancelled, but the payment provider has not confirmed the refund. It is on your list, with the reason.',
  );
  await shot(page, 'refused');

  const held = await stateOf(request, job.jobId);
  expect([held.stage, held.closed]).toEqual(['cancelled', true]);
  expect(held.refundsAsked).toEqual([paid.taken]);
  // Nothing is posted as given back until the provider confirms it.
  expect(held.givenBack).toBe(0);
  expect(held.cards).toEqual([
    {
      kind: 'refund',
      assignee: 'desk',
      context: expect.objectContaining({
        amountPence: paid.taken,
        guarantee: true,
        refundAttempt: expect.objectContaining({ reason: 'cancelled' }),
        refundFailed: 'insufficient_funds',
      }),
    },
  ]);
  expect(cancelMessages(held)).toHaveLength(1);

  // The provider takes refunds again, but a refused refund is never asked for again under a new key,
  // since a part of it the provider can still make may sit beside the refused one. The card says the
  // provider refused it and offers no Refund: Ben refunds it another way, then closes the card, which
  // asks the provider for nothing.
  await request.post(`/__e2e/cancel/refunds/${job.jobId}`, { data: { fail: null } });
  await page.setViewportSize(PHONE);
  const card = await openDeskCard(page, (within) =>
    within.getByRole('button', { name: 'Close, handled another way', exact: true }),
  );
  await expect(
    card.getByText(
      `The payment provider refused this refund of ${pounds(paid.taken)}. Refund it another way, then close this card.`,
    ),
  ).toBeVisible();
  await expect(card.getByRole('button', { name: /Refund/ })).toHaveCount(0);
  await shot(page, 'refund-card');
  const closed = page.waitForResponse(
    (response) => response.url().endsWith('/resolve') && response.request().method() === 'POST',
  );
  await card.getByRole('button', { name: 'Close, handled another way', exact: true }).tap();
  expect((await closed).status()).toBe(200);

  const after = await stateOf(request, job.jobId);
  expect(after.refundsAsked).toEqual([paid.taken]);
  expect(after.givenBack).toBe(0);
  expect(after.cards).toEqual([]);
});

test('once the handyman has set off it is not offered, and the API refuses it with nothing changed', async ({
  page,
  request,
}) => {
  const { businessId, cancel: jobs } = await fixture(request);
  const job = jobs.started;
  await bookAndPay(page, job);
  const paid = await stateOf(request, job.jobId);
  // His app's On my way.
  expect((await request.post(`/__e2e/cancel/set-off/${job.jobId}`)).ok()).toBe(true);

  await bensJobPage(page, job.jobId);
  await expect(panelOf(page)).toHaveCount(0);
  await shot(page, 'set-off');
  const refused = await cancelApi(request, businessId, job.jobId);
  expect([refused.status(), await refused.json()]).toEqual([409, { error: 'not_cancellable' }]);

  const after = await stateOf(request, job.jobId);
  expect([after.stage, after.closed]).toEqual(['in_progress', false]);
  expect(after.refundsAsked).toEqual([]);
  expect(after.givenBack).toBe(0);
  expect(after.taken).toBe(paid.taken);
  expect(after.bookings.map((booking) => booking.status)).toContain('confirmed');
  expect(cancelMessages(after)).toEqual([]);
  expect(after.handymanNotices).not.toContain('job_cancelled');
});
