/**
 * Intent: the approved manual quote plan. Ben makes a quote on the desk, on a phone too, checks
 * what the customer will read and sends it; Handy drafts it from the customer's message when he
 * asks, and fills in a job he types.
 */
import { expect, test, type Locator } from '@playwright/test';

test('Ben has Handy draft a quote, adds a job, checks it and sends it, on iPhone', async ({ page }, info) => {
  const attach = async (name: string) =>
    info.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk');

  await page.getByRole('link', { name: 'New quote', exact: true }).tap();
  await page.getByRole('searchbox', { name: 'Name or phone number' }).fill('Quinn');
  await page
    .getByRole('list', { name: 'Customers' })
    .getByRole('button', { name: /Quinn Example/ })
    .tap();

  const card = page.getByRole('region', { name: 'Quote', exact: true });
  await expect(card.getByRole('button', { name: /Type it yourself/ })).toBeVisible();
  await attach('two ways to start');
  await card.getByRole('button', { name: /Handy drafts it/ }).tap();
  const jobs = card.getByRole('list', { name: 'Jobs' });
  await expect(
    jobs.getByRole('listitem', { name: 'Rehang the back door so it closes freely' }),
  ).toBeVisible();
  await expect(jobs.getByRole('listitem', { name: 'Put up two shelves in the alcove' })).toBeVisible();

  await card.getByRole('textbox', { name: 'Add a job in your own words' }).fill('oil the side gate');
  await card.getByRole('button', { name: 'Add', exact: true }).tap();
  await expect(jobs.getByRole('listitem', { name: 'Oil the side gate hinges' })).toBeVisible();
  const check = card.getByRole('button', { name: 'Check it', exact: true });
  await expect(check).toBeEnabled();
  await attach('making the quote');

  await card.getByRole('button', { name: 'Conversation', exact: true }).tap();
  const conversation = page.getByRole('complementary', { name: 'Conversation with Quinn Example' });
  await expect(conversation).toBeVisible();
  await conversation.getByRole('button', { name: 'Back to quote' }).tap();

  await check.tap();
  const send = card.getByRole('button', { name: 'Send to Quinn', exact: true });
  await expect(send).toBeEnabled();
  await card.getByRole('button', { name: 'Message', exact: true }).tap();
  await expect(conversation.getByText('Goes when you press Send to Quinn')).toBeVisible();
  await attach('the message before it goes');
  await conversation.getByRole('button', { name: 'Back to quote' }).tap();
  await attach('checking the quote');

  await send.tap();
  await expect(card.getByText('Sent to Quinn', { exact: true })).toBeVisible();
  await attach('sent');
  await card.getByRole('button', { name: 'Done', exact: true }).tap();
  await expect(card).toBeHidden();
});

/**
 * Intent (the approved desk quoting plan, "A quote for someone new"): Ben quotes someone who has not
 * been in touch, or starts a new job for a past customer; an address outside the service area says so
 * before anything is built.
 */
test('Ben starts quotes for someone new and for a past customer, on iPhone', async ({ page }, info) => {
  const attach = async (name: string) =>
    info.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  const tall = async (target: Locator) =>
    expect((await target.boundingBox())!.height, (await target.textContent()) ?? '').toBeGreaterThanOrEqual(
      44,
    );
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk');
  const card = page.getByRole('region', { name: 'Quote', exact: true });
  const who = page.getByRole('region', { name: 'Who is it for?' });
  const addJob = card.getByRole('textbox', { name: 'Add a job in your own words' });

  await page.getByRole('link', { name: 'New quote', exact: true }).tap();
  await who.getByRole('searchbox', { name: 'Name or phone number' }).fill('Wren Example');
  const someone = who.getByRole('button', { name: 'Add Wren Example' });
  await tall(someone);
  await someone.tap();
  const phone = who.getByRole('textbox', { name: 'Phone' });
  const postcode = who.getByRole('textbox', { name: 'Postcode' });
  await expect(phone).toBeFocused();
  await phone.fill('07700 900179');
  await postcode.fill('EH1 1AA');
  const start = who.getByRole('button', { name: 'Start the quote' });
  for (const target of [who.getByRole('textbox', { name: 'Name' }), phone, postcode, start])
    await tall(target);
  await start.tap();
  await expect(who.getByRole('alert')).toHaveText(
    'EH1 is outside your service area, so no quote was started.',
  );
  await attach('outside the service area');

  await postcode.fill('NG1 1AA');
  await start.tap();
  await expect(addJob).toBeFocused();
  await expect(card.getByText('Wren Example · NG1')).toBeVisible();
  await attach('someone new, ready for the first job');

  await card.getByRole('button', { name: 'Close quote' }).tap();
  await page.getByRole('link', { name: 'New quote', exact: true }).tap();
  const marlow = who.getByRole('button', { name: /Marlow Example/ });
  await expect(marlow).toContainText('Last job in');
  await tall(marlow);
  await attach('a past customer');
  await marlow.tap();
  await expect(addJob).toBeFocused();
  await card.getByRole('button', { name: 'Conversation', exact: true }).tap();
  await expect(page.getByText('No messages since the last job.')).toBeVisible();
});
