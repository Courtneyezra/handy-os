import { devices, test, expect, type Page, type TestInfo } from '@playwright/test';

// The root test project has no DOM lib; describe only the browser APIs used here.
interface BrowserElement {
  ownerDocument: {
    defaultView: { getComputedStyle(element: unknown): { animationName: string; opacity: string } };
  };
}

async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}

// Invented: Ofcom drama numbers, nobody's.
const MOBILE = '07700 900871';
const TENANT = '07700 900872';

// A landlord fills in the offer page's form, which texts their own link; the same number again makes no
// second person; and the link opens Your homes on slides that add a home and its tenant, with the plan
// joined from there as far as the payment page (piece 1 of the approved plan for landlords without a
// login: "texted link, slides, Plan up to the payment page"). The form's post is made as the page makes
// it, since the website itself is not part of this harness, and the provider's page is a stand-in.
test('a landlord joins from the offer form, adds a home on the link’s slides and takes the plan', async ({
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
  // The link's token has left the address; the session's cookie holds it.
  await expect(his).toHaveURL(/\/my-homes$/);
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
  const tabs = his.getByRole('navigation', { name: 'Your homes' });
  await expect(his.getByRole('heading', { name: 'Hello Jo' })).toBeVisible();
  await shot(his, info, 'landlord-offer-05-your-homes');

  // The session outlives a reload, which the token in the address no longer helps with.
  await his.reload();
  await tabs.getByRole('link', { name: 'Plan' }).tap();
  const join = his.getByRole('form', { name: 'Join the plan' });
  await expect(join).toContainText('21 Sample Road');
  await join.getByLabel('I agree to these terms').check();
  await shot(his, info, 'landlord-offer-06-plan');
  await his.route('https://pay.example.invalid/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>The payment page</h1>' }),
  );
  await join.getByRole('button', { name: 'Save my card and pay' }).tap();
  await expect(his.getByRole('heading', { name: 'The payment page' })).toBeVisible();
  await context.close();
});

// A landlord who asks their phone for less motion gets the slides at rest: no slide-in and no house
// building itself. The same slides with the setting off do animate, so the check can fail.
test('the slides hold still when the browser asks for reduced motion', async ({
  request,
  browser,
  baseURL,
}, info) => {
  const { businessId } = (await (await request.get('/__e2e/fixture')).json()) as { businessId: string };
  const mobile = '07700 900881';
  await request.post(`/public/v1/landlord-offer/${businessId}`, {
    data: {
      submissionId: crypto.randomUUID(),
      name: 'Kim Example',
      mobile,
      kind: 'landlord',
      homes: 1,
      callFirst: false,
      elapsedMs: 9000,
    },
  });
  const { path } = (await (
    await request.get(`/__e2e/landlord-link?to=${encodeURIComponent(mobile)}`)
  ).json()) as {
    path: string;
  };
  const phone = { ...devices['iPhone 15'], defaultBrowserType: undefined };
  const animated = async (reducedMotion: 'reduce' | 'no-preference') => {
    const context = await browser.newContext({ ...phone, baseURL, reducedMotion });
    const page = await context.newPage();
    await page.goto(path);
    await page.getByRole('button', { name: 'Start' }).tap();
    const home = page.getByRole('form', { name: 'Add a home' });
    await home.getByLabel('Address').fill('3 Sample Close, Nottingham, NG5 1AA');
    await home.getByRole('button', { name: 'Next' }).tap();
    await expect(page.getByRole('form', { name: 'Add the tenants' })).toBeVisible();
    const style = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => {
          const { ownerDocument } = element as unknown as BrowserElement;
          const computed = ownerDocument.defaultView.getComputedStyle(element);
          return { animationName: computed.animationName, opacity: computed.opacity };
        });
    const names = [];
    for (const selector of ['.hs-ob-slide', '.hs-ob-roof', '.hs-ob-door']) {
      names.push((await style(selector)).animationName);
    }
    const opacity = (await style('.hs-ob-slide')).opacity;
    if (reducedMotion === 'reduce') await shot(page, info, 'landlord-offer-reduced-motion');
    await context.close();
    return { names, opacity };
  };

  const still = await animated('reduce');
  expect(still.names).toEqual(['none', 'none', 'none']);
  expect(still.opacity).toBe('1');
  const moving = await animated('no-preference');
  expect(moving.names).toEqual(['hs-ob-in', 'hs-ob-roof', 'hs-ob-door']);
});
