import { test, expect, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

/**
 * The redesigned quote page (the price-first page) as a customer opens it on a phone, and the
 * founder's switch back to the original page as a variation. Both come from the approved quote page
 * redesign, which goes ahead only while the original page can still be chosen.
 *
 * The first two journeys only read a quote no journey books. The third changes a business setting,
 * which moves every quote link of that business, so it has the fixture host's second business to
 * itself: no other journey opens a quote there.
 */
interface Fixture {
  waysChoice: { token: string };
  switchBack: { businessId: string; quote: { token: string } };
}
const fixtureOf = async (request: APIRequestContext) =>
  (await (await request.get('/__e2e/fixture')).json()) as Fixture;
async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}
const priceCard = (page: Page) => page.getByRole('region', { name: 'Your price' });
const bookBar = (page: Page) => page.getByRole('region', { name: 'Book and pay' });
/** Only the redesigned page has it: the one line of proof under Book. */
const proofLine = (page: Page) => page.getByRole('list', { name: 'What stands behind this price' });
/** Only the original page has it: the box of promises on its price card. */
const protectionBox = (page: Page) => page.getByRole('region', { name: 'Handy booking protection' });

// Intent: on a 390 by 844 phone the first screen shows the total, the jobs, the ways to book and
// Book. Three jobs and three ways to book is the tallest quote the fixtures hold.
test('the first phone screen holds the total, the jobs, the ways to book and Book', async ({
  page,
  request,
}, info) => {
  const fixture = await fixtureOf(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/quote/${fixture.waysChoice.token}`);
  const jobs = priceCard(page).getByRole('list', { name: 'The jobs on your quote' });
  const ways = priceCard(page).getByRole('radiogroup', { name: 'How would you like to book?' });
  await expect(jobs).toContainText('Ease the sticking back door');
  await expect(ways.getByRole('radio')).toHaveCount(3);
  const book = bookBar(page).getByRole('button', { name: /^Book/ });
  await expect(book).toBeInViewport({ ratio: 1 });
  await page.evaluate('document.fonts.ready');
  // Nothing has been scrolled: this is the screen the link opens on.
  expect(await page.evaluate('window.scrollY')).toBe(0);
  const barTop = (await bookBar(page).boundingBox())!.y;
  expect(barTop).toBeLessThan(844);
  for (const part of [page.getByTestId('quote-total'), jobs, ways]) {
    const box = (await part.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(barTop);
  }
  await shot(page, info, 'price-first-01-first-screen');
});

// Intent: the redesign's words. No handyman checks a quote, so none is said to have; each promise is
// said once; and what a customer asks before paying is answered on the page, the cancellation terms
// in the business's own words. Nothing on the page names AI pricing.
test('the page names who is coming, says its promises once and answers what she asks before paying', async ({
  page,
  request,
}, info) => {
  const fixture = await fixtureOf(request);
  await page.goto(`/quote/${fixture.waysChoice.token}`);
  await expect(proofLine(page)).toBeVisible();
  const body = page.locator('body');
  await expect(body).not.toContainText(/Checked by|has checked your quote|Looked over your job/);
  await expect(body).not.toContainText(/Handy AI|AI pric|priced by AI/i);
  await expect(page.getByText('Who is coming', { exact: true })).toBeVisible();
  // The original page's three places for its promises are one section here.
  await expect(protectionBox(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Buy cheap, buy twice.' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'A cheap handyman is a gamble.' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What every Handy job comes with' })).toHaveCount(1);
  const next = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'What happens after you book' }),
  });
  await expect(next.getByRole('listitem')).toHaveCount(3);
  await next.scrollIntoViewIfNeeded();
  await shot(page, info, 'price-first-02-what-happens-next');
  const answers = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Before you book' }),
  });
  // Moving a day is the booking rule's own: free until 24 hours before, then £15.
  await expect(answers).toContainText('Free up to 24 hours before your visit, then £15.');
  // The fixture business has set no cancellation terms of its own, so the page says the defaults.
  await expect(answers).toContainText(
    'Cancel more than 48 hours before your booked day and you get your full deposit back; inside 48 hours the deposit is kept.',
  );
  await expect(answers).toContainText('We price it and you say yes before it starts.');
  await answers.scrollIntoViewIfNeeded();
  await shot(page, info, 'price-first-03-before-you-book');
});

/** The founder chooses the page every quote link opens, through the preview, on the who-books screen. */
async function makeStandardPage(page: Page, name: 'Express page' | 'Price-first page') {
  await page.goto('/founder/bookings');
  await page.getByRole('button', { name: 'Change the standard page or which tests run' }).tap();
  const form = page.getByRole('form', { name: 'Change quote page tests' });
  await form.getByLabel(/^Standard page/).selectOption({ label: name });
  await form.getByRole('button', { name: 'Preview the change' }).tap();
  await form.getByRole('button', { name: 'Make it live' }).tap();
  await expect(page.getByText(`Standard page: ${name}`)).toBeVisible();
}

// Intent: the redesign goes ahead only if the founder can switch back to the original page as a
// variation. One setting moves every quote link to the original page, whole, and back again.
test('the founder switches every quote link back to the original page, and forward again', async ({
  page,
  request,
}, info) => {
  const fixture = await fixtureOf(request);
  const quote = `/quote/${fixture.switchBack.quote.token}`;
  // The redesigned page is what a link opens until the founder says otherwise.
  await page.goto(quote);
  await expect(proofLine(page)).toBeVisible();
  await expect(protectionBox(page)).toHaveCount(0);
  await shot(page, info, 'switch-01-redesigned-page');

  // The founder of the quote's own business, signed in there.
  await page.evaluate((businessId) => {
    localStorage.setItem('iphone-person', 'owner');
    localStorage.setItem('iphone-business', businessId);
  }, fixture.switchBack.businessId);
  await makeStandardPage(page, 'Express page');
  await shot(page, info, 'switch-02-founder-chose-original');

  await page.goto(quote);
  await expect(protectionBox(page)).toBeVisible();
  await expect(proofLine(page)).toHaveCount(0);
  // The original page has one yellow button, and it is the bar's Book.
  await expect(page.locator('.ex-book')).toHaveCount(1);
  await expect(bookBar(page).getByRole('button', { name: /^Book/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'A cheap handyman is a gamble.' })).toBeVisible();
  await shot(page, info, 'switch-03-original-page');
  // The original page leads with the explanation, and a long job's words stop at three lines on a
  // phone and four on a computer until she asks for the rest.
  const explanation = page.getByRole('region', { name: 'What we will do' });
  const readMore = explanation.getByRole('button', { name: 'Read more' });
  await expect(readMore).toHaveAttribute('aria-expanded', 'false');
  expect((await readMore.boundingBox())!.height).toBeGreaterThanOrEqual(32);
  const words = page.locator(`[id="${await readMore.getAttribute('aria-controls')}"]`);
  const lines = () =>
    words.evaluate((element) => {
      const { getComputedStyle } = globalThis as unknown as {
        getComputedStyle(of: unknown): { lineHeight: string };
      };
      const box = element as unknown as { offsetHeight: number; firstElementChild: unknown };
      return box.offsetHeight / parseFloat(getComputedStyle(box.firstElementChild).lineHeight);
    });
  expect(await lines()).toBeCloseTo(3, 1);
  const phone = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(lines).toBeCloseTo(4, 1);
  await page.setViewportSize(phone);
  await readMore.tap();
  await expect(explanation.getByRole('button', { name: 'Read less' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(await lines()).toBeGreaterThan(8);
  await shot(page, info, 'switch-04-original-explanation-open');
  await explanation.getByRole('button', { name: 'Read less' }).tap();
  expect(await lines()).toBeCloseTo(3, 1);

  await makeStandardPage(page, 'Price-first page');
  await page.goto(quote);
  await expect(proofLine(page)).toBeVisible();
  await expect(protectionBox(page)).toHaveCount(0);
});
