/**
 * A handyman started a job and left it, and another finished it. Ben, on the job's page at his
 * desk, sets a part of the first handyman's agreed pay from £0 up to it: a figure he types, never
 * one worked out from time. The fixture host builds each job through the services (`left-job-fixtures.ts`).
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { deskCard } from './desk';

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: true });

const evidence = process.env.HANDY_TEST_EVIDENCE ?? 'test-results/desk-left-job-evidence';
test.beforeAll(() => mkdir(evidence, { recursive: true }));

interface Fixture {
  businessId: string;
  leftJobPayee: string;
  leftJob: Record<
    'onMyWay' | 'zero' | 'refusal' | 'permission' | 'paperwork' | 'held' | 'queue' | 'anomaly',
    string
  >;
}
interface State {
  payouts: { party: string; labour: number }[];
  waived: number;
}
const shotOf = (section: Locator, name: string) => section.screenshot({ path: `${evidence}/${name}.png` });
const fixture = async (request: APIRequestContext) =>
  (await (await request.get('/__e2e/fixture')).json()) as Fixture;
const stateOf = async (request: APIRequestContext, jobId: string) =>
  (await (await request.get(`/__e2e/left-job/state/${jobId}`)).json()) as State;

async function bensJobPage(page: Page, jobId: string) {
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto(`/jobs/${jobId}`);
  await expect(page.getByRole('region', { name: 'For Ben' })).toBeVisible();
  const part = page.getByRole('region', { name: /^Part for / });
  await expect(part).toBeVisible();
  return part;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('a handyman who only set off is shown his agreed row, and Ben’s £40 part is approved as a £40 payable, with nothing paid yet', async ({
  page,
  request,
}) => {
  const { leftJob } = await fixture(request);
  const part = await bensJobPage(page, leftJob.onMyWay);
  await expect(part).toContainText('He agreed to £88.00');
  await part.getByLabel(/Part to pay him/).fill('40');
  await shotOf(part, 'on-my-way-before-approval');
  await part.getByRole('button', { name: /^Approve part for / }).click();
  await expect(part.getByRole('status')).toHaveText('Part decided.');
  const payment = page.getByRole('region', { name: /^Payment to / });
  await expect(payment).toContainText('Handyman pay £40.00');
  await expect(payment).toContainText('Paid £0.00');
  expect((await stateOf(request, leftJob.onMyWay)).payouts.map((row) => row.labour)).toEqual([4_000]);
  await shotOf(part, 'on-my-way-approved-part');
  await shotOf(payment, 'on-my-way-approved-payment');
});

test('a figure above his agreed row cannot be sent', async ({ page, request }) => {
  const { leftJob } = await fixture(request);
  const part = await bensJobPage(page, leftJob.refusal);
  await part.getByLabel(/Part to pay him/).fill('88.01');
  await expect(part.getByRole('button', { name: /^Approve part for / })).toBeDisabled();
});

test('a caller without the approval right is refused, and the same request from Ben is accepted', async ({
  request,
}) => {
  const { businessId, leftJob, leftJobPayee } = await fixture(request);
  const jobId = leftJob.permission;
  const post = (as: string) =>
    request.post(`/v1/desk/jobs/${jobId}/left-job-part`, {
      headers: { 'x-handy-business': businessId, authorization: `Bearer ${as}` },
      data: { contractorPartyId: leftJobPayee, partPence: 1_000 },
    });
  // The handyman's own sign-in holds no approval right: nothing is paid and no decision is recorded.
  expect((await post('handyman')).status()).toBe(403);
  expect(await stateOf(request, jobId)).toEqual({ payouts: [], waived: 0 });
  expect((await post('operator')).status()).toBe(200);
  expect((await stateOf(request, jobId)).payouts.map((row) => row.labour)).toEqual([1_000]);
});

test('Ben’s decision of £0 survives a reload and makes no payable', async ({ page, request }) => {
  const { leftJob } = await fixture(request);
  const part = await bensJobPage(page, leftJob.zero);
  await part.getByLabel(/Part to pay him/).fill('0');
  await part.getByRole('button', { name: /^Approve part for / }).click();
  await expect(part.getByText(/^Decided: nothing is paid to /)).toBeVisible();
  await page.reload();
  const again = page.getByRole('region', { name: /^Part for / });
  await expect(again.getByText(/^Decided: nothing is paid to /)).toBeVisible();
  await expect(again.getByLabel(/Part to pay him/)).toHaveCount(0);
  await expect(page.getByRole('region', { name: /^Payment to / })).toHaveCount(0);
  expect(await stateOf(request, leftJob.zero)).toEqual({ payouts: [], waived: 1 });
  await shotOf(again, 'zero-after-reload-decision');
});

test('missing paperwork holds a positive part but not a decision of £0', async ({ page, request }) => {
  const { leftJob } = await fixture(request);
  const part = await bensJobPage(page, leftJob.paperwork);
  const send = part.getByRole('button', { name: /^Approve part for / });
  await part.getByLabel(/Part to pay him/).fill('10');
  await expect(send).toBeDisabled();
  await shotOf(part, 'paperwork-positive-held');
  await part.getByLabel(/Part to pay him/).fill('0');
  await expect(send).toBeEnabled();
  await send.click();
  await expect(part.getByText(/^Decided: nothing is paid to /)).toBeVisible();
  expect(await stateOf(request, leftJob.paperwork)).toEqual({ payouts: [], waived: 1 });
});

test('a held job blocks both a part and a decision of £0', async ({ page, request }) => {
  const { leftJob } = await fixture(request);
  const part = await bensJobPage(page, leftJob.held);
  const send = part.getByRole('button', { name: /^Approve part for / });
  await part.getByLabel(/Part to pay him/).fill('10');
  await expect(send).toBeDisabled();
  await part.getByLabel(/Part to pay him/).fill('0');
  await expect(send).toBeDisabled();
  await shotOf(part, 'held-both-blocked');
  expect(await stateOf(request, leftJob.held)).toEqual({ payouts: [], waived: 0 });
});

test('the part waits in Owed money and Payments due under its own name and amount, and the reversal form names whose payout it reverses', async ({
  page,
  request,
}) => {
  const { businessId, leftJob, leftJobPayee } = await fixture(request);
  const approved = await request.post(`/v1/desk/jobs/${leftJob.queue}/left-job-part`, {
    headers: { 'x-handy-business': businessId, authorization: 'Bearer operator' },
    data: { contractorPartyId: leftJobPayee, partPence: 4_000 },
  });
  expect(approved.status()).toBe(200);
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk/payouts');
  const owed = page.getByRole('heading', { name: 'Owed money' }).locator('xpath=ancestor::div[1]');
  // The lead's row for the same job names another handyman and owes nothing yet: only the part's row names him.
  const partRow = (within: Locator) =>
    within
      .getByRole('listitem')
      .filter({ hasText: 'Plane the synthetic door' })
      .filter({ hasText: 'Test Handyman' });
  await expect(partRow(owed)).toHaveCount(1);
  await expect(partRow(owed)).toContainText('Owed £32.00');
  await shotOf(partRow(owed), 'owed-money-with-part');

  await page.goto('/desk');
  await page
    .getByRole('button', { name: /Payments due/ })
    .first()
    .click();
  const due = page.getByRole('region', { name: 'Payments due' });
  await expect(partRow(due)).toHaveCount(1);
  await expect(partRow(due)).toContainText('£32.00');
  await shotOf(partRow(due), 'payments-due-with-part');

  await page.goto('/desk');
  const card = deskCard(page);
  await expect(card).toContainText('Replace the synthetic skirting');
  await expect(card).toContainText('Reversing takes the £32.00 payout to Test Handyman');
  const form = card.getByRole('form', { name: 'Reverse the payout' });
  await expect(form).toBeVisible();
  await shotOf(form, 'anomaly-reversal-form');
  await shotOf(card, 'anomaly-card');
});
