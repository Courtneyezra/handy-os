/** Pays a hosted Stripe page (a payment link) with Stripe's 4242 test card, in a headless browser. */
import { chromium } from '@playwright/test';

export async function payHostedPage(url: string): Promise<void> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('#email').fill('demo-loop@handy-demo.invalid');
    await page.locator('#cardNumber').fill('4242424242424242');
    await page.locator('#cardExpiry').fill('12 / 34');
    await page.locator('#cardCvc').fill('123');
    await page.locator('#billingName').fill('Demo Loop');
    await page.locator('.SubmitButton').click();
    await page.waitForURL((next) => !next.hostname.endsWith('stripe.com'), { timeout: 60_000 });
  } finally {
    await browser.close();
  }
}
