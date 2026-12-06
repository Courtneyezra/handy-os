import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { apiOrigin, productionOrigin } from './addresses';

// The production entry (src/main.tsx) as built and deployed: the notice is a page of its own there,
// read with nobody signed in, and each customer page links to it. This build has no login provider
// configured at all, so nothing on these pages can be behind a session.
test.use({ baseURL: productionOrigin });

interface Fixture {
  businessId: string;
  productionQuote: { token: string };
}
const fixtureOf = async (request: { get(url: string): Promise<{ json(): Promise<unknown> }> }) =>
  (await request.get(`${apiOrigin}/__e2e/fixture`).then((response) => response.json())) as Fixture;

async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}

const NOTICE = { level: 1, name: /^How .+ uses your information$/ } as const;

/** Tap a link to the notice, which opens beside the page, and give back the page it opened. */
async function openNotice(page: Page, link: ReturnType<Page['getByRole']>): Promise<Page> {
  await expect(link).toHaveAttribute('href', '/privacy');
  await link.scrollIntoViewIfNeeded();
  const [notice] = await Promise.all([page.context().waitForEvent('page'), link.tap()]);
  await expect(notice.getByRole('heading', NOTICE)).toBeVisible();
  return notice;
}

test('anyone can read the privacy notice, signed out', async ({ page }, info) => {
  await page.goto('/privacy');
  await expect(page.getByRole('heading', NOTICE)).toBeVisible();
  await shot(page, info, 'the privacy notice');
  // The business has set no privacy contact, so the notice gives the desk and makes no address up.
  const contact = page.getByRole('group', { name: 'Privacy contact' });
  await expect(contact).toContainText('ask our desk and it will pass on your request');
  await expect(contact.getByRole('link', { name: 'message us on WhatsApp' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/44\d+$/,
  );
  await expect(contact).not.toContainText('@');
  // The retention sweep is off for this business, so no period is promised.
  await expect(page.getByRole('region', { name: 'How long we keep it' })).toContainText(
    'We do not remove it automatically after a set period.',
  );
  // The processors are the register's, and the complaint line is kept.
  const providers = page.getByRole('list', { name: 'Service providers' });
  await expect(providers.getByRole('listitem').filter({ hasText: 'Twilio' })).toBeVisible();
  await expect(providers.getByRole('listitem').filter({ hasText: 'Stripe' })).toBeVisible();
  await expect(page.getByRole('link', { name: "Information Commissioner's Office" })).toHaveAttribute(
    'href',
    'https://ico.org.uk/make-a-complaint/',
  );
  await contact.scrollIntoViewIfNeeded();
  await shot(page, info, 'the contact and the complaint line');
});

test('the quote page links to the privacy notice, at its foot and at the pay step', async ({
  page,
  request,
}, info) => {
  const fixture = await fixtureOf(request);
  await page.goto(`/quote/${fixture.productionQuote.token}`);
  const book = page.getByRole('region', { name: 'Book and pay' }).getByRole('button', { name: /^Book/ });
  await expect(book).toBeVisible();
  const foot = page.getByRole('contentinfo').getByRole('link', { name: 'Privacy notice' });
  await foot.scrollIntoViewIfNeeded();
  await shot(page, info, 'the link at the foot of the quote');
  await (await openNotice(page, foot)).close();

  await book.tap();
  const review = page.getByRole('dialog', { name: 'Book your visit' });
  await expect(review).toBeVisible();
  const atPay = review.getByRole('link', { name: 'Privacy notice' });
  await atPay.scrollIntoViewIfNeeded();
  await shot(page, info, 'the link at the pay step');
  await (await openNotice(page, atPay)).close();
});

test('the enquiry form links to the privacy notice, beside Send and at its foot', async ({
  page,
  request,
}, info) => {
  const fixture = await fixtureOf(request);
  await page.goto(`/enquire/${fixture.businessId}`);
  const form = page.getByRole('form', { name: 'Tell us about the job' });
  const besideSend = form.getByRole('link', { name: 'Privacy notice' });
  await expect(form.getByRole('button', { name: 'Send' })).toBeVisible();
  await besideSend.scrollIntoViewIfNeeded();
  await shot(page, info, 'the link beside Send');
  await (await openNotice(page, besideSend)).close();
  // What she had typed is still there when she comes back: the notice opened beside the form.
  await form.getByLabel('Postcode').fill('NG1 1AA');
  const atFoot = page.getByRole('contentinfo').getByRole('link', { name: 'How we use your information' });
  await (await openNotice(page, atFoot)).close();
  await expect(form.getByLabel('Postcode')).toHaveValue('NG1 1AA');
});
