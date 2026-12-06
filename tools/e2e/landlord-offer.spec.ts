import { devices, test, expect, type Page, type TestInfo } from '@playwright/test';

async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}

// Invented: Ofcom drama numbers, nobody's.
const MOBILE = '07700 900871';
const TENANT = '07700 900872';

// A landlord fills in the offer page's form, which texts their own link; the same number again makes no
// second person; and the link opens slides that add a home and its tenant. The form's post is made
// as the page makes it, since the website itself is not part of this harness.
test('a landlord joins from the offer form and adds a home and tenant on the link’s slides', async ({
  request,
  browser,
  baseURL,
}, info) => {
  const { businessId } = (await (await request.get('/__e2e/fixture')).json()) as { businessId: string };
  const post = (over: Record<string, unknown> = {}) =>
    request.post(`/public/v1/landlord-offer/${businessId}`, {
      data: {
        submissionId: crypto.randomUUID(),
        name: 'Jo Example',
        mobile: MOBILE,
        kind: 'landlord',
        homes: 2,
        callFirst: false,
        elapsedMs: 9000,
        ...over,
      },
    });
  const link = async () =>
    (await (await request.get(`/__e2e/landlord-link?to=${encodeURIComponent(MOBILE)}`)).json()) as {
      texts: number;
      path: string | null;
    };

  expect((await post()).status()).toBe(200);
  const first = await link();
  expect(first.texts).toBe(1);
  expect(first.path).toMatch(/^\/landlord\//);

  // The same number again: still one person, and no second text within the hour.
  expect((await post({ name: 'Joanne Example' })).status()).toBe(200);
  expect((await link()).texts).toBe(1);

  const phone = { ...devices['iPhone 15'], defaultBrowserType: undefined };
  const context = await browser.newContext({ ...phone, baseURL });
  const his = await context.newPage();
  await his.goto(first.path!);
  await expect(his.getByRole('heading', { name: 'Hello Jo Example' })).toBeVisible();
  await shot(his, info, 'landlord-offer-01-welcome');
  await his.getByRole('button', { name: 'Start' }).tap();

  const home = his.getByRole('form', { name: 'Add a home' });
  await home.getByLabel('Address').fill('21 Sample Road, Nottingham, NG5 1AA');
  await shot(his, info, 'landlord-offer-02-home');
  await home.getByRole('button', { name: 'Next' }).tap();

  const tenants = his.getByRole('form', { name: 'Add the tenants' });
  await tenants.getByLabel("Tenant's name").fill('Sam Example');
  await tenants.getByLabel("Tenant's phone").fill(TENANT);
  await shot(his, info, 'landlord-offer-03-tenant');
  await tenants.getByRole('button', { name: 'Save this home' }).tap();

  const done = his.getByRole('list', { name: 'Homes you have added' });
  await expect(done).toContainText('21 Sample Road');
  await expect(done).toContainText('Sam Example');
  await shot(his, info, 'landlord-offer-04-saved');

  await his.getByRole('button', { name: "I'm done" }).tap();
  await expect(his.getByRole('list', { name: 'Homes you have added' })).toContainText('21 Sample Road');
  await context.close();
});
