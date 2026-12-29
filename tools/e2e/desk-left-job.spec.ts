/**
 * A handyman started a job and left it, and another finished it. Ben, on the job's page at his
 * desk, sets a part of the first handyman's agreed pay from £0 up to it: a figure he types, never
 * one worked out from time. The fixture host builds each job through the services (`left-job-fixtures.ts`).
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: true });

const evidence = process.env.HANDY_TEST_EVIDENCE ?? 'test-results/desk-left-job-evidence';
test.beforeAll(() => mkdir(evidence, { recursive: true }));

interface Fixture {
  businessId: string;
  leftJob: Record<'onMyWay' | 'zero' | 'refusal' | 'paperwork' | 'held', string>;
}
interface State {
  payouts: { party: string; labour: number }[];
  waived: number;
}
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

test('a handyman who only set off is shown his agreed row, and Ben’s £40 part is approved and paid out as £40', async ({
  page,
  request,
}) => {
  const { leftJob } = await fixture(request);
  const part = await bensJobPage(page, leftJob.onMyWay);
  await expect(part).toContainText('He agreed to £88.00');
  await part.getByLabel(/Part to pay him/).fill('40');
  await page.screenshot({ path: `${evidence}/on-my-way-before-approval.png` });
  await part.getByRole('button', { name: /^Approve part for / }).click();
  await expect(part.getByRole('status')).toHaveText('Part decided.');
  await expect(page.getByRole('region', { name: /^Payment to / })).toBeVisible();
  expect((await stateOf(request, leftJob.onMyWay)).payouts.map((row) => row.labour)).toEqual([4_000]);
  await page.screenshot({ path: `${evidence}/on-my-way-approved.png` });
});

test('a figure above his agreed row cannot be sent', async ({ page, request }) => {
  const { leftJob } = await fixture(request);
  const part = await bensJobPage(page, leftJob.refusal);
  await part.getByLabel(/Part to pay him/).fill('88.01');
  await expect(part.getByRole('button', { name: /^Approve part for / })).toBeDisabled();
});

test('a caller without the approval right is refused, and nothing is paid', async ({ request }) => {
  const { businessId, leftJob } = await fixture(request);
  const headers = { 'x-handy-business': businessId };
  // The handyman's own sign-in holds no approval right, so the route turns him away.
  const refused = await request.post(`/v1/desk/jobs/${leftJob.refusal}/left-job-part`, {
    headers: { ...headers, authorization: 'Bearer handyman' },
    data: { contractorPartyId: '00000000-0000-4000-8000-000000000001', partPence: 1_000 },
  });
  expect(refused.status()).toBe(403);
  expect((await stateOf(request, leftJob.refusal)).payouts).toEqual([]);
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
  await page.screenshot({ path: `${evidence}/zero-after-reload.png` });
});

test('missing paperwork holds a positive part but not a decision of £0', async ({ page, request }) => {
  const { leftJob } = await fixture(request);
  const part = await bensJobPage(page, leftJob.paperwork);
  const send = part.getByRole('button', { name: /^Approve part for / });
  await part.getByLabel(/Part to pay him/).fill('10');
  await expect(send).toBeDisabled();
  await page.screenshot({ path: `${evidence}/paperwork-positive-held.png` });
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
  await page.screenshot({ path: `${evidence}/held-both-blocked.png` });
  expect(await stateOf(request, leftJob.held)).toEqual({ payouts: [], waived: 0 });
});
