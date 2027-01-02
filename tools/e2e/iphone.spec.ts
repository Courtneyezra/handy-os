import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { STAND_IN_CAMERA } from './camera';
import { deskCard, openDeskCard } from './desk';
import { openBeforeItGoes, timeEveryLine } from './quote-tape';

// The root test project has no DOM lib; describe only the browser APIs used here.
interface BrowserElement {
  scrollIntoView(options: { block: 'center' }): void;
  getBoundingClientRect(): { x: number; y: number; width: number; height: number; bottom: number };
  contains(node: BrowserElement | null): boolean;
  ownerDocument: {
    elementFromPoint(x: number, y: number): BrowserElement | null;
    createElement(tag: 'video'): BrowserElement;
  };
  className: string;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  controls: boolean;
  setAttribute(name: string, value: string): void;
  append(node: BrowserElement): void;
  remove(): void;
  getAnimations(options: { subtree: true }): { finished: Promise<unknown> }[];
}

interface Fixture {
  businessId: string;
  quote: { token: string; jobId: string };
  dashboard: { jobs: { worktop: string; doors: string } };
  choice: { token: string; jobId: string };
  waysChoice: { token: string; jobId: string };
  scoping: { takeover: string; marked: string };
  erasable: { partyId: string; jobId: string };
  welcome: { token: string; jobId: string };
  addressQuote: { token: string; jobId: string };
  productionQuote: { token: string };
}
async function shot(page: Page, info: TestInfo, step: string) {
  await info.attach(step, { body: await page.screenshot({ fullPage: false }), contentType: 'image/png' });
}
/**
 * Resolves once every animation already running on the element, or on anything inside it, has
 * finished: a box read while the booking sheet still slides up sits below where it comes to rest.
 */
async function settled(locator: Locator) {
  await locator.evaluate((element) =>
    Promise.all(
      (element as unknown as BrowserElement)
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished),
    ).then(() => undefined),
  );
}
/** The Express page's sticky bar: what is paid today, the day, Change and the one Book button. */
const bookBar = (page: Page) => page.getByRole('region', { name: 'Book and pay' });
/** Book from the bar, pay on the provider's card page, and come back booked. */
async function bookAndPayByCard(page: Page) {
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const booked = page.getByRole('dialog', { name: /^You’re booked/ });
  await expect(booked).toBeVisible();
  return booked;
}
async function person(page: Page, name: string) {
  await page.goto('/');
  await page.evaluate((value) => localStorage.setItem('iphone-person', value), name);
}

// The approved quote page: AXA's mark under the price and on the cover card, video thumbnails that
// move on their own, and work pictures with no label.
test('the quote page shows its cover, moves its video thumbnails and shows unlabelled work pictures', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  // The fixture videos name no real Wistia media: the drawn test pattern answers for the preview.
  await page.route('https://embed-ssl.wistia.com/deliveries/fixture-preview.mp4', (route) =>
    route.fulfill({ path: 'tools/e2e/media/synthetic-pattern.mp4', contentType: 'video/mp4' }),
  );
  await page.goto(`/quote/${fixture.welcome.token}`);
  const price = page.getByRole('region', { name: 'Your price' });
  await expect(price.getByRole('img', { name: 'AXA' })).toBeVisible();
  // The badge under the headline takes them to the guarantee, past the sticky header.
  await page.getByRole('button', { name: 'Handy Guarantee Put right free for 12 months' }).tap();
  const guarantee = page.getByRole('region', { name: 'The Handy Guarantee' });
  await expect(guarantee.getByRole('heading', { name: 'A cheap handyman is a gamble.' })).toBeFocused();
  await expect(guarantee.getByRole('heading')).toBeInViewport();
  await guarantee.getByText('Insured.', { exact: true }).scrollIntoViewIfNeeded();
  await expect(guarantee.getByRole('img', { name: 'AXA' })).toBeVisible();
  await shot(page, info, 'showcase-01-cover');

  const moves = async (video: Locator) => {
    // Centred, not merely in view: a reel plays only while most of it is on screen.
    await video.evaluate((element) => {
      (element as unknown as { scrollIntoView(to: { block: 'center' }): void }).scrollIntoView({
        block: 'center',
      });
    });
    await expect
      .poll(() =>
        video.evaluate((element) => {
          const player = element as unknown as { paused: boolean; muted: boolean; currentTime: number };
          return !player.paused && player.muted && player.currentTime > 0;
        }),
      )
      .toBe(true);
  };
  await moves(page.getByLabel('Our work: A fixture clip of work'));
  await shot(page, info, 'showcase-02-reel');
  const testimonial = page
    .getByTestId('wistia-frame')
    .filter({ has: page.getByRole('button', { name: 'Play video: A fixture testimonial video' }) });
  await testimonial.scrollIntoViewIfNeeded();
  await moves(testimonial.locator('video'));
  await shot(page, info, 'showcase-03-testimonial');

  const work = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'The kind of work we do' }) })
    .last();
  await work.getByRole('img', { name: 'A retiled splashback' }).scrollIntoViewIfNeeded();
  await expect(work).not.toContainText(/example|illustration/i);
  await shot(page, info, 'showcase-04-work');
});

test('customer can read date choices and booking protection before paying', async ({ page, request }) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await page.goto(`/quote/${fixture.quote.token}`);
  // The day strip under the price: the first day is already hers, navy on white; any other is
  // white on the dark card until she taps it.
  const strip = page.getByRole('list', { name: 'Pick a day' });
  const first = strip.getByRole('button').first();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(first).toHaveCSS('color', 'rgb(15, 23, 42)');
  const other = strip.getByRole('button').nth(1);
  await expect(other).toHaveCSS('color', 'rgb(255, 255, 255)');
  // Scroll the choices above the fixed booking bar before using them. Nearest-edge
  // auto-scrolling can leave a visible date underneath the bar on iPhone Safari.
  await strip.evaluate((element) =>
    (element as unknown as BrowserElement).scrollIntoView({ block: 'center' }),
  );
  await other.tap();
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  await expect(other).toHaveCSS('color', 'rgb(15, 23, 42)');
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  // One yellow button on the page, and it is Book.
  await expect(page.locator('.ex-book')).toHaveCount(1);
  await expect(page.locator('.ex-book')).toHaveCSS('background-color', 'rgb(255, 229, 0)');
  const protection = page.getByRole('region', { name: 'Handy booking protection' });
  await expect(protection).toBeVisible();
  await expect(protection.locator('p').last()).toHaveCSS('color', 'rgb(148, 163, 184)');
});

// Intent: the quote page offers three ways to book on its price card, Pick a day recommended and
// chosen on arrival. The visible Book action stays put and its accessible name follows the choice.
test('customer chooses between three ways to book on the price card', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await page.goto(`/quote/${fixture.waysChoice.token}`);
  const ways = page.getByRole('radiogroup', { name: 'How would you like to book?' });
  await expect(ways.getByRole('radio')).toHaveCount(3);
  await expect(ways.getByRole('radio', { name: /Pick a day/ })).toHaveAttribute('aria-checked', 'true');
  await expect(ways).toContainText('Recommended');
  const book = bookBar(page).getByRole('button', { name: /^Book/ });
  await expect(book).toHaveText('Book');
  await expect(book).toHaveAccessibleName('Book Pick a day');
  await ways.scrollIntoViewIfNeeded();
  await shot(page, info, 'ways-01-on-arrival');
  const totalOf = async () => (await page.getByTestId('quote-total').textContent()) ?? '';
  const first = await totalOf();
  await ways.getByRole('radio', { name: /Priority/ }).tap();
  await expect(book).toHaveText('Book');
  await expect(book).toHaveAccessibleName('Book Priority');
  await expect.poll(totalOf).not.toBe(first);
  await expect(ways.getByRole('radio', { name: /Priority/ })).toContainText('Within 48 hours');
  await shot(page, info, 'ways-02-priority');
  await ways.getByRole('radio', { name: /Let us pick/ }).tap();
  await expect(book).toHaveText('Book');
  await expect(book).toHaveAccessibleName('Book Let us pick');
  await shot(page, info, 'ways-03-let-us-pick');
  await ways.getByRole('radio', { name: /Pick a day/ }).tap();
  await expect.poll(totalOf).toBe(first);
});

