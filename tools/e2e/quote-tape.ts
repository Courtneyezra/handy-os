/** The handyman's quote check, as he does it: each line's time on the tape, then the two taps that send. */
import { expect, type Page } from '@playwright/test';

/**
 * He sets every line still waiting on him, in order: `quarters[n]` presses of a quarter hour each
 * from nothing, then he lets go. A time far from the usual asks what is different; `difference` is
 * the icon he picks then.
 */
export async function timeEveryLine(
  page: Page,
  quarters: readonly number[],
  difference = 'More work than described',
) {
  const send = page.getByRole('button', { name: 'Send quote' });
  for (let line = 0; line < 20; line += 1) {
    if (await send.isVisible()) return;
    const slider = page.getByRole('slider');
    await expect(slider).toHaveAttribute('aria-valuetext', 'Not set');
    const name = await slider.getAttribute('aria-label');
    await slider.focus();
    for (let press = 0; press < (quarters[line] ?? 4); press += 1) await slider.press('ArrowRight');
    await slider.press('Enter');
    const ask = page.getByRole('dialog', { name: "What's different?" });
    // The next line comes up by itself, or he is asked what is different.
    await expect
      .poll(
        async () =>
          (await ask.isVisible()) ||
          (await send.isVisible()) ||
          (await slider.getAttribute('aria-label')) !== name,
      )
      .toBe(true);
    if (await ask.isVisible()) await ask.getByRole('button', { name: difference }).tap();
  }
  await expect(send).toBeVisible();
}

/** "Send quote" opens the sheet; nothing is sent until its own button. */
export async function openBeforeItGoes(page: Page) {
  const send = page.getByRole('button', { name: 'Send quote' });
  await expect(send).toBeEnabled();
  await send.tap();
  const sheet = page.getByRole('dialog', { name: 'Before it goes' });
  await expect(sheet).toBeVisible();
  return sheet;
}
