import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

const evidence = process.env.HANDY_TEST_EVIDENCE ?? 'test-results/availability-evidence';
test.beforeAll(() => mkdir(evidence, { recursive: true }));
test('Ben confirms hours, overrides dates, and switches off an invalid edited weekday', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk/handymen');
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Diary Example' })
    .getByRole('link', { name: /Working days/i })
    .click();
  const week = page.getByRole('form', { name: /Working week for/ });
  await expect(week).toBeVisible();
  for (const name of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) {
    await week.getByLabel(name, { exact: true }).check();
    await week.getByLabel(`${name} starts`).fill('08:00');
    await week.getByLabel(`${name} ends`).fill('17:00');
  }
  const confirmed = page.waitForResponse(
    (r) => r.url().endsWith('/availability') && r.request().method() === 'POST',
  );
  await week.getByRole('button', { name: 'Confirm working week' }).click();
  expect((await confirmed).status()).toBe(200);
  await expect(page.getByText('Offered to customers', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Next two weeks' })).toContainText('afternoon 4h free');
  await page.screenshot({ path: `${evidence}/confirmed-week.png`, fullPage: true });
  await page.getByText('Add a day', { exact: true }).click();
  const day = page.getByRole('form', { name: /Add a day for/ });
  await day.getByLabel('Day', { exact: true }).fill('2026-10-12');
  await day.getByRole('button', { name: 'Save day' }).click();
  await expect(page.getByRole('list', { name: 'Typed days' })).toContainText(/Mon,? 12 Oct day off/);
  await page.screenshot({ path: `${evidence}/day-off.png`, fullPage: true });
  await page.getByRole('button', { name: /^Take back Mon,? 12 Oct$/ }).click();
  await expect(page.getByRole('button', { name: /^Take back Mon,? 12 Oct$/ })).toHaveCount(0);
  await day.getByLabel('Day', { exact: true }).fill('2026-10-10');
  await day.getByLabel('What it is').selectOption('working');
  await day.getByRole('button', { name: 'Save day' }).click();
  await expect(page.getByRole('list', { name: 'Typed days' })).toContainText(
    /Sat,? 10 Oct working 08:00 to 17:00/,
  );
  await expect(
    page
      .getByRole('list', { name: 'Next two weeks' })
      .getByRole('listitem')
      .filter({ hasText: /Sat,? 10 Oct/ }),
  ).toContainText('afternoon 4h free');
  await page.screenshot({ path: `${evidence}/one-off-working-day.png`, fullPage: true });
  await page.getByRole('button', { name: /^Take back Sat,? 10 Oct$/ }).click();
  await expect(page.getByRole('button', { name: /^Take back Sat,? 10 Oct$/ })).toHaveCount(0);
  await week.getByLabel('Saturday', { exact: true }).check();
  await week.getByLabel('Saturday ends').fill('07:00');
  await week.getByLabel('Saturday', { exact: true }).uncheck();
  const switched = page.waitForResponse(
    (r) => r.url().endsWith('/availability') && r.request().method() === 'POST',
  );
  await week.getByRole('button', { name: 'Confirm working week' }).click();
  expect((await switched).status()).toBe(200);
  await page.screenshot({ path: `${evidence}/disabled-weekday-saved.png`, fullPage: true });
});

test('a date closed after the quote opens is refused at checkout, then a restored afternoon books on payment', async ({
  page,
  request,
}) => {
  const fixture = await (await request.get('/__e2e/fixture')).json();
  const quotePath = `/public/v1/quotes/${fixture.availabilityQuote.token}`;
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk/handymen');
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Diary Example' })
    .getByRole('link', { name: /Working days/ })
    .click();
  const partyId = page.url().split('/').at(-2);
  const path = `/v1/handymen/${partyId}/availability`;
  const headers = { authorization: 'Bearer operator', 'x-handy-business': fixture.businessId };
  expect(
    (
      await request.post(path, {
        headers,
        data: {
          week: [1, 2, 3, 4, 5].map((dayOfWeek) => ({
            dayOfWeek,
            isActive: true,
            startTime: '08:00',
            endTime: '17:00',
          })),
        },
      })
    ).status(),
  ).toBe(200);
  const initial = await (await request.post(`${quotePath}/open`)).json();
  const date = initial.dates[0];
  expect(date.slots).toContain('pm');
  const change = await request.post(path, {
    headers,
    data: { days: [{ day: date.day, isAvailable: false }] },
  });
  expect(change.status()).toBe(200);
  const body = {
    day: date.day,
    slot: 'pm',
    paymentOption: 'deposit_then_balance',
    startWithinCancellationPeriod: true,
  };
  const refused = await request.post(`${quotePath}/checkout`, { data: body });
  expect(refused.status()).toBe(409);
  const refusal = await refused.json();
  expect(refusal.error).toBe('slot_unavailable');
  const forbidden = await request.post(path, {
    headers: { ...headers, authorization: 'Bearer handyman' },
    data: { clearDays: [date.day] },
  });
  expect(forbidden.status()).toBe(404);
  const invalid = await request.post(path, {
    headers,
    data: { days: [{ day: '2026-10-06', isAvailable: false }], clearDays: [date.day] },
  });
  expect(invalid.status()).toBe(422);
  expect((await (await request.get(path, { headers })).json()).typedDays).toEqual(
    expect.arrayContaining([expect.objectContaining({ day: date.day, isAvailable: false })]),
  );
  expect((await request.post(path, { headers, data: { clearDays: [date.day] } })).status()).toBe(200);
  const started = await request.post(`${quotePath}/checkout`, { data: body });
  expect(started.status()).toBe(200);
  const checkout = await started.json();
  await page.goto(checkout.payUrl);
  await page.getByRole('button', { name: 'Pay with fake provider' }).click();
  await expect(page.getByRole('region', { name: 'Your booking' })).toBeVisible();
  const booked = await (await request.get(quotePath)).json();
  expect(booked.booking.days).toContain(date.day);
  expect(booked.booking.slot).toBe('pm');
  const diary = await (await request.get(path, { headers })).json();
  expect(diary.diary.find((d: { day: string }) => d.day === date.day).afternoonMinutes).toBeLessThan(240);
  await page.screenshot({ path: `${evidence}/afternoon-booked.png`, fullPage: true });
  await writeFile(
    `${evidence}/checkout-guard.json`,
    JSON.stringify(
      {
        date,
        refusal,
        unauthorisedStatus: forbidden.status(),
        invalidStatus: invalid.status(),
        booking: booked.booking,
        diaryDay: diary.diary.find((d: { day: string }) => d.day === date.day),
      },
      null,
      2,
    ),
  );
});