// Intent: payment needs only a full postcode, and the booked page asks for the address first. Typing
// lists addresses to pick from, and typing by hand is always on offer (the approved checkout plan).
test('customer pays with only a postcode held, then gives the address on the booked page', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await page.goto(`/quote/${fixture.addressQuote.token}`);
  const booked = await bookAndPayByCard(page);
  const form = booked.getByRole('form', { name: 'One thing left: where’s the job?' });
  const search = form.getByRole('combobox', { name: 'Search near NG1 1AA' });
  await search.fill('7 Fiction');
  await expect(form.getByRole('option')).toHaveCount(2);
  await expect(form.getByText('Google Maps', { exact: true })).toBeVisible();
  await shot(page, info, 'address search');
  await form.getByRole('button', { name: 'Enter address by hand' }).tap();
  // The postcode we hold is filled in; the door is hers to give.
  await expect(form.getByLabel('Postcode')).toHaveValue('NG1 1AA');
  await expect(form.getByLabel('Address line 1')).toHaveValue('7 Fiction');
  await form.getByLabel('Address line 1').fill('');
  await expect(form.getByLabel('Address line 1')).toHaveValue('');
  await form.getByRole('button', { name: 'Save address' }).tap();
  await expect(form.getByText('Enter the first line of the address.')).toBeVisible();
  await form.getByRole('button', { name: 'Search for the address instead' }).tap();
  await search.fill('7 Fiction');
  await form.getByRole('option', { name: /7 Fiction Row/ }).tap();
  await expect(form.getByLabel('Address line 1')).toHaveValue('7 Fiction Row');
  await expect(form.getByLabel('Town or city')).toHaveValue('Nottingham');
  await form.scrollIntoViewIfNeeded();
  await shot(page, info, 'service address');
  await form.getByRole('button', { name: 'Save address' }).tap();
  await expect(booked.getByText('Thanks, we have your address.')).toBeVisible();
  await expect(form).toHaveCount(0);
});

