import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

const evidence = process.env.HANDY_TEST_EVIDENCE ?? 'test-results/availability-evidence';
test.beforeAll(() => mkdir(evidence, { recursive: true }));

/** Ben's way to a handyman's working days on a phone: Team, the handyman, his Details, Working days. */
async function openWorkingDays(page: Page, name: string) {
  await page.goto('/desk/team');
  await page.getByRole('region', { name: 'Handymen' }).getByRole('button', { name }).click();
  await page.getByRole('tab', { name: 'Details', exact: true }).click();
  await page.getByRole('link', { name: /^Working days/ }).click();
  await expect(page).toHaveURL(/\/desk\/team\/[^/]+\/days$/);
}

test('Ben opens a handyman’s calendar and taps a day through morning, afternoon, off and back to a full day', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await openWorkingDays(page, 'Diary Example');
  const calendar = page.getByRole('list', { name: 'Calendar' });
  await expect(calendar).toBeVisible();
  // The clock is Wednesday 7 October: Monday is gone and cannot be changed.
  await expect(calendar.getByRole('button', { name: /^Mon,? 5 Oct, / })).toBeDisabled();
  const thursday = calendar.getByRole('button', { name: /^Thu,? 8 Oct, / });
  // His confirmed week has Thursday as a full day.
  await expect(thursday).toHaveAccessibleName(/, full day$/);
  // Each tap moves the day on and saves by itself, in Ben's name, a moment later.
  for (const kind of ['morning', 'afternoon', 'off', 'full day']) {
    const saved = page.waitForResponse(
      (r) => r.url().endsWith('/availability') && r.request().method() === 'POST',
    );
    await thursday.click();
    await expect(thursday).toHaveAccessibleName(new RegExp(`, ${kind}$`));
    expect((await saved).status()).toBe(200);
    await expect(page.getByRole('status')).toHaveText('Saved.');
    await expect(thursday).toHaveAccessibleName(new RegExp(`, ${kind}$`));
    if (kind === 'morning') await page.screenshot({ path: `${evidence}/morning-only.png`, fullPage: true });
  }
  await expect(page.getByText('Offered to customers', { exact: true })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('list', { name: 'Calendar' }).getByRole('button', { name: /^Thu,? 8 Oct, full day$/ }),
  ).toBeVisible();
  await page.screenshot({ path: `${evidence}/full-day-saved.png`, fullPage: true });
});

test('a date closed after the quote opens is refused at checkout, then a restored afternoon books, which Ben can read before shutting it', async ({
  page,
  request,
}) => {
  const fixture = await (await request.get('/__e2e/fixture')).json();
  const quotePath = `/public/v1/quotes/${fixture.availabilityQuote.token}`;
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('iphone-person', 'operator'));
  await openWorkingDays(page, 'Diary Example');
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

  // Ben must be able to read the question: its card sits in the calendar and takes the calendar's white words.
  await page.goto(`/desk/handymen/${partyId}/availability`);
  const shown = new Date(`${date.day}T12:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  const booking = page
    .getByRole('list', { name: 'Calendar' })
    .getByRole('button', { name: new RegExp(`\\b${shown}, `) });
  for (const kind of ['morning', 'afternoon']) {
    await booking.click();
    await expect(booking).toHaveAccessibleName(new RegExp(`, ${kind}$`));
    await expect(page.getByRole('status')).toHaveText('Saved.');
  }
  await booking.click();
  const question = page.getByRole('group', { name: 'Handy work on those days' });
  const white = 'rgb(255, 255, 255)';
  await expect(question.getByText('That shuts a day with Handy work on it.')).toHaveCSS('color', white);
  await expect(question).not.toHaveCSS('background-color', white);
  await question.screenshot({ path: `${evidence}/shut-booked-day.png` });
  await question.getByRole('button', { name: 'Change nothing' }).click();
});