test('customer and handyman: quote, deposit, visit, extra work, photos, receipt, balance and repeat', async ({
  page,
  request,
}, info) => {
  // A whole job, from the quote to booking again, takes about 90 seconds in CI's WebKit: twice the
  // others' limit gives a slow runner room. A stuck step still fails at its own 15-second wait.
  test.setTimeout(180_000);
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await page.goto(`/quote/${fixture.quote.token}`);
  // The quote arrives with a day already chosen: one tap on Book is enough.
  await expect(bookBar(page)).toBeVisible();
  await shot(page, info, '01-customer-quote');
  await bookBar(page).getByRole('button', { name: 'Change' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  await sheet.getByRole('button', { name: 'Change the day' }).tap();
  await expect(sheet.getByRole('list', { name: 'Dates and prices' })).toBeVisible();
  await shot(page, info, '02-customer-date');
  await sheet.getByRole('button', { name: 'Close and go back to your quote' }).tap();
  const bookedScreen = await bookAndPayByCard(page);
  await shot(page, info, '03-customer-deposit-booked');
  await bookedScreen.getByRole('button', { name: 'See my booking' }).tap();
  await expect(page.getByRole('region', { name: 'Your booking' })).toBeVisible();
  await person(page, 'visit');
  // The visit falls today, so HandyCam treats it as today's job.
  expect(await request.post('/__e2e/book-today').then((response) => response.json())).toEqual({
    day: '2026-10-07',
  });
  await page.goto('/day');
  await expect(page.getByRole('heading', { name: /^(Today|Your next day)$/ }).first()).toBeVisible();
  await shot(page, info, '04-handyman-day');
  await page.goto(`/jobs/${fixture.quote.jobId}`);
  const message = page.getByRole('link', { name: 'Message', exact: true });
  await expect(message).toBeVisible();
  const messageBox = (await message.boundingBox())!;
  expect(messageBox.width).toBeGreaterThanOrEqual(44);
  expect(messageBox.height).toBeGreaterThanOrEqual(44);
  await message.tap();
  // The chat is headed by the customer's name, with the quick replies under it.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Need access', exact: true }).tap();
  await expect(page.getByText('Sent. She sees it from the Handy number.')).toBeVisible();
  await shot(page, info, 'handyman-conversation');
  await page.getByRole('link', { name: 'Back', exact: true }).tap();
  await page.getByRole('button', { name: "I'm on my way" }).tap();
  await shot(page, info, '05-handyman-on-way');
  // The visit is inside the 14 days and checkout asks for no tick, so the customer's yes comes first.
  expect(await request.post('/__e2e/early-start-yes').then((response) => response.json())).toMatchObject({
    bookings: 1,
  });
  await page.reload();
  await page.getByRole('button', { name: "I'm here" }).tap();
  await shot(page, info, '06-handyman-arrived');
  await page.evaluate(STAND_IN_CAMERA);
  // Generated single-pixel PNG: no customer photograph or external image host.
  const photo = {
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  };
  // HandyCam's button is on every handyman screen. He is on site at this job, so Amend job skips the
  // list and opens the camera at once, already recording. There is no signal in this cellar: the find
  // is kept on the phone, survives a reload, and goes once when he taps Send with signal (HAO-2059 offline-drafts).
  const attempts: string[] = [];
  const uploaded: Buffer[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/extra-work'))
      attempts.push(request.postData() ?? '');
    if (request.method() === 'PUT' && request.postDataBuffer()) uploaded.push(request.postDataBuffer()!);
  });
  await page.getByRole('button', { name: 'HandyCam' }).tap();
  await shot(page, info, '06b-handycam-menu');
  // Signal is gone before he records: nothing of the find can have reached the server.
  await page.context().setOffline(true);
  await page.getByRole('menuitem', { name: 'Amend job' }).tap();
  await expect(page.getByLabel('Camera preview')).toBeVisible();
  await shot(page, info, '06c-handycam-camera');
  await page.getByRole('button', { name: 'Stop recording' }).tap();
  await expect(page.getByText('Video added', { exact: true })).toBeVisible();
  await page.getByLabel(/Anything to add in words/).fill('The shelf needs two more brackets.');
  await page.getByLabel('Photos (optional)').setInputFiles(photo);
  await expect(page.getByText('1 photo added')).toBeVisible();
  await page.getByRole('button', { name: 'Get the price' }).tap();
  await expect(page.getByText('Saved on your phone.')).toBeVisible();
  await shot(page, info, '06d-handycam-saved-offline');
  await page.getByRole('button', { name: 'Done' }).tap();
  // The page cannot load with the whole network gone, so from here only what he sends is cut.
  await page.context().setOffline(false);
  await page.route('**/*', (route) =>
    route.request().method() === 'GET' || route.request().method() === 'HEAD'
      ? route.continue()
      : route.abort('connectionfailed'),
  );
  await page.reload();
  await page.getByRole('button', { name: 'HandyCam' }).tap();
  await expect(page.getByRole('menuitem', { name: 'Saved on your phone (1)' })).toBeVisible();
  await shot(page, info, '06e-handycam-saved-after-reload');
  await page.getByRole('menuitem', { name: 'Saved on your phone (1)' }).tap();
  await expect(page.getByRole('list', { name: 'Waiting to go' })).toBeVisible();
  await shot(page, info, '06f-handycam-saved-list');
  expect(uploaded).toEqual([]);
  const held = () =>
    page.evaluate(
      "new Promise((resolve) => { const open = indexedDB.open('handy-drafts', 1); open.onsuccess = () => { const count = open.result.transaction('drafts').objectStore('drafts').count(); count.onsuccess = () => resolve(count.result); }; })",
    );
  expect(await held()).toBe(1);
  // Signal returns. Nothing goes by itself: he taps Send, and the first reply is lost after the server
  // has committed the find, so the draft must stay on the phone and the retry must carry the same key.
  await page.unroute('**/*');
  let replies = 0;
  await page.route('**/extra-work', async (route) => {
    const real = await route.fetch();
    if (replies++ === 0) {
      // The server really committed the find under the draft's key; only the reply is lost.
      expect(real.status()).toBe(200);
      expect(attempts[0]).toContain('"effectKey"');
      await route.fulfill({ status: 200, body: '{"extraWo' });
    } else await route.fulfill({ response: real });
  });
  await page.evaluate("window.dispatchEvent(new Event('online'))");
  expect(attempts).toEqual([]);
  await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await expect.poll(() => replies).toBe(1);
  await expect(page.getByRole('list', { name: 'Waiting to go' })).toBeVisible();
  expect(await held()).toBe(1);
  await shot(page, info, '06g-handycam-kept-after-lost-reply');
  await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await expect.poll(() => replies).toBe(2);
  await expect(page.getByText('Nothing is waiting on your phone.')).toBeVisible();
  expect(await held()).toBe(0);
  const keys = attempts.map((body) => (JSON.parse(body) as { effectKey: string }).effectKey);
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
  // The find that went is the one he saved: his exact words, one photo and the recording.
  const sent = JSON.parse(attempts[1]!) as { description?: string; photoIds?: string[]; videoId?: string };
  expect(sent.description).toBe('The shelf needs two more brackets.');
  expect(sent.photoIds).toHaveLength(1);
  expect(sent.videoId).toBeTruthy();
  // What reached the job is what he recorded: the same bytes of the video and the photo.
  const sentBytes = uploaded.map((bytes) => bytes.toString('latin1'));
  expect(sentBytes).toContain('synthetic video of an extra shelf');
  expect(uploaded.some((bytes) => bytes.equals(photo.buffer))).toBe(true);
  await page.unroute('**/extra-work');
  // The server holds one find under that key, and his job shows it to Handy.
  await page.goto(`/jobs/${fixture.quote.jobId}/handycam`);
  await expect(page.getByText('Handy is reading it. Carry on.', { exact: true })).toBeVisible();
  await shot(page, info, '06h-handycam-reading');
  const door = () => request.post('/__e2e/extra/price').then((response) => response.json());
  expect(await door()).toEqual({ standings: ['asking'] });
  await page.getByLabel('Which wall is the shelf to go on?').fill('The one by the door');
  await shot(page, info, '06e-handycam-asking');
  await page.getByRole('button', { name: 'Get the price' }).tap();
  await expect(page.getByText('Handy is reading it. Carry on.', { exact: true })).toBeVisible();
  expect(await door()).toEqual({ standings: ['checking'] });
  await expect(page.getByText('Is this right? Check the changes.', { exact: true })).toBeVisible();
  await shot(page, info, '06f-handycam-read');
  await page.getByRole('button', { name: 'Confirm and send' }).tap();
  await expect(page.getByText('Sent to the customer. Carry on.', { exact: true })).toBeVisible();
  await shot(page, info, '07-handyman-extra-work');
  await page.goto(`/quote/${fixture.quote.token}`);
  await expect(page.getByText('At yours', { exact: true })).toBeVisible();
  await shot(page, info, 'customer-track-arrival');
  await expect(page.getByLabel(/video of the work$/)).toBeVisible();
  await page.getByRole('button', { name: /Yes, do the extra/ }).tap();
  await expect(page.getByRole('region', { name: 'Extra work' })).toHaveCount(0);
  // The record of the answer stays on the page, with its video.
  await expect(page.getByRole('region', { name: 'Changes to your job' })).toContainText('You said yes');
  await shot(page, info, '08-customer-extra-work-accepted');
  await page.goto(`/jobs/${fixture.quote.jobId}/handycam`);
  await expect(page.getByText('Approved. Do the extra work.', { exact: true })).toBeVisible();
  await shot(page, info, '08b-handycam-approved');
  await page.goto(`/jobs/${fixture.quote.jobId}`);
  await page.getByText('Add a receipt', { exact: true }).tap();
  await page.getByLabel('Material name').fill('Synthetic fixings');
  await page.getByLabel('Quantity', { exact: true }).fill('1');
  await page.getByLabel('What you paid for each, in pounds').fill('2');
  await page.getByLabel('Receipt photo').setInputFiles(photo);
  await page.getByRole('button', { name: 'Add the receipt' }).tap();
  await expect(page.getByLabel('Material name')).toHaveValue('');
  // Within what the quote allowed for materials: repaid with no check of Ben's.
  await expect(page.getByText('Within the quote. It goes in your pay, no check needed.')).toBeVisible();
  await shot(page, info, '09-handyman-receipt');
  const before = page.getByLabel(/^Before photo for/);
  await expect(before.first()).toBeVisible();
  for (let index = 0; index < (await before.count()); index++) await before.nth(index).setInputFiles(photo);
  const after = page.getByLabel(/^After photo for/);
  await expect(after.first()).toBeVisible();
  for (let index = 0; index < (await after.count()); index++) await after.nth(index).setInputFiles(photo);
  // Each stored photo is drawn above the confirmation and pushes it down, so the tap waits for them all.
  const drawn = page.getByRole('img', { name: /^(Before|After) / });
  await expect(drawn).toHaveCount((await before.count()) + (await after.count()));
  await expect
    .poll(() =>
      drawn.evaluateAll((all) => all.every((one) => (one as unknown as { complete: boolean }).complete)),
    )
    .toBe(true);
  const confirmation = page.getByLabel('I confirm the work is complete');
  const confirmationLabel = confirmation.locator('..');
  const confirmationBox = (await confirmationLabel.boundingBox())!;
  expect(confirmationBox.width).toBeGreaterThanOrEqual(44);
  expect(confirmationBox.height).toBeGreaterThanOrEqual(44);
  await confirmationLabel.tap();
  await expect(confirmation).toBeChecked();
  await shot(page, info, '10-handyman-photos');
  await expect(confirmation).toBeChecked();
  await page.getByRole('button', { name: 'Finish job' }).tap();
  await expect(
    page.getByText('You have signed off. Waiting for the customer to confirm the work.'),
  ).toBeVisible();
  await shot(page, info, '11-handyman-finished');
  await page.goto(`/quote/${fixture.quote.token}`);
  await expect(page.getByRole('link', { name: /Pay.*balance/ })).toHaveCount(0);
  await shot(page, info, 'customer-awaiting-signoff');
  await page.getByRole('button', { name: 'I confirm the work is complete' }).tap();
  await expect(page.getByRole('link', { name: /Pay.*balance/ })).toBeVisible();
  await shot(page, info, 'customer-signed-invoice-ready');
  const bill = await request.post('/__e2e/present-balance');
  expect(bill.ok()).toBe(true);
  await page.goto(`/quote/${fixture.quote.token}`);
  await page.getByRole('link', { name: /Pay.*balance/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  await expect(page.getByText('Nothing left to pay.')).toBeVisible();
  await shot(page, info, '12-customer-balance-paid');
  await expect(page.getByRole('link', { name: 'Book again · ask for the same handyman' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/.*Book%20again/,
  );
  await shot(page, info, '13-customer-book-again');
});

// WP7 done-when: the iPhone covers per-line approval (PRD requirements 20 to 22).
test('customer approves two of three lines, picks Flex, holds the date and pays the deposit', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await page.goto(`/quote/${fixture.choice.token}`);
  // The plain-English explanation leads the page.
  await expect(page.getByRole('region', { name: 'What we will do' })).toBeVisible();
  await shot(page, info, 'wp7-01-explanation-first');
  // HAO-391, piece 1: a long job's words stop at three lines on a phone and four on a computer,
  // until she asks for the rest.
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
  await shot(page, info, 'wp7-01a-explanation-open');
  await explanation.getByRole('button', { name: 'Read less' }).tap();
  expect(await lines()).toBeCloseTo(3, 1);
  // Every job shows its cross, with no "Edit jobs" to open first; a cross saves a job for another
  // visit, and its tap target is the iPhone's 44px.
  await expect(page.getByRole('button', { name: 'Edit jobs' })).toHaveCount(0);
  const decline = page.getByRole('button', { name: /Ease the sticking back door/ });
  const box = (await decline.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await decline.tap();
  await expect(decline).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/1 job saved for another visit/)).toBeVisible();
  await shot(page, info, 'wp7-02-line-declined');
  // The price card offers its first extra above Book, at the one price for everyone. That is the
  // arrival window, which needs a single day picked, so on Flex she adds her extra once she has paid.
  const extras = page.getByRole('list', { name: 'Add to this visit' });
  await expect(extras).toContainText('Guaranteed 2-hour arrival window +£15');
  await expect(extras.getByRole('button', { name: 'Add Guaranteed 2-hour arrival window' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  // The nearest nearby day is already hers, at the Flex price. Change opens the sheet.
  const bar = bookBar(page);
  await bar.getByRole('button', { name: 'Change' }).tap();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  const visit = sheet.getByRole('region', { name: 'Your visit' });
  await expect(visit).toContainText(/Mon,? 12 Oct/);
  // Nothing that costs extra is chosen for her: not Priority, not an add-on, and the deposit.
  await expect(sheet.getByRole('button', { name: /^Priority/ })).toHaveAttribute('aria-pressed', 'false');
  await page.setViewportSize({ width: 390, height: 844 });
  const howToPay = sheet.getByRole('radiogroup', { name: 'How would you like to pay?' });
  await expect(howToPay.getByRole('radio', { name: /today/ })).toHaveAttribute('aria-checked', 'true');
  // How to pay can be scrolled clear of the footer, whose button stays on a 390×844 screen.
  await settled(sheet);
  await howToPay.evaluate((element) =>
    (element as unknown as BrowserElement).scrollIntoView({ block: 'center' }),
  );
  const footer = sheet.locator('.ex-checkout-foot');
  const payBox = (await howToPay.boundingBox())!;
  const footBox = (await footer.boundingBox())!;
  const bookBox = (await footer.locator('.ex-book').boundingBox())!;
  expect(payBox.y).toBeGreaterThanOrEqual(0);
  expect(payBox.y + payBox.height).toBeLessThanOrEqual(footBox.y);
  expect(bookBox.y + bookBox.height).toBeLessThanOrEqual(844);
  await shot(page, info, 'wp7-02a-how-to-pay');
  // The extras are on the price card, above Book, so the sheet does not offer them again.
  await expect(sheet.getByRole('region', { name: /^Add to this visit/ })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Change the day' }).tap();
  const calendar = sheet.getByRole('list', { name: 'Dates and prices' });
  await expect(calendar.getByRole('button', { name: /Mon,? 12 Oct/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // A second day is taken only once the sheet knows Flex takes up to three.
  await expect(visit).toContainText('Pick up to 3');
  await calendar.getByRole('button', { name: /Tue,? 13 Oct/ }).tap();
  await expect(visit).toContainText('Mon 12, Tue 13');
  await shot(page, info, 'wp7-03-flex-dates');
  // One yellow button in the sheet, and it names the amount.
  await expect(sheet.locator('.ex-book')).toHaveCount(1);
  await sheet.getByRole('button', { name: /^Pay £\d+(\.\d\d)? by card$/ }).tap();
  await page.getByRole('button', { name: 'Pay with fake provider' }).tap();
  const bookedScreen = page.getByRole('dialog', { name: /^You’re booked/ });
  // The extra she adds once she has paid goes on what she pays after the job.
  const afterPaying = bookedScreen.getByRole('region', { name: /^Add to your visit/ });
  await afterPaying.getByRole('button', { name: 'Add Key collection' }).tap();
  await afterPaying.getByRole('button', { name: 'Add to my visit · +£25 after the job' }).tap();
  await expect(bookedScreen.getByText('Added. You pay £25 more after the job.')).toBeVisible();
  await shot(page, info, 'wp7-03b-extra-added');
  await bookedScreen.getByRole('button', { name: 'See my booking' }).tap();
  const status = page.getByRole('region', { name: 'Your booking' });
  await expect(status).toBeVisible();
  await expect(status.getByLabel('Your job')).toContainText('2 jobs approved');
  await expect(status).toContainText('Tue 13 Oct');
  const jobs = page.getByRole('list', { name: 'The jobs on your quote' });
  await expect(jobs.getByText('Approved', { exact: true })).toHaveCount(2);
  await expect(jobs.getByText('Declined: left for another visit')).toBeVisible();
  await expect(jobs.getByText('Added to your visit')).toBeVisible();
  await shot(page, info, 'wp7-04-job-status');
  await status.getByRole('button', { name: 'Message us' }).tap();
  await expect(status.getByRole('status')).toContainText('We have sent you a WhatsApp from');
  await shot(page, info, 'wp7-05-message-us');
});

test('Express respects reduced motion across loading, choices and waiting for booking', async ({
  page,
  request,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  // Keep the browser inside the fixture server's price hold, or there is no reminder to check.
  await page.clock.setFixedTime(new Date('2026-10-07T10:00:30Z'));
  const still = async (locator: Locator) => {
    await expect(locator).toHaveCSS('animation-name', 'none');
    expect(
      await locator.evaluate((node) => {
        const browser = globalThis as unknown as {
          getComputedStyle(element: unknown): { transitionDuration: string; transitionProperty: string };
        };
        const style = browser.getComputedStyle(node);
        const durations = style.transitionDuration.split(',').map((duration) => parseFloat(duration));
        return style.transitionProperty
          .split(',')
          .filter(
            (property, index) => property.trim() !== 'none' && durations[index % durations.length]! > 0,
          );
      }),
    ).toEqual([]);
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/public/v1/quotes/*/open', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/quote/${fixture.welcome.token}`);
  await expect(page.locator('.ex-skeleton')).toBeVisible();
  const bones = page.locator('.ex-bone');
  expect(await bones.count()).toBeGreaterThan(0);
  for (const bone of await bones.all()) await still(bone);
  const ring = page.locator('.ex-load-mark svg');
  await still(ring);
  await still(page.locator('.ex-load-mark img'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(bones.first()).not.toHaveCSS('animation-name', 'none');
  await expect(ring).not.toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  release();
  await expect(page.getByRole('heading', { level: 1, name: 'Hi Nia,' })).toBeVisible();
  await page.unroute('**/public/v1/quotes/*/open');
  await still(page.locator('.ex-arrive'));
  await still(page.locator('.ex-gift-sweep'));
  for (const tile of await page.locator('.ex-gift-tile').all()) await still(tile);
  await expect(page.locator('.ex-toast')).toBeVisible();
  await still(page.locator('.ex-toast'));
  await expect(page.locator('.ex-nudge')).toBeVisible({ timeout: 25_000 });
  await still(page.locator('.ex-nudge'));
  await bookBar(page).getByRole('button', { name: /^Book/ }).tap();
  const sheet = page.getByRole('dialog', { name: 'Book your visit' });
  await expect(sheet).toBeVisible();
  // The booking sheet is the one thing that still moves here: a short fade, with nothing sliding or
  // shrinking (the approved preview: "With Reduce Motion on, use a short fade, not nothing").
  await expect(page.locator('.ex-sheet')).toHaveCSS('animation-name', 'ex-fade');
  await expect(page.locator('.ex-sheet')).toHaveCSS('animation-duration', '0.2s');
  await still(page.locator('.ex-sheet-body'));
  await still(page.locator('.ex-sheet-foot'));
  await still(page.locator('.ex-page'));
  await sheet.getByRole('button', { name: 'Change the day' }).tap();
  await still(page.locator('.ex-fold'));
  // Closed and read in one step: the leaving sheet is gone too soon for several.
  const leaving = await page.evaluate(`new Promise((resolve) => {
    document.querySelector('[aria-label="Close and go back to your quote"]').click();
    requestAnimationFrame(() =>
      resolve([
        ...['.ex-sheet', '.ex-sheet-body'].map(
          (part) => getComputedStyle(document.querySelector(part)).animationName,
        ),
        getComputedStyle(document.querySelector('.ex-sheet')).animationDuration,
      ]),
    );
  })`);
  expect(leaving).toEqual(['ex-fade-away', 'none', '0.2s']);
  await expect(page.locator('.ex-sheet')).toHaveCount(0);
  await page.goto(`/quote/${fixture.welcome.token}?paid=1`);
  const tick = page.locator('.ex-booked-tick[data-waiting="true"]');
  await expect(tick).toBeVisible();
  await still(tick);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(tick).not.toHaveCSS('animation-name', 'none');
});

// The approved preview: "Book: the booking screen slides up while the page steps back".
test('Book slides the booking sheet up while the page steps back, and closing puts the page back', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  // A quote no journey pays, so Book is there whatever ran before this one.
  await page.goto(`/quote/${fixture.productionQuote.token}`);
  const book = bookBar(page).getByRole('button', { name: /^Book/ });
  await expect(book).toBeVisible();
  // The approved loading screen: the bar fades in with the quote, never ahead of it.
  await expect(page.locator('.ex-arrive').filter({ has: bookBar(page) })).toHaveCSS(
    'animation-name',
    'ex-fade',
  );
  const scrolled = () => page.evaluate('window.scrollY') as Promise<number>;
  await page.evaluate('window.scrollTo(0, 600)');
  await expect.poll(scrolled).toBe(600);
  const behind = page.locator('.ex-page');
  const body = page.locator('.ex-sheet-body');
  const top = async () => Math.round((await body.boundingBox())!.y);

  await book.tap();
  await expect(page.getByRole('dialog', { name: 'Book your visit' })).toBeVisible();
  await expect(body).toHaveCSS('animation-name', 'ex-sheet');
  // At rest the sheet leaves a strip of the page above it, and the page there has shrunk.
  await expect.poll(top).toBe(44);
  await expect(behind).toHaveCSS('transform', /^matrix\(0\.92, 0, 0, 0\.92, 0, -8\)$/);
  await shot(page, info, 'booking-screen-open');
  // What shrank is the part that was on screen, so the strip shows the page and not a blank.
  const inStrip = () =>
    page.evaluate(`(() => {
      const view = document.querySelector('.ex-page').getBoundingClientRect();
      const mid = view.y + parseFloat(document.querySelector('.ex-page').style.getPropertyValue('--ex-view-mid')) * 0.92;
      return Math.abs(mid - (window.innerHeight / 2 - 8)) < 40;
    })()`);
  await expect.poll(inStrip).toBe(true);
  // iPhone Safari can scroll the held page, as a field takes the keyboard: the strip follows.
  await page.evaluate('window.scrollTo(0, 900)');
  await expect.poll(scrolled).toBe(900);
  await expect.poll(inStrip).toBe(true);
  await page.evaluate('window.scrollTo(0, 600)');
  await expect.poll(scrolled).toBe(600);

  // A tap on that strip closes it.
  await page.touchscreen.tap(60, 30);
  await expect(page.getByRole('dialog', { name: 'Book your visit' })).toHaveCount(0);
  await expect(page.locator('.ex-sheet')).toHaveCount(0);
  await expect(behind).toHaveCSS('transform', 'none');
  await expect(behind).toHaveCSS('clip-path', 'none');
  expect(await scrolled()).toBe(600);
  await page.evaluate('window.scrollTo(0, 700)');
  await expect.poll(scrolled).toBe(700);
});

// The Express flow for a first-time customer: the skeleton, the quote with its welcome gift already
// picked, one tap to book, then the deposit with the gift on the visit.
test('first-time customer: loading, the welcome gift, one tap to book, then the deposit with the gift', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  // Hold the quote back a moment, so the skeleton can be seen and shot.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/public/v1/quotes/*/open', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/quote/${fixture.welcome.token}`);
  await expect(page.getByRole('status')).toContainText('Opening your quote');
  await expect(page.locator('.ex-skeleton')).toHaveAttribute('aria-busy', 'true');
  // The mark has to be drawn while the quote is still on its way.
  const mark = page.locator('.ex-load-mark img');
  await expect
    .poll(() => mark.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth))
    .toBeGreaterThan(0);
  await shot(page, info, 'welcome-01-loading');
  release();
  await page.getByRole('button', { name: 'View quote' }).tap();

  // The quote: the gift card with its first job picked, and the gift a £0 line of the visit.
  await expect(page.getByRole('heading', { level: 1, name: 'Hi Nia,' })).toBeVisible();
  await expect(page.locator('.ex-skeleton')).toHaveCount(0);
  const card = page.getByRole('region', { name: 'One extra job, free' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('radio').first()).toHaveAttribute('aria-checked', 'true');
  await expect(card.getByRole('radio').first()).toContainText('Free');
  expect(
    (await card.getByRole('button', { name: 'No thanks' }).boundingBox())!.height,
  ).toBeGreaterThanOrEqual(28);
  const gift = page.getByRole('listitem', { name: 'Your welcome gift' });
  await expect(gift).toContainText('FREE');
  await expect(page.getByRole('region', { name: 'Your price' })).toContainText('£199');
  // A first visit is welcomed once, above the bar.
  await expect(bookBar(page).getByRole('status')).toContainText('Welcome gift added');
  const [scrollWidth, viewWidth] = await page.locator('html').evaluate((element) => {
    const html = element as unknown as { scrollWidth: number; clientWidth: number };
    return [html.scrollWidth, html.clientWidth];
  });
  expect(scrollWidth).toBeLessThanOrEqual(viewWidth);
  await card.scrollIntoViewIfNeeded();
  await shot(page, info, 'welcome-02-gift-card');
  // "No thanks" takes it off and "Add it back" returns it; the price does not move.
  await card.getByRole('button', { name: 'No thanks' }).tap();
  await expect(gift).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Your price' })).toContainText('£199');
  await card.getByRole('button', { name: 'Add it back' }).tap();
  await expect(gift).toContainText('FREE');
  await shot(page, info, 'welcome-04-quote');

  // The deposit: the quote's, with the gift booked free on the same visit. A day is already
  // chosen, so Book is the first tap.
  await expect(bookBar(page)).toContainText('£67 deposit today');
  const bookedScreen = await bookAndPayByCard(page);
  await expect(bookedScreen).toContainText('Paid £67 deposit');
  await shot(page, info, 'welcome-05-deposit-booked');
  await bookedScreen.getByRole('button', { name: 'See my booking' }).tap();
  await expect(page.getByRole('region', { name: 'Your booking' })).toBeVisible();
  const jobs = page.getByRole('list', { name: 'The jobs on your quote' });
  await expect(jobs).toContainText('Your welcome gift');
  await expect(jobs).toContainText('FREE');

  // A return visit opens straight onto the booking, with no booked screen in front of it.
  await page.unroute('**/public/v1/quotes/*/open');
  await page.goto(`/quote/${fixture.welcome.token}`);
  await expect(page.getByRole('region', { name: 'Your booking' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

// FIXME: port the offer step to a Feed claim (the offer screen is gone).
test.fixme('handyman accepts, reviews and sends the same quote through the real API', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await person(page, 'handyman');
  await page.goto('/work');
  await page.getByRole('region', { name: 'New offers' }).getByRole('link').first().tap();
  await expect(page.getByRole('region', { name: 'New job offer' })).toBeVisible();
  await shot(page, info, 'handyman-offer');
  const offerUrl = page.url();
  await page.getByRole('button', { name: 'Accept job' }).tap();
  await expect(page.getByRole('button', { name: 'Accept job' })).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('Job accepted: Hang three internal doors');
  await expect(page.getByRole('group', { name: 'Job accepted' })).toContainText('Hang three internal doors');
  await expect(page.getByRole('status').getByRole('button')).toHaveCount(0);
  await shot(page, info, 'handyman-offer-accepted');
  await expect(page.getByRole('slider', { name: 'Time for Hang three internal doors' })).toBeVisible();
  await expect(page).toHaveURL(offerUrl);
  await shot(page, info, 'handyman-offer-real-quote-destination');
  await shot(page, info, 'quote-accepted-same-job');
  // No photos: the media area keeps its place and says so. There is no photo control on this screen:
  // he asks by message or call. Every line starts blind, with no time and no range.
  const noPhotos = page.getByRole('region', { name: 'No photos' }).first();
  await expect(noPhotos).toContainText('No photos – quoting from description');
  await expect(page.getByRole('button', { name: /Ask for photos/ })).toHaveCount(0);
  await expect(page.getByRole('slider')).toHaveAttribute('aria-valuetext', 'Not set');
  await expect(page.locator('.hq-tape-band, .hq-rail')).toHaveCount(0);
  // His pay is the only money, and it shows only once every line has a time.
  await expect(page.locator('.hq-review').getByText(/£|\bAI\b/)).toHaveCount(0);
  // The quote editor (PRD requirement 17): time and materials change, the lines and their wording do
  // not, and his hourly rate and the materials markup are not shown.
  await page.getByRole('button', { name: /^Details and materials for Hang three internal doors/ }).tap();
  const doorsLine = page.getByRole('dialog', { name: 'Hang three internal doors' });
  await expect(doorsLine.getByRole('region', { name: 'Assumptions' })).toContainText(
    'No changes to the openings.',
  );
  await expect(doorsLine.getByText(/an hour|markup/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /remove .* from the quote/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /add (a )?line|add work/i })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /assumption|not included|rate|markup/i })).toHaveCount(0);
  await shot(page, info, 'quote-editor-times-and-materials-only');
  await doorsLine.getByRole('button', { name: 'Browse the list' }).tap();
  await doorsLine.getByRole('button', { name: 'Add 75mm butt hinges, pair', exact: true }).tap();
  await doorsLine.getByRole('button', { name: 'Done', exact: true }).tap();
  // His own times, half a day and an hour: each line's range shows only once he lets go.
  await timeEveryLine(page, [16, 4]);
  await expect(page.locator('.hq-rail')).toHaveCount(2);
  await shot(page, info, 'quote-times-set');
  let sheet = await openBeforeItGoes(page);
  const send = sheet.getByRole('button', { name: /^Send to / });
  // With no photos, every assumption is ticked before the quote can go.
  await expect(send).toBeDisabled();
  const confirm = sheet.getByRole('region', { name: 'Assumptions to confirm' });
  await expect(confirm).toContainText('No changes to the openings.');
  for (const box of await confirm.getByRole('checkbox').all()) await box.tap();
  await shot(page, info, 'quote-assumptions-confirmed');
  await expect(send).toBeEnabled();
  await expect(sheet.getByRole('region', { name: 'Not included' })).toContainText('Painting the doors.');
  await expect(sheet.getByText('£')).toHaveCount(0);
  await shot(page, info, 'quote-finished-review');
  const decisionUrl = `**/v1/jobs/${fixture.dashboard.jobs.doors}/quote`;
  await page.route(decisionUrl, (route) =>
    route.request().method() === 'POST' ? route.abort('failed') : route.continue(),
  );
  await send.tap();
  await expect(page.getByRole('alert')).toContainText('We could not confirm that change');
  await expect(page.getByRole('button', { name: 'Send quote' })).toBeEnabled();
  await shot(page, info, 'quote-send-refused');
  await page.unroute(decisionUrl);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(decisionUrl, async (route) => {
    if (route.request().method() === 'POST') await gate;
    await route.continue();
  });
  // The ticks stand: he opens the sheet again and sends.
  sheet = await openBeforeItGoes(page);
  await sheet.getByRole('button', { name: /^Send to / }).tap();
  await expect(sheet.getByRole('button', { name: /^Send to / })).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Quote decision' })).toHaveCount(0);
  await shot(page, info, 'quote-send-pending');
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/v1/jobs/${fixture.dashboard.jobs.doors}/quote`) && r.request().method() === 'POST',
  );
  release();
  expect(await (await response).json()).toMatchObject({ status: 'approved', sent: true });
  await expect(page.getByText('Approved. The customer has the link.')).toBeVisible();
  await shot(page, info, 'quote-confirmed-send');
  await expect(page).toHaveURL('/work');
  await expect(page.getByRole('status')).toContainText('now under Waiting');
  await page.getByRole('tab', { name: /^Waiting/ }).tap();
  await expect(
    page
      .getByRole('region', { name: /With the customer/ })
      .getByRole('link', { name: /Hang three internal doors/ }),
  ).toBeVisible();
  await shot(page, info, 'quote-work-destination');
});

test('Ben sees exceptions and the 8am brief; founder sees the week', async ({ page, request }, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await person(page, 'operator');
  const fence = await openDeskCard(page, (card) =>
    card.getByText('Repair the garden fence', { exact: true }),
  );
  await shot(page, info, 'ben-exceptions');
  await fence.getByRole('combobox', { name: /^Handyman/ }).selectOption({ label: 'Test Handyman' });
  await fence.getByRole('button', { name: 'Give it to this handyman', exact: true }).tap();
  await expect(deskCard(page).getByText('Repair the garden fence', { exact: true })).toHaveCount(0);
  await shot(page, info, 'ben-assigned');
  await page.goto(`/jobs/${fixture.dashboard.jobs.worktop}`);
  await page.getByRole('button', { name: 'Open a complaint' }).tap();
  await expect(page.getByText('The complaint is on your queue.')).toBeVisible();
  const complaint = await openDeskCard(page, (card) =>
    card.getByLabel('What you did to put it right (include any refund or return visit)'),
  );
  await complaint
    .getByLabel('What you did to put it right (include any refund or return visit)')
    .fill('Synthetic check completed; arranged a return visit.');
  await complaint.getByRole('button', { name: 'Close, no refund', exact: true }).tap();
  await expect(
    deskCard(page).getByLabel('What you did to put it right (include any refund or return visit)'),
  ).toHaveCount(0);
  await shot(page, info, 'ben-complaint-resolved');
  // The morning message's link: the brief stands on Today, whatever cards wait.
  await page.goto('/desk/brief');
  await expect(page.getByRole('region', { name: "This morning's brief" })).toBeVisible();
  await shot(page, info, 'ben-8am-brief');
  await page.goto('/desk');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  // One column at a time (ruling 98): each panel opens from its header above the card.
  await page.getByRole('button', { name: /^Activity/ }).tap();
  await expect(page.getByRole('region', { name: 'Activity', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back to cards' }).tap();
  await page.getByRole('button', { name: /^Team/ }).tap();
  await expect(page.getByRole('region', { name: 'Team this week' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to cards' }).tap();
  await shot(page, info, 'ben-home');
  await person(page, 'owner');
  await page.goto('/founder');
  await expect(page.getByRole('heading', { name: 'Your week' })).toBeVisible();
  await shot(page, info, 'founder-week');
});

// The approved plan for the Pipeline tab: a Board or a Flow of the same jobs, the last one
// remembered, a pressed job opening its card, and all of it fitting a phone.
test('Ben reads the pipeline as a board and a flow on his phone and opens a job from it', async ({
  page,
}, info) => {
  await person(page, 'operator');
  await page.goto('/desk');
  const views = page.getByRole('navigation', { name: 'Desk views' });
  await views.getByRole('link', { name: 'Pipeline' }).tap();
  await expect(page).toHaveURL('/desk/pipeline');
  const fits = async () => {
    expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    for (const control of [
      views.getByRole('link', { name: 'Cards' }),
      views.getByRole('link', { name: 'Pipeline' }),
      page.getByRole('button', { name: 'Sign out' }),
    ])
      await expect(control).toBeInViewport({ ratio: 1 });
  };
  const board = page.locator('.dpl-board');
  await expect(board.locator('.dpl-title').first()).toBeVisible();
  await expect(board.getByRole('heading', { level: 2 }).first()).toContainText('On hold');
  const onBoard = (await board.locator('.dpl-title').allTextContents()).sort();
  await fits();
  await shot(page, info, 'ben-pipeline-board');
  const design = page.getByRole('group', { name: 'Design' });
  await design.getByRole('button', { name: 'Flow' }).tap();
  const circles = page.getByRole('list', { name: 'Places' }).getByRole('button');
  await expect(circles).toHaveCount(8);
  const inFlow: string[] = [];
  for (const circle of await circles.all()) {
    await circle.tap();
    await expect(circle).toHaveAttribute('aria-pressed', 'true');
    const listed = page.locator('.dpl-listed .dpl-title');
    await expect(listed).toHaveCount(Number(await circle.locator('.dpl-count').textContent()));
    inFlow.push(...(await listed.allTextContents()));
  }
  expect(inFlow.sort()).toEqual(onBoard);
  await fits();
  await shot(page, info, 'ben-pipeline-flow');
  await page.reload();
  await expect(design.getByRole('button', { name: 'Flow' })).toHaveAttribute('aria-pressed', 'true');
  await design.getByRole('button', { name: 'Board' }).tap();
  await board.locator('.dpl-tile').first().tap();
  await expect(page).toHaveURL('/desk');
  await expect(page.getByRole('region', { name: /^(Needs you|Job|Customer)$/ })).toBeVisible();
  await shot(page, info, 'ben-pipeline-opened');
});

// The approved plan for the Team tab: a phone shows the list, then a handyman's record with five
// numbers and six tabs, with All handymen to go back, and all of it fits.
test('Ben reads a handyman’s history on his phone from the Team tab', async ({ page }, info) => {
  await person(page, 'operator');
  await page.goto('/desk');
  const views = page.getByRole('navigation', { name: 'Desk views' });
  await views.getByRole('link', { name: 'Team' }).tap();
  await expect(page).toHaveURL('/desk/team');
  const fits = async () => {
    expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    await expect(views.getByRole('link', { name: 'Team' })).toBeInViewport({ ratio: 1 });
  };
  const handymen = page.getByRole('region', { name: 'Handymen' });
  await expect(page.getByRole('region', { name: 'Nobody has picked up' })).toBeVisible();
  await fits();
  await shot(page, info, 'ben-team-list');
  await handymen.getByRole('button', { name: /Sam Sample/ }).tap();
  const record = page.getByRole('region', { name: 'Sam Sample' });
  await expect(record.locator('dl > div')).toHaveCount(5);
  await expect(handymen).toHaveCount(0);
  for (const name of ['Now', 'Jobs', 'Pick-ups', 'Feedback', 'Pay', 'Details']) {
    const tab = record.getByRole('tab', { name, exact: true });
    await tab.tap();
    await expect(tab).toBeInViewport({ ratio: 1 });
    const panel = record.getByRole('tabpanel', { name });
    await expect(panel.getByRole('heading').or(panel.locator('.hb-empty')).first()).toBeVisible();
    await expect(panel.getByRole('status')).toHaveCount(0);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await fits();
    await shot(page, info, `ben-team-${name.toLowerCase()}`);
  }
  await page.getByRole('button', { name: 'All handymen' }).tap();
  await expect(page).toHaveURL('/desk/team');
  await expect(handymen).toBeVisible();
});

// The bug this guards: once the Team view joined Cards and Pipeline, the top bar no longer fitted a
// phone, so it squeezed the Handy mark out of its square and cut Ben's name short. The bar has since
// taken Landlords, last week's first number and Settings.
test('Ben’s top bar fits his phone with the mark square and his name whole', async ({ page }) => {
  await person(page, 'operator');
  await page.goto('/desk');
  const bar = page.getByRole('banner');
  const views = bar.getByRole('navigation', { name: 'Desk views' });
  for (const view of ['Cards', 'Pipeline', 'Team', 'Landlords']) {
    const here = views.getByRole('link', { name: view, exact: true });
    await here.tap();
    await expect(here).toHaveAttribute('aria-current', 'page');
    expect(await bar.locator('.hb-brand img').boundingBox()).toMatchObject({ width: 20, height: 20 });
    const name = bar.getByText('Test Operator', { exact: true });
    const whole = await name.evaluate((element) => {
      const box = element as unknown as BrowserElement;
      return box.scrollWidth <= box.clientWidth && box.scrollHeight <= box.clientHeight;
    });
    expect(whole, `${view}: the name is not cut short`).toBe(true);
    const outline = (await bar.boundingBox())!;
    const highlight = (await here.boundingBox())!;
    expect(highlight.x).toBeGreaterThanOrEqual(outline.x);
    expect(highlight.y).toBeGreaterThanOrEqual(outline.y);
    expect(highlight.x + highlight.width).toBeLessThanOrEqual(outline.x + outline.width);
    expect(highlight.y + highlight.height).toBeLessThanOrEqual(outline.y + outline.height);
    for (const control of [
      ...(await views.getByRole('link').all()),
      bar.locator('.hb-vitals > summary'),
      bar.getByRole('link', { name: 'Settings', exact: true }),
      bar.getByRole('button', { name: 'Sign out' }),
    ])
      await expect(control).toBeInViewport({ ratio: 1 });
  }
});

test('Ben takes a thread on the job and releases it, and marks a held case scoped', async ({
  page,
  request,
}, info) => {
  const fixture = (await request.get('/__e2e/fixture').then((response) => response.json())) as Fixture;
  await person(page, 'operator');
  await page.goto(`/jobs/${fixture.scoping.takeover}`);
  const customer = page.getByRole('region', { name: 'The customer' });
  await expect(customer.getByLabel('The thread')).toContainText('The desk is replying');
  await customer.getByRole('button', { name: 'Take over' }).tap();
  await expect(customer.getByLabel('The thread')).toContainText('holds this thread');
  await shot(page, info, 'ben-job-thread-taken');
  await customer.getByRole('button', { name: 'Release' }).tap();
  await expect(customer.getByLabel('The thread')).toContainText('The desk is replying');
  await shot(page, info, 'ben-job-thread-released');

  // By the card's own title: a handyman of the same name is an option in another card's picker.
  await openDeskCard(page, (card) => card.locator('.hb-card-title').getByText('Robin Example'));
  // The rarer steps sit under More, in the bar below the card.
  await deskCard(page).getByRole('button', { name: 'More', exact: true }).tap();
  const gate = deskCard(page).getByLabel('The scoping gate');
  await gate.getByRole('button', { name: 'Mark ready to price' }).tap();
  await expect(gate).toContainText('nothing more is asked of the customer');
  await shot(page, info, 'ben-mark-scoped-confirm');
  await gate.getByRole('button', { name: 'Yes, mark scoped' }).tap();
  await expect(
    deskCard(page).getByRole('status').filter({ hasText: 'Marked scoped. The quote is being drafted.' }),
  ).toBeVisible();
  await shot(page, info, 'ben-marked-scoped');
});

// The record screens (hub plan, piece 4) on a phone: a landlord's home opens one column wide with
// Back to cards, and a tenant's customer card has Notes that say who reads them. It writes nothing.
test('Ben reads a customer’s notes and a home’s record on his phone and goes back to the cards', async ({
  page,
}) => {
  await person(page, 'operator');
  const openElm = async () => {
    await page.goto('/desk/landlords');
    await page.getByRole('link', { name: /Priya Shah/ }).tap();
    const elm = page.getByRole('listitem').filter({ hasText: '14 Elm Road' });
    await elm.getByRole('link', { name: 'Open the home record' }).tap();
    return page.getByRole('region', { name: 'Home', exact: true });
  };
  const home = await openElm();
  await expect(home.getByRole('heading', { name: /14 Elm Road/ })).toBeVisible();
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  await home.getByRole('button', { name: 'Back to cards' }).tap();
  await expect(page).toHaveURL('/desk');
  await expect(home).toHaveCount(0);

  await openElm();
  await home.getByRole('button', { name: /Maya Example/ }).tap();
  const customer = page.getByRole('region', { name: 'Customer', exact: true });
  await customer.getByRole('tab', { name: /^Notes/ }).tap();
  await expect(customer.getByText(/handyman on this customer’s jobs reads these notes/)).toBeVisible();
  await expect(customer.getByRole('textbox', { name: 'Note' })).toBeVisible();
});

test('Ben records HMRC verification and a bank payee; the owner exports the CIS return and erases a customer; the handyman reads his weekly pay', async ({
  page,
}, info) => {
  await person(page, 'operator');
  // A phone shows the Team list, then the handyman's record: his paperwork is under Details.
  const detailsOf = async (name: RegExp) => {
    await page.goto('/desk/team');
    await page
      .getByRole('region', { name: 'Handymen' })
      .getByRole('button')
      .filter({ has: page.locator('.dtm-title', { hasText: name }) })
      .tap();
    await page.getByRole('tab', { name: 'Details', exact: true }).tap();
    return page.getByRole('tabpanel', { name: 'Details' });
  };
  /** One fact's row under Details, with the form its button opens. */
  const factOf = (details: Locator, title: string) =>
    details
      .getByRole('listitem')
      .filter({ has: page.locator('.dtm-title', { hasText: new RegExp(`^${title}$`) }) });

  const verified = await detailsOf(/^Test Handyman$/);
  await expect(factOf(verified, 'Paperwork')).toContainText('tax paperwork on file');
  const hmrc = factOf(verified, 'HMRC verification');
  await expect(hmrc).toContainText('Registered: 20% withheld from labour');
  await hmrc.getByRole('button', { name: /^HMRC verification/ }).tap();
  const verification = hmrc.getByRole('form', { name: /^HMRC verification for / });
  await verification.getByLabel('Unique Taxpayer Reference (UTR)').fill('0000000000');
  await verification.getByLabel('Verification number').fill('V0000000000');
  await verification.getByLabel('Verified on').fill('2026-10-06');
  await verification.getByRole('button', { name: 'Record verification' }).tap();
  await expect(verification.getByRole('status')).toHaveText(
    'Verification recorded. Registered: 20% withheld from labour.',
  );
  await expect(hmrc.locator('.dtm-end > span:not(.dtm-change)')).toHaveText('6 Oct');
  await shot(page, info, 'ben-cis-verification-recorded');
  const unpaid = await detailsOf(/^Test Handyman Two$/);
  await expect(factOf(unpaid, 'HMRC verification')).toContainText('Not yet verified with HMRC');
  const bank = factOf(unpaid, 'Bank payee');
  await bank.getByRole('button', { name: /^Bank payee/ }).tap();
  const payee = bank.getByRole('form', { name: 'Bank payee for Test Handyman Two' });
  await payee.getByLabel('Payee reference').fill('00-00-00 00000000');
  await payee.getByRole('button', { name: 'Record payee' }).tap();
  await expect(payee.getByRole('status')).toContainText('looks like a sort code or account number');
  await payee.getByLabel('Bank').selectOption('wise');
  await payee.getByLabel('Payee reference').fill('cp_test_handyman_two_0001');
  await payee.getByRole('button', { name: 'Record payee' }).tap();
  await expect(bank.locator('.dtm-about')).toContainText('Wise since');
  await shot(page, info, 'ben-bank-payee-recorded');

  // The CIS return is the founder's page, reached from the payments sheet.
  await person(page, 'owner');
  await page.goto('/desk/payouts');
  await page.getByRole('link', { name: 'Monthly CIS return' }).tap();
  await page.getByLabel('Tax month starting the 6th of').fill('2026-09');
  await expect(page.getByRole('heading', { name: 'Tax month 2026-09-06 to 2026-10-05' })).toBeVisible();
  await expect(page.getByText('Employer reference 000/XX00000')).toBeVisible();
  const download = page.getByRole('link', { name: 'Download the return (CSV)' });
  await expect(download).toHaveAttribute('download', 'cis-return-2026-09-06-to-2026-10-05.csv');
  await expect(download).toHaveAttribute('href', /^data:text\/csv/);
  await shot(page, info, 'owner-cis-return');

  // Erasing is on the customer's card: the Pipeline opens the job's card, which leads to its customer.
  await page.goto('/desk/pipeline');
  await page.locator('.dpl-board .dpl-tile').filter({ hasText: 'Bleed the radiators' }).tap();
  const job = page.getByRole('region', { name: 'Job', exact: true });
  await job.getByRole('button', { name: 'More', exact: true }).tap();
  await job.getByRole('button', { name: 'The customer’s history' }).tap();
  const enquiry = page.getByRole('region', { name: 'Customer', exact: true });
  await enquiry.getByRole('button', { name: "Erase Robin Example's data" }).tap();
  const erasure = enquiry.getByRole('region', { name: "Erase Robin Example's personal data" });
  await expect(erasure.getByRole('list', { name: 'Forgotten' })).toContainText(
    'Their name, phone numbers and email addresses',
  );
  await shot(page, info, 'owner-erasure-confirm');
  await erasure.getByLabel('How they showed it was them').selectOption('same_number');
  await erasure.getByLabel('I understand this cannot be undone').check();
  await erasure.getByRole('button', { name: 'Erase for good' }).tap();
  await expect(page.getByRole('status').filter({ hasText: /^Erased\./ })).toBeVisible();
  await shot(page, info, 'owner-erasure-done');

  await person(page, 'handyman');
  await page.goto('/statements');
  const week = page
    .getByRole('list', { name: 'Weeks' })
    .getByRole('listitem')
    .filter({
      has: page.getByRole('heading', { name: 'Week ending 2026-10-09' }),
    })
    // The left-job journeys share this server and give the same handyman part payouts in the same
    // week, paid by bank transfer; the weekly run's row is the one this journey reads.
    .filter({ hasText: 'Paid by the weekly run' });
  await expect(week).toContainText('Paid by the weekly run');
  await expect(week).toContainText('Paid to you £50.00');
  await expect(week.getByRole('list', { name: 'Payouts in the week ending 2026-10-09' })).toContainText(
    'Statement 1 · Paid',
  );
  await shot(page, info, 'handyman-weekly-pay');
});
